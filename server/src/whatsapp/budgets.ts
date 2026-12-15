// Metas de orçamento por categoria: definir, listar, remover — e alertar quando
// o gasto do mês na categoria cruza 80% / 100% da meta.

import { query, one } from "../db";
import { logSystem } from "../lib/syslog";
import { normalize, parseAmount } from "./normalize";
import { matchCategory } from "./parser";
import { monthBoundsLocal } from "../lib/time";

export type BudgetIntent = "budget_set" | "budget_list" | "budget_remove";

const fmtBRL = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const HAS_BUDGET = /(teto|meta|metas|limite|limites|or[çc]amento)/;

export function classifyBudgetIntent(raw: string): BudgetIntent | null {
  const t = normalize(raw);
  if (!t) return null;
  if (/^(minhas|meus|quais|ver|listar?)\b.*(metas|tetos|limites|or[çc]amentos?)\b/.test(t)) return "budget_list";
  if (!HAS_BUDGET.test(t)) return null;
  if (/^(tira|tirar|remove|remover|apaga|apagar|apague|cancela|cancelar|exclui|excluir)\b/.test(t)) return "budget_remove";
  if (/^(poe|poem|poe|coloca|colocar|define|definir|criar?|cria|quero|seta)\b/.test(t) || /\bde\s+[\d]/.test(t)) {
    if (/\d/.test(t)) return "budget_set";
  }
  return null;
}

// parseAmount agora vem de ./normalize (fonte única — TM-002).

async function monthSpend(userId: string, category: string): Promise<number> {
  const { firstISO, lastISO } = monthBoundsLocal();
  const row = await one<{ total: string }>(
    `SELECT COALESCE(SUM(amount),0) AS total FROM public.transactions
     WHERE user_id=$1 AND type='expense' AND status='realized' AND category=$2
       AND transaction_date>=$3 AND transaction_date<=$4`,
    [userId, category, firstISO, lastISO],
  );
  return Number(row?.total ?? 0);
}

export async function handleBudget(source: string, userId: string, raw: string, intent: BudgetIntent): Promise<{ reply: string; ok: boolean }> {
  if (intent === "budget_list") {
    const { rows } = await query<{ category: string; amount: string }>(
      "SELECT category, amount FROM public.budgets WHERE user_id=$1 ORDER BY category", [userId]);
    if (rows.length === 0) return { reply: 'Você ainda não definiu metas. Ex.: "põe um teto de 1000 em alimentação". 🧉', ok: true };
    const linhas = ["Suas metas do mês:"];
    for (const r of rows) {
      const spent = await monthSpend(userId, r.category);
      const pct = Math.round((spent / Number(r.amount)) * 100);
      linhas.push(`• ${r.category}: ${fmtBRL(spent)} de ${fmtBRL(Number(r.amount))} (${pct}%)`);
    }
    return { reply: linhas.slice(0, 8).join("\n"), ok: true };
  }

  const category = matchCategory(raw);
  if (!category) return { reply: "Não reconheci a categoria. Ex.: Alimentação, Transporte, Lazer, Saúde… 🧉", ok: false };

  if (intent === "budget_remove") {
    const r = await query("DELETE FROM public.budgets WHERE user_id=$1 AND category=$2", [userId, category]);
    return r.rowCount ? { reply: `Meta de ${category} removida. ✅`, ok: true } : { reply: `Você não tinha meta em ${category}.`, ok: true };
  }

  // budget_set
  const amount = parseAmount(raw);
  if (amount == null) return { reply: 'Qual o valor da meta? Ex.: "põe um teto de 1000 em alimentação". 🧉', ok: false };
  await query(
    `INSERT INTO public.budgets (user_id, category, amount) VALUES ($1,$2,$3)
     ON CONFLICT (user_id, category) DO UPDATE SET amount=EXCLUDED.amount, updated_at=now()`,
    [userId, category, amount]);
  await logSystem(source, "info", "Meta definida", { category, amount }, userId);
  const spent = await monthSpend(userId, category);
  return { reply: `Meta definida: até ${fmtBRL(amount)}/mês em ${category}. Já usou ${fmtBRL(spent)} este mês — eu te aviso ao chegar perto. 🧉`, ok: true };
}

// Chamado após cada gasto: alerta SÓ quando o total do mês CRUZA 80% ou 100% da
// meta com esta transação (evita repetir o aviso a cada gasto). Conta realizado +
// pendentes na fila (a transação atual já está enfileirada), pra não subcontar.
export async function budgetAlert(userId: string, category: string, addedAmount: number): Promise<string | null> {
  const b = await one<{ amount: string }>("SELECT amount FROM public.budgets WHERE user_id=$1 AND category=$2", [userId, category]);
  if (!b) return null;
  const budget = Number(b.amount);
  const realized = await monthSpend(userId, category);
  const pend = await one<{ t: string }>(
    `SELECT COALESCE(SUM((payload->>'amount')::numeric),0) AS t FROM public.transaction_queue
     WHERE payload->>'user_id'=$1 AND payload->>'type'='expense' AND payload->>'category'=$2 AND status='pending'`,
    [userId, category]);
  const after = realized + Number(pend?.t ?? 0); // inclui a transação atual (já enfileirada)
  const before = after - addedAmount;
  const cross = (thr: number) => before < thr && after >= thr;
  if (cross(budget)) return `⚠️ Você estourou a meta de ${category}: ${fmtBRL(after)} de ${fmtBRL(budget)}.`;
  if (cross(budget * 0.8)) return `🟡 Atenção: já usou ${Math.round((after / budget) * 100)}% da meta de ${category} (${fmtBRL(after)} de ${fmtBRL(budget)}).`;
  return null;
}
