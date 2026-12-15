// Fonte ÚNICA da semântica financeira (TM-010). Usa EXATAMENTE as mesmas
// expressões do endpoint /api/dashboard (routes/transactions.ts) e a classe
// efetiva de expenseClass.ts, para que WhatsApp, painel, relatórios e API
// reconciliem AO CENTAVO para o mesmo usuário/período.
import { one, query } from "../db";
import { mclassExpr } from "./expenseClass";

/**
 * Saldo bancário REAL acumulado (todo o histórico, exclui 'planned').
 * = opening do perfil + Σ aberturas das contas + Σ(entradas − saídas liquidadas).
 * Compra de cartão com fatura NÃO paga não sai do caixa (evita dupla contagem).
 * Idêntico ao bloco "SALDO" do /api/dashboard.
 */
export async function bankBalance(userId: string): Promise<number> {
  const row = await one<{ saldo: number }>(
    `SELECT COALESCE((SELECT opening_balance FROM public.profiles WHERE id=$1),0)::float
            + COALESCE((SELECT SUM(opening_balance) FROM public.accounts WHERE user_id=$1),0)::float
            + COALESCE(SUM(CASE WHEN type='income' THEN amount
                                WHEN (invoice_id IS NULL OR EXISTS (SELECT 1 FROM public.card_invoices ci WHERE ci.id=transactions.invoice_id AND ci.status='paid'))
                                THEN -amount ELSE 0 END),0)::float AS saldo
       FROM public.transactions WHERE user_id=$1 AND status <> 'planned'`,
    [userId],
  );
  return round2(row?.saldo ?? 0);
}

/** Total comprometido em faturas de cartão ainda NÃO pagas (todo o histórico). */
export async function openInvoicesTotal(userId: string): Promise<number> {
  const row = await one<{ total: number }>(
    `SELECT COALESCE(SUM(amount),0)::float total FROM public.transactions t
       WHERE t.user_id=$1 AND t.status<>'planned' AND t.type='expense'
         AND t.card_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.card_invoices ci WHERE ci.id=t.invoice_id AND ci.status='paid')`,
    [userId],
  );
  return round2(row?.total ?? 0);
}

export interface PeriodTotals {
  consumo: number;   // despesa efetiva (MCLASS='expense'), exclui transfer/needs_review
  receita: number;   // receita efetiva (MCLASS='income')
  transfer: number;
  needsReview: number;
  byCategoryExpense: Array<{ category: string; total: number; n: number }>;
  byCategoryIncome: Array<{ category: string; total: number; n: number }>;
}

/** Totais do PERÍODO por classe efetiva — mesma regra do /api/dashboard. */
export async function periodTotals(userId: string, firstISO: string, lastISO: string): Promise<PeriodTotals> {
  const cond = "user_id=$1 AND transaction_date >= $2 AND transaction_date <= $3 AND status <> 'planned'";
  const P = [userId, firstISO, lastISO];
  const byClass = (await query<{ mclass: string; total: number }>(
    `SELECT ${mclassExpr()} AS mclass, COALESCE(SUM(amount),0)::float total
       FROM public.transactions WHERE ${cond} GROUP BY 1`, P)).rows;
  const g = (k: string) => round2(byClass.find((r) => r.mclass === k)?.total ?? 0);
  const catExpense = (await query<{ category: string; total: number; n: number }>(
    `SELECT category, SUM(amount)::float total, COUNT(*)::int n
       FROM public.transactions WHERE ${cond} AND ${mclassExpr()}='expense'
       GROUP BY category ORDER BY SUM(amount) DESC`, P)).rows;
  const catIncome = (await query<{ category: string; total: number; n: number }>(
    `SELECT category, SUM(amount)::float total, COUNT(*)::int n
       FROM public.transactions WHERE ${cond} AND ${mclassExpr()}='income'
       GROUP BY category ORDER BY SUM(amount) DESC`, P)).rows;
  return {
    consumo: g("expense"), receita: g("income"), transfer: g("transfer"), needsReview: g("needs_review"),
    byCategoryExpense: catExpense.map((r) => ({ ...r, total: round2(r.total) })),
    byCategoryIncome: catIncome.map((r) => ({ ...r, total: round2(r.total) })),
  };
}

function round2(n: number): number { return Math.round(n * 100) / 100; }
