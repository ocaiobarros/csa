import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { syncCommitmentReminders } from "../lib/reminders";
import { sharedResourceIds, writeAuthSql, revokeAllSharesFor } from "../lib/sharing";

// vínculos opcionais a pessoa/tarefa/cobrança/recorrência.
const links = {
  person_id: z.string().uuid().nullable().optional(),
  task_id: z.string().uuid().nullable().optional(),
  charge_id: z.string().uuid().nullable().optional(),
  recurring_id: z.string().uuid().nullable().optional(),
};
const createSchema = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable().optional(),
  commitment_type: z.enum(["appointment", "task", "bill"]),
  due_at: z.string().datetime({ offset: true }),
  ...links,
});
const updateSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  commitment_type: z.enum(["appointment", "task", "bill"]).optional(),
  due_at: z.string().datetime({ offset: true }).optional(),
  status: z.enum(["pending", "done", "canceled"]).optional(),
  ...links,
});

const SELECT = "id, title, description, commitment_type, due_at, status, source, person_id, task_id, charge_id, recurring_id, created_at";

// re-sincroniza os lembretes do compromisso a partir do estado atual (idempotente).
async function resync(id: string, userId: string): Promise<void> {
  const c = await one<{ title: string; due_at: string; status: string }>("SELECT title, due_at, status FROM public.commitments WHERE id=$1 AND user_id=$2", [id, userId]);
  if (!c) return;
  const tz = (await one<{ timezone: string }>("SELECT timezone FROM public.profiles WHERE id=$1", [userId]))?.timezone ?? "America/Sao_Paulo";
  await syncCommitmentReminders(id, userId, c.title, c.due_at ? new Date(c.due_at) : null, c.status, tz);
}

export async function commitmentRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  app.addHook("preHandler", requireActiveForMutations);

  app.get("/api/commitments", async (req, reply) => {
    const me = req.authUser!.id;
    const shared = await sharedResourceIds(me, "commitment"); // MF-012: agenda compartilhada comigo (leitura)
    const { status, from, to } = req.query as { status?: string; from?: string; to?: string };
    const conds = ["(c.user_id = $1 OR c.id = ANY($2::uuid[]))"];
    const params: unknown[] = [me, shared];
    const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
    if (status && ["pending", "done", "canceled"].includes(status)) conds.push(`c.status = ${add(status)}`);
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) conds.push(`c.due_at >= ${add(from)}::date`);
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) conds.push(`c.due_at < (${add(to)}::date + 1)`);
    const { rows } = await query(
      `SELECT c.id, c.title, c.description, c.commitment_type, c.due_at, c.status, c.source,
              c.person_id, c.task_id, c.charge_id, c.recurring_id, c.created_at,
              (c.user_id = $1) AS is_owner,
              CASE WHEN c.user_id = $1 THEN 'owner'
                   ELSE (SELECT s.role FROM public.resource_shares s
                          WHERE s.resource_type='commitment' AND s.resource_id=c.id
                            AND s.member_user_id=$1 AND s.status='active') END AS role,
              CASE WHEN c.user_id = $1 THEN NULL ELSE op.full_name END AS owner_name
         FROM public.commitments c
         LEFT JOIN public.profiles op ON op.id = c.user_id
        WHERE ${conds.join(" AND ")} ORDER BY c.due_at ASC LIMIT 500`, params);
    return reply.send({ commitments: rows });
  });

  // Histórico de lembretes de um compromisso: agendado (pending), enviado (sent),
  // falhou (failed), reprocessado (attempts), pulado (skipped).
  app.get("/api/commitments/:id/reminders", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const owns = await one("SELECT 1 FROM public.commitments WHERE id=$1 AND user_id=$2", [id.data, req.authUser!.id]);
    if (!owns) return reply.code(404).send({ error: "Compromisso não encontrado" });
    const { rows } = await query(
      `SELECT reminder_kind, status, attempts, next_attempt_at, sent_at, created_at
         FROM public.reminder_queue WHERE commitment_id=$1 AND user_id=$2 ORDER BY next_attempt_at ASC`,
      [id.data, req.authUser!.id]);
    return reply.send({ reminders: rows });
  });

  app.post("/api/commitments", async (req, reply) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    const c = parsed.data;
    const row = await one<{ id: string }>(
      `INSERT INTO public.commitments
         (user_id, title, description, commitment_type, due_at, status, source, person_id, task_id, charge_id, recurring_id)
       VALUES ($1,$2,$3,$4,$5,'pending','app',
         (SELECT id FROM public.people WHERE id=$6 AND user_id=$1),
         (SELECT id FROM public.tasks WHERE id=$7 AND user_id=$1),
         (SELECT id FROM public.charges WHERE id=$8 AND user_id=$1),
         (SELECT id FROM public.recurring_transactions WHERE id=$9 AND user_id=$1))
       RETURNING ${SELECT}`,
      [req.authUser!.id, c.title, c.description ?? null, c.commitment_type, c.due_at, c.person_id ?? null, c.task_id ?? null, c.charge_id ?? null, c.recurring_id ?? null]);
    await resync(row!.id, req.authUser!.id);
    return reply.code(201).send({ commitment: row });
  });

  app.patch("/api/commitments/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos" });
    const fields = parsed.data as Record<string, unknown>;
    const keys = Object.keys(fields);
    if (keys.length === 0) return reply.code(400).send({ error: "Nada para atualizar" });
    const me = req.authUser!.id;
    const sets: string[] = ["updated_at = now()"];
    const params: unknown[] = [];
    for (const k of keys) { params.push(fields[k]); sets.push(`${k} = $${params.length}`); }
    params.push(id.data); const idIdx = params.length;
    params.push(me); const meIdx = params.length;
    // MF-012: dono OU editor podem editar. RETURNING inclui user_id (dono) só para o
    // resync — os lembretes são do DONO, então re-sincroniza com ele (não com o editor).
    const row = await one<Record<string, unknown>>(
      `UPDATE public.commitments SET ${sets.join(", ")}
       WHERE id = $${idIdx} AND ${writeAuthSql("commitment", "user_id", `$${idIdx}`, `$${meIdx}`)}
       RETURNING ${SELECT}, user_id`, params);
    if (!row) return reply.code(404).send({ error: "Compromisso não encontrado ou sem permissão de edição" });
    await resync(id.data, String(row.user_id)); // reagenda lembretes DO DONO (concluir/cancelar/mudar hora)
    const { user_id: _owner, ...commitment } = row;
    return reply.send({ commitment });
  });

  app.delete("/api/commitments/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    // apaga também os lembretes pendentes deste compromisso.
    await query("DELETE FROM public.reminder_queue WHERE commitment_id=$1 AND status='pending'", [id.data]);
    const { rowCount } = await query("DELETE FROM public.commitments WHERE id = $1 AND user_id = $2", [id.data, req.authUser!.id]);
    if (rowCount === 0) return reply.code(404).send({ error: "Compromisso não encontrado" });
    await revokeAllSharesFor(req.authUser!.id, "commitment", id.data); // hard-delete → revoga shares (sem órfão)
    return reply.code(204).send();
  });
}
