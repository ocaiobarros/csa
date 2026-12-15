// API de RECORRÊNCIAS (contas fixas). CRUD escopado ao usuário. A geração dos
// lançamentos é feita pelo worker (lib/recurring.runRecurring), acionado por timer.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { nextRunFrom } from "../lib/recurring";

const createSchema = z.object({
  type: z.enum(["income", "expense"]),
  amount: z.number().positive().max(1_000_000_000),
  category: z.string().trim().max(60).optional(),
  description: z.string().trim().max(200).optional(),
  day_of_month: z.number().int().min(1).max(31),
});
const updateSchema = createSchema.partial().extend({ active: z.boolean().optional() });

export async function recurringRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  app.addHook("preHandler", requireActiveForMutations);

  app.get("/api/recurring", async (req, reply) => {
    const { rows } = await query(
      `SELECT id, type, amount::float amount, category, day_of_month, description,
              recurrence_rule, next_run_at, active, last_generated_ym, created_at
         FROM public.recurring_transactions WHERE user_id=$1
        ORDER BY active DESC, day_of_month ASC`, [req.authUser!.id]);
    return reply.send({ recurring: rows });
  });

  app.post("/api/recurring", async (req, reply) => {
    const p = createSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const { type, amount, category, description, day_of_month } = p.data;
    // primeira ocorrência: próximo dia `day_of_month` a partir de hoje.
    const next = nextRunFrom(new Date(), day_of_month);
    const row = await one(
      `INSERT INTO public.recurring_transactions
         (user_id, type, amount, category, description, recurrence_rule, day_of_month, next_run_at, active)
       VALUES ($1,$2,$3,$4,$5,'monthly',$6,$7,true)
       RETURNING id, type, amount::float amount, category, day_of_month, description, recurrence_rule, next_run_at, active, last_generated_ym, created_at`,
      [req.authUser!.id, type, amount, category ?? null, description ?? null, day_of_month, next.toISOString()]);
    return reply.code(201).send({ recurring: row });
  });

  app.patch("/api/recurring/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const p = updateSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const fields = p.data as Record<string, unknown>;
    const keys = Object.keys(fields);
    if (keys.length === 0) return reply.code(400).send({ error: "Nada para atualizar" });

    const sets: string[] = [], params: unknown[] = [];
    for (const k of keys) { params.push(fields[k]); sets.push(`${k}=$${params.length}`); }
    // se o dia mudou, recalcula a próxima execução.
    if (typeof fields.day_of_month === "number") { params.push(nextRunFrom(new Date(), fields.day_of_month as number).toISOString()); sets.push(`next_run_at=$${params.length}`); }
    sets.push("updated_at=now()");
    params.push(id.data, req.authUser!.id);
    const row = await one(
      `UPDATE public.recurring_transactions SET ${sets.join(", ")}
        WHERE id=$${params.length - 1} AND user_id=$${params.length}
        RETURNING id, type, amount::float amount, category, day_of_month, description, recurrence_rule, next_run_at, active, last_generated_ym, created_at`,
      params);
    if (!row) return reply.code(404).send({ error: "Recorrência não encontrada" });
    return reply.send({ recurring: row });
  });

  app.delete("/api/recurring/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const { rowCount } = await query(`DELETE FROM public.recurring_transactions WHERE id=$1 AND user_id=$2`, [id.data, req.authUser!.id]);
    if (rowCount === 0) return reply.code(404).send({ error: "Recorrência não encontrada" });
    return reply.code(204).send();
  });
}
