// API de ORÇAMENTOS/METAS por categoria (tabela budgets, mig 013). Já existia via
// WhatsApp (whatsapp/budgets.ts); aqui expõe REST para a UI web. O "gasto do mês" é
// calculado de forma CONSISTENTE com o dashboard: despesa realizada, excluindo
// transferências (movement_class <> 'transfer'), no mês corrente do fuso do produto.
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, one } from "../db";
import { authenticate, requireActiveForMutations } from "../auth/middleware";
import { monthBoundsLocal } from "../lib/time";
import { realExpenseCond } from "../lib/expenseClass";

// Valor sempre em 2 casas (centavos) — a UI já trabalha em centavos; a API arredonda.
const amountField = z.number().positive().max(99999999).transform((n) => Math.round(n * 100) / 100);
const createSchema = z.object({
  category: z.string().trim().min(1).max(60),
  amount: amountField,
});
// Categoria é fixa depois de criada (mudar = remover + criar) — evita meta órfã.
const updateSchema = z.object({ amount: amountField });

const level = (pct: number) => (pct >= 100 ? "over" : pct >= 80 ? "warning" : "ok");

export async function budgetRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);
  app.addHook("preHandler", requireActiveForMutations);

  // Lista metas + gasto do mês (subquery por linha; poucas metas → sem round-trip N+1).
  app.get("/api/budgets", async (req, reply) => {
    const { firstISO, lastISO } = monthBoundsLocal();
    const { rows } = await query<{ id: string; category: string; amount: number; spent: number }>(
      `SELECT b.id, b.category, b.amount::float AS amount,
              COALESCE((
                SELECT SUM(t.amount) FROM public.transactions t
                 WHERE t.user_id = b.user_id AND t.category = b.category
                   AND t.transaction_date >= $2 AND t.transaction_date <= $3
                   AND ${realExpenseCond("t")}
              ), 0)::float AS spent
         FROM public.budgets b
        WHERE b.user_id = $1
        ORDER BY b.category`,
      [req.authUser!.id, firstISO, lastISO],
    );
    const budgets = rows.map((r) => {
      const pct = r.amount > 0 ? Math.round((r.spent / r.amount) * 100) : 0;
      return { ...r, spent: r.spent, pct, level: level(pct), remaining: Math.max(0, r.amount - r.spent) };
    });
    const totals = budgets.reduce(
      (a, b) => ({ amount: a.amount + b.amount, spent: a.spent + b.spent }),
      { amount: 0, spent: 0 },
    );
    return reply.send({ budgets, totals, period: { from: firstISO, to: lastISO } });
  });

  // Cria/atualiza a meta da categoria (uma por categoria — UNIQUE user+category).
  app.post("/api/budgets", async (req, reply) => {
    const p = createSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const { category, amount } = p.data;
    // A categoria deve existir como DESPESA do usuário — evita meta órfã/typo e
    // canonicaliza o nome (case-insensitive) para casar com o cálculo do gasto.
    const cat = await one<{ name: string }>(
      `SELECT name FROM public.categories WHERE user_id=$1 AND lower(name)=lower($2) AND type='expense' LIMIT 1`,
      [req.authUser!.id, category],
    );
    if (!cat) return reply.code(400).send({ error: "Escolha uma categoria de despesa existente." });
    const row = await one(
      `INSERT INTO public.budgets (user_id, category, amount) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, category) DO UPDATE SET amount = EXCLUDED.amount, updated_at = now()
       RETURNING id, category, amount::float AS amount`,
      [req.authUser!.id, cat.name, amount],
    );
    return reply.code(201).send({ budget: row });
  });

  // Só altera o valor (a categoria é fixa; mudar = remover + criar).
  app.patch("/api/budgets/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const p = updateSchema.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ error: "Dados inválidos" });
    const row = await one(
      `UPDATE public.budgets SET amount=$1, updated_at=now()
        WHERE id=$2 AND user_id=$3
        RETURNING id, category, amount::float AS amount`,
      [p.data.amount, id.data, req.authUser!.id],
    );
    if (!row) return reply.code(404).send({ error: "Meta não encontrada" });
    return reply.send({ budget: row });
  });

  app.delete("/api/budgets/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const r = await query("DELETE FROM public.budgets WHERE id=$1 AND user_id=$2", [id.data, req.authUser!.id]);
    if (!r.rowCount) return reply.code(404).send({ error: "Meta não encontrada" });
    return reply.code(204).send();
  });
}
