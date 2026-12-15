import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { sharedResourceIds, writeAuthSql, revokeAllSharesFor } from "../lib/sharing";

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  status: z.enum(["active", "archived"]).optional(),
});

const updateSchema = createSchema.partial();

export async function projectRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  // Escrita (criar/editar/excluir) exige plano ativo; leitura fica livre.
  app.addHook("preHandler", requireActiveForMutations);

  // Lista projetos do usuário, com a contagem de tarefas abertas de cada um.
  app.get("/api/projects", async (req, reply) => {
    const me = req.authUser!.id;
    const shared = await sharedResourceIds(me, "project"); // MF-012: projetos compartilhados comigo
    const { rows } = await query(
      `SELECT p.id, p.name, p.status, p.created_at,
              count(t.id) FILTER (WHERE t.status <> 'done') AS open_tasks,
              (p.user_id = $1) AS is_owner,
              CASE WHEN p.user_id = $1 THEN 'owner'
                   ELSE (SELECT s.role FROM public.resource_shares s
                          WHERE s.resource_type='project' AND s.resource_id=p.id
                            AND s.member_user_id=$1 AND s.status='active') END AS role,
              CASE WHEN p.user_id = $1 THEN NULL ELSE op.full_name END AS owner_name
       FROM public.projects p
       LEFT JOIN public.tasks t ON t.project_id = p.id AND t.user_id = p.user_id
       LEFT JOIN public.profiles op ON op.id = p.user_id
       WHERE (p.user_id = $1 OR p.id = ANY($2::uuid[]))
       GROUP BY p.id, op.full_name
       ORDER BY p.created_at DESC`,
      [me, shared],
    );
    return reply.send({ projects: rows });
  });

  app.post("/api/projects", async (req, reply) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const row = await one(
      `INSERT INTO public.projects (user_id, name, status)
       VALUES ($1, $2, COALESCE($3, 'active'))
       RETURNING id, name, status, created_at`,
      [req.authUser!.id, parsed.data.name, parsed.data.status ?? null],
    );
    return reply.code(201).send({ project: row });
  });

  app.patch("/api/projects/:id", async (req, reply) => {
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const { id } = req.params as { id: string };
    const d = parsed.data;
    const row = await one(
      `UPDATE public.projects
       SET name = COALESCE($3, name), status = COALESCE($4, status)
       WHERE id = $1 AND ${writeAuthSql("project", "user_id", "$1", "$2")}
       RETURNING id, name, status, created_at`,
      [id, req.authUser!.id, d.name ?? null, d.status ?? null],
    );
    if (!row) return reply.code(404).send({ error: "Projeto não encontrado" });
    return reply.send({ project: row });
  });

  // As tarefas do projeto sobrevivem (project_id vira NULL, via FK ON DELETE SET NULL).
  app.delete("/api/projects/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await one(
      "DELETE FROM public.projects WHERE id = $1 AND user_id = $2 RETURNING id",
      [id, req.authUser!.id],
    );
    if (!row) return reply.code(404).send({ error: "Projeto não encontrado" });
    await revokeAllSharesFor(req.authUser!.id, "project", id); // hard-delete → revoga shares (sem órfão)
    return reply.send({ ok: true });
  });
}
