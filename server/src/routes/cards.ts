import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { settleInvoice, seedCardOpeningBalance } from "../lib/invoices";

const CARD_COLS =
  "id, name, closing_day, due_day, credit_limit, bank_used_limit, bank_used_at, archived, created_at, updated_at";

const createSchema = z.object({
  name: z.string().trim().min(1).max(60),
  closing_day: z.number().int().min(1).max(31),
  due_day: z.number().int().min(1).max(31),
  credit_limit: z.number().positive().max(1_000_000_000).nullable().optional(),
  // Saldo inicial (cartão já em uso): fatura atual + parcelamentos em andamento.
  current_invoice: z.number().positive().max(1_000_000_000).optional(),
  installments: z
    .array(z.object({ amount: z.number().positive().max(1_000_000_000), count: z.number().int().min(1).max(60) }))
    .max(30)
    .optional(),
});

const updateSchema = createSchema.partial().extend({
  archived: z.boolean().optional(),
  // Conciliação com o banco: "limite utilizado" que o app do banco mostra.
  bank_used_limit: z.number().nonnegative().max(1_000_000_000).nullable().optional(),
});

const paySchema = z.object({
  paid_amount: z.number().positive().max(1_000_000_000).optional(),
});

interface CardRow {
  id: string;
  name: string;
  closing_day: number;
  due_day: number;
  credit_limit: string | null;
  archived: boolean;
}

// Total da fatura derivado das transações da fatura (despesa soma, receita/estorno
// subtrai). Nunca guardamos a soma — assim ela nunca drift-a.
const INVOICE_TOTAL_SUBQUERY = `
  COALESCE((
    SELECT SUM(CASE WHEN t.type = 'expense' THEN t.amount ELSE -t.amount END)
    FROM public.transactions t WHERE t.invoice_id = ci.id
  ), 0) AS total`;

export async function cardRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  app.addHook("preHandler", requireActiveForMutations);

  // Lista os cartões com os saldos SEPARADOS:
  // - next_invoice: só a PRÓXIMA fatura (o ciclo em aberto mais antigo).
  // - open_total: total comprometido contabilizado (próxima + parcelas futuras).
  //   parcelas_futuras = open_total - next_invoice (calculado no cliente).
  app.get("/api/cards", async (req, reply) => {
    const includeArchived = (req.query as { archived?: string }).archived === "true";
    const { rows } = await query(
      `SELECT c.id, c.name, c.closing_day, c.due_day, c.credit_limit, c.bank_used_limit, c.archived, c.created_at, c.updated_at,
              COALESCE((
                SELECT SUM(CASE WHEN t.type='expense' THEN t.amount ELSE -t.amount END)
                FROM public.card_invoices ci
                JOIN public.transactions t ON t.invoice_id = ci.id
                WHERE ci.card_id = c.id AND ci.status <> 'paid'
              ), 0) AS open_total,
              COALESCE((
                SELECT SUM(CASE WHEN t.type='expense' THEN t.amount ELSE -t.amount END)
                FROM public.card_invoices ci
                JOIN public.transactions t ON t.invoice_id = ci.id
                WHERE ci.card_id = c.id AND ci.status <> 'paid'
                  AND ci.closing_date = (
                    SELECT MIN(closing_date) FROM public.card_invoices
                    WHERE card_id = c.id AND status <> 'paid'
                  )
              ), 0) AS next_invoice
       FROM public.credit_cards c
       WHERE c.user_id = $1 ${includeArchived ? "" : "AND c.archived = false"}
       ORDER BY c.archived, c.name`,
      [req.authUser!.id],
    );
    return reply.send({ cards: rows });
  });

  app.post("/api/cards", async (req, reply) => {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const c = parsed.data;
    const row = await one<CardRow>(
      `INSERT INTO public.credit_cards (user_id, name, closing_day, due_day, credit_limit)
       VALUES ($1,$2,$3,$4,$5) RETURNING ${CARD_COLS}`,
      [req.authUser!.id, c.name, c.closing_day, c.due_day, c.credit_limit ?? null],
    );
    if (row && (c.current_invoice || c.installments?.length)) {
      await seedCardOpeningBalance(req.authUser!.id, row.id, {
        currentInvoice: c.current_invoice,
        installments: c.installments,
      });
    }
    return reply.code(201).send({ card: row });
  });

  app.patch("/api/cards/:id", async (req, reply) => {
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const { id } = req.params as { id: string };
    const d = parsed.data;
    const row = await one<CardRow>(
      `UPDATE public.credit_cards SET
         name            = COALESCE($3, name),
         closing_day     = COALESCE($4, closing_day),
         due_day         = COALESCE($5, due_day),
         credit_limit    = CASE WHEN $6::boolean THEN $7::numeric ELSE credit_limit END,
         archived        = COALESCE($8, archived),
         bank_used_limit = CASE WHEN $9::boolean THEN $10::numeric ELSE bank_used_limit END,
         bank_used_at    = CASE WHEN $9::boolean THEN now() ELSE bank_used_at END,
         updated_at      = now()
       WHERE id = $1 AND user_id = $2 RETURNING ${CARD_COLS}`,
      [
        id, req.authUser!.id,
        d.name ?? null, d.closing_day ?? null, d.due_day ?? null,
        "credit_limit" in d, d.credit_limit ?? null,
        d.archived ?? null,
        "bank_used_limit" in d, d.bank_used_limit ?? null,
      ],
    );
    if (!row) return reply.code(404).send({ error: "Cartão não encontrado" });
    return reply.send({ card: row });
  });

  // Excluir só se o cartão NÃO tem transações; senão, oriente a arquivar (preserva
  // o histórico de gastos). Arquivar é o PATCH { archived: true }.
  app.delete("/api/cards/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const used = await one("SELECT 1 FROM public.transactions WHERE card_id = $1 AND user_id = $2 LIMIT 1", [
      id, req.authUser!.id,
    ]);
    if (used) {
      return reply.code(409).send({ error: "Cartão tem lançamentos. Arquive em vez de excluir." });
    }
    const row = await one("DELETE FROM public.credit_cards WHERE id=$1 AND user_id=$2 RETURNING id", [
      id, req.authUser!.id,
    ]);
    if (!row) return reply.code(404).send({ error: "Cartão não encontrado" });
    return reply.send({ ok: true });
  });

  // Faturas de um cartão, com total derivado.
  app.get("/api/cards/:id/invoices", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { rows } = await query(
      `SELECT ci.id, to_char(ci.closing_date,'YYYY-MM-DD') AS closing_date,
              to_char(ci.due_date,'YYYY-MM-DD') AS due_date, ci.status,
              ci.paid_at, ci.paid_amount, ${INVOICE_TOTAL_SUBQUERY}
       FROM public.card_invoices ci
       WHERE ci.card_id = $1 AND ci.user_id = $2
       ORDER BY ci.closing_date DESC`,
      [id, req.authUser!.id],
    );
    return reply.send({ invoices: rows });
  });

  // Pagar/liquidar a fatura: vira 'paid', guarda paid_amount, apaga lembretes
  // pendentes. Se o valor pago difere do total derivado (anuidade, IOF, estorno),
  // lança uma transação de ajuste amarrada à fatura pra o caixa bater exato.
  app.post("/api/invoices/:id/pay", async (req, reply) => {
    const parsed = paySchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "Valor inválido" });
    const { id } = req.params as { id: string };

    const result = await settleInvoice(req.authUser!.id, id, parsed.data.paid_amount);
    if (!result.ok) {
      return result.reason === "not_found"
        ? reply.code(404).send({ error: "Fatura não encontrada" })
        : reply.code(409).send({ error: "Fatura já está paga" });
    }
    return reply.send({ ok: true, paid_amount: result.paid, adjustment: result.delta });
  });
}
