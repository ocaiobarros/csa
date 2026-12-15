import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { syncChargeReminders } from "../lib/reminders";

// to_char no due_date: o driver converte `date` para um Date de JS em meia-noite
// LOCAL, o que embaralha o dia perto do fuso e quebra o cálculo do lembrete.
// Como string 'YYYY-MM-DD' o dia é o que está no banco, aqui e no frontend.
const RETURNING =
  "id, direction, counterparty_name, amount, to_char(due_date, 'YYYY-MM-DD') AS due_date, status, description, created_at, updated_at";

const createSchema = z.object({
  direction: z.enum(["receivable", "payable"]),
  counterparty_name: z.string().trim().min(1).max(120),
  amount: z.number().positive().max(1_000_000_000),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  person_id: z.string().uuid().nullable().optional(), // vínculo opcional a um contato
});

const updateSchema = createSchema.partial().extend({
  status: z.enum(["open", "paid", "overdue"]).optional(),
});

const listSchema = z.object({
  direction: z.enum(["receivable", "payable"]).optional(),
  status: z.enum(["open", "paid", "overdue"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

interface ChargeRow {
  id: string;
  direction: "receivable" | "payable";
  counterparty_name: string;
  amount: string; // numeric chega como string no pg
  due_date: string | null;
  status: string;
}

export async function chargeRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  // Escrita (criar/editar/excluir) exige plano ativo; leitura fica livre.
  app.addHook("preHandler", requireActiveForMutations);

  // Lista + totais por direção. O status 'overdue' é derivado na leitura
  // (due_date < hoje e ainda aberta) — assim não depende de um job ter rodado
  // para a tela mostrar a verdade.
  app.get("/api/charges", async (req, reply) => {
    const parsed = listSchema.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "Filtros inválidos" });
    const { direction, status, limit } = parsed.data;

    const conds = ["user_id = $1"];
    const params: unknown[] = [req.authUser!.id];
    if (direction) { params.push(direction); conds.push(`direction = $${params.length}`); }
    if (status) { params.push(status); conds.push(`status = $${params.length}`); }
    params.push(limit ?? 200);

    const { rows } = await query(
      `SELECT ${RETURNING},
              (status = 'open' AND due_date IS NOT NULL AND due_date < CURRENT_DATE) AS is_overdue
       FROM public.charges
       WHERE ${conds.join(" AND ")}
       ORDER BY status = 'paid', due_date ASC NULLS LAST, created_at DESC
       LIMIT $${params.length}`,
      params,
    );

    const totals = await one<{ receivable_open: string; payable_open: string }>(
      `SELECT
         COALESCE(sum(amount) FILTER (WHERE direction='receivable' AND status='open'), 0) AS receivable_open,
         COALESCE(sum(amount) FILTER (WHERE direction='payable'    AND status='open'), 0) AS payable_open
       FROM public.charges WHERE user_id = $1`,
      [req.authUser!.id],
    );

    return reply.send({
      charges: rows,
      totals: {
        receivable_open: Number(totals?.receivable_open ?? 0),
        payable_open: Number(totals?.payable_open ?? 0),
      },
    });
  });

  app.post("/api/charges", async (req, reply) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const c = parsed.data;
    const row = await one<ChargeRow>(
      `INSERT INTO public.charges (user_id, direction, counterparty_name, amount, due_date, description, person_id)
       VALUES ($1,$2,$3,$4,$5,$6, (SELECT id FROM public.people WHERE id=$7 AND user_id=$1))
       RETURNING ${RETURNING}`,
      [req.authUser!.id, c.direction, c.counterparty_name, c.amount, c.due_date ?? null, c.description ?? null, c.person_id ?? null],
    );
    await syncCharge(row!, req.authUser!.id);
    return reply.code(201).send({ charge: row });
  });

  app.patch("/api/charges/:id", async (req, reply) => {
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const { id } = req.params as { id: string };
    const d = parsed.data;
    const row = await one<ChargeRow>(
      `UPDATE public.charges SET
         direction         = COALESCE($3, direction),
         counterparty_name = COALESCE($4, counterparty_name),
         amount            = COALESCE($5, amount),
         due_date          = CASE WHEN $6::boolean THEN $7::date ELSE due_date END,
         description       = CASE WHEN $8::boolean THEN $9 ELSE description END,
         status            = COALESCE($10, status),
         updated_at        = now()
       WHERE id = $1 AND user_id = $2
       RETURNING ${RETURNING}`,
      [
        id, req.authUser!.id,
        d.direction ?? null,
        d.counterparty_name ?? null,
        d.amount ?? null,
        "due_date" in d, d.due_date ?? null,
        "description" in d, d.description ?? null,
        d.status ?? null,
      ],
    );
    if (!row) return reply.code(404).send({ error: "Cobrança não encontrada" });
    await syncCharge(row, req.authUser!.id);
    return reply.send({ charge: row });
  });

  // Marcar como paga — a ação mais comum, na tela e no bot.
  app.post("/api/charges/:id/paid", async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await one<ChargeRow>(
      `UPDATE public.charges SET status='paid', updated_at=now()
       WHERE id=$1 AND user_id=$2 RETURNING ${RETURNING}`,
      [id, req.authUser!.id],
    );
    if (!row) return reply.code(404).send({ error: "Cobrança não encontrada" });
    await syncCharge(row, req.authUser!.id); // paga → cancela os lembretes
    return reply.send({ charge: row });
  });

  app.delete("/api/charges/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = await one("DELETE FROM public.charges WHERE id=$1 AND user_id=$2 RETURNING id", [
      id,
      req.authUser!.id,
    ]);
    if (!row) return reply.code(404).send({ error: "Cobrança não encontrada" });
    return reply.send({ ok: true });
  });
}

async function syncCharge(row: ChargeRow, userId: string): Promise<void> {
  await syncChargeReminders(
    row.id,
    userId,
    row.counterparty_name,
    Number(row.amount),
    row.direction,
    row.due_date,
    row.status,
  );
}
