import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { syncTaskReminder } from "../lib/reminders";

const RETURNING = "id, project_id, title, description, status, due_at, created_at, updated_at";

const createSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  project_id: z.string().uuid().nullable().optional(),
  status: z.enum(["pending", "doing", "done"]).optional(),
  due_at: z.string().datetime({ offset: true }).nullable().optional(),
});

const updateSchema = createSchema.partial();

const listSchema = z.object({
  status: z.enum(["pending", "doing", "done"]).optional(),
  project_id: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

interface TaskRow {
  id: string;
  title: string;
  status: string;
  due_at: Date | null;
}

export async function taskRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  // Escrita (criar/editar/excluir) exige plano ativo; leitura fica livre.
  app.addHook("preHandler", requireActiveForMutations);

  app.get("/api/tasks", async (req, reply) => {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "Filtros inválidos" });
    const { status, project_id, limit } = parsed.data;

    const conds = ["t.user_id = $1"];
    const params: unknown[] = [req.authUser!.id];
    if (status) { params.push(status); conds.push(`t.status = $${params.length}`); }
    if (project_id) { params.push(project_id); conds.push(`t.project_id = $${params.length}`); }
    params.push(limit ?? 200);

    const { rows } = await query(
      `SELECT t.id, t.project_id, p.name AS project_name, t.title, t.description,
              t.status, t.due_at, t.created_at, t.updated_at
       FROM public.tasks t
       LEFT JOIN public.projects p ON p.id = t.project_id
       WHERE ${conds.join(" AND ")}
       ORDER BY
         -- pendentes primeiro, com prazo mais próximo no topo; sem prazo por último
         CASE t.status WHEN 'doing' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
         t.due_at ASC NULLS LAST,
         t.created_at DESC
       LIMIT $${params.length}`,
      params,
    );
    return reply.send({ tasks: rows });
  });

  app.post("/api/tasks", async (req, reply) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const t = parsed.data;
    // Projeto tem de ser do próprio usuário — senão daria para pendurar tarefa
    // no projeto de outra conta passando um uuid qualquer.
    if (t.project_id && !(await ownsProject(t.project_id, req.authUser!.id))) {
      return reply.code(400).send({ error: "Projeto não encontrado" });
    }
    const row = await one<TaskRow>(
      `INSERT INTO public.tasks (user_id, project_id, title, description, status, due_at)
       VALUES ($1,$2,$3,$4, COALESCE($5,'pending'), $6)
       RETURNING ${RETURNING}`,
      [req.authUser!.id, t.project_id ?? null, t.title, t.description ?? null, t.status ?? null, t.due_at ?? null],
    );
    await syncTaskReminder(row!.id, req.authUser!.id, row!.title, row!.due_at, row!.status);
    return reply.code(201).send({ task: row });
  });

  app.patch("/api/tasks/:id", async (req, reply) => {
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const { id } = req.params as { id: string };
    const d = parsed.data;
    if (d.project_id && !(await ownsProject(d.project_id, req.authUser!.id))) {
      return reply.code(400).send({ error: "Projeto não encontrado" });
    }
    // COALESCE não serve para limpar campo: due_at/project_id/description podem
    // ser apagados de propósito (null explícito). Daí os flags de "veio na
    // requisição?" para separar "não mandou" de "mandou null".
    const row = await one<TaskRow>(
      `UPDATE public.tasks SET
         title       = COALESCE($3, title),
         description = CASE WHEN $4::boolean THEN $5 ELSE description END,
         project_id  = CASE WHEN $6::boolean THEN $7::uuid ELSE project_id END,
         status      = COALESCE($8, status),
         due_at      = CASE WHEN $9::boolean THEN $10::timestamptz ELSE due_at END,
         updated_at  = now()
       WHERE id = $1 AND user_id = $2
       RETURNING ${RETURNING}`,
      [
        id,
        req.authUser!.id,
        d.title ?? null,
        "description" in d, d.description ?? null,
        "project_id" in d, d.project_id ?? null,
        d.status ?? null,
        "due_at" in d, d.due_at ?? null,
      ],
    );
    if (!row) return reply.code(404).send({ error: "Tarefa não encontrada" });
    await syncTaskReminder(row.id, req.authUser!.id, row.title, row.due_at, row.status);
    return reply.send({ task: row });
  });

  // Atalho de conclusão — é a ação mais comum, tanto na tela quanto no bot.
  app.post("/api/tasks/:id/done", async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await one<TaskRow>(
      `UPDATE public.tasks SET status='done', updated_at=now()
       WHERE id=$1 AND user_id=$2 RETURNING ${RETURNING}`,
      [id, req.authUser!.id],
    );
    if (!row) return reply.code(404).send({ error: "Tarefa não encontrada" });
    await syncTaskReminder(row.id, req.authUser!.id, row.title, row.due_at, row.status);
    return reply.send({ task: row });
  });

  app.delete("/api/tasks/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await one("DELETE FROM public.tasks WHERE id=$1 AND user_id=$2 RETURNING id", [
      id,
      req.authUser!.id,
    ]);
    if (!row) return reply.code(404).send({ error: "Tarefa não encontrada" });
    return reply.send({ ok: true });
  });
}

async function ownsProject(projectId: string, userId: string): Promise<boolean> {
  const row = await one("SELECT id FROM public.projects WHERE id=$1 AND user_id=$2", [projectId, userId]);
  return !!row;
}
