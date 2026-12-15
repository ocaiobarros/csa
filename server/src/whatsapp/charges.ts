// Intents de cobrança no WhatsApp: criar, listar (a receber / a pagar) e quitar.
// Regex primeiro, como o resto do bot; funciona sem IA.

import { query, one } from "../db";
import { logSystem } from "../lib/syslog";
import { syncChargeReminders } from "../lib/reminders";
import { normalize, parseAmount } from "./normalize";
import { parseDate } from "./parser";

export type ChargeIntent = "charge_create" | "charge_list_receivable" | "charge_list_payable" | "charge_paid";

const fmtBRL = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function classifyChargeIntent(raw: string): ChargeIntent | null {
  const t = normalize(raw);
  if (!t) return null;
  if (/^(quem me deve|quem ta me devendo|quem esta me devendo|a receber|minhas cobrancas)\b/.test(t)) {
    return "charge_list_receivable";
  }
  if (/^(minhas contas a pagar|contas a pagar|a pagar|o que eu devo|quanto eu devo)\b/.test(t)) {
    return "charge_list_payable";
  }
  // "paguei o aluguel" sem valor é quitação; "paguei 50 no mercado" é transação
  // e o router já classificou como tal antes de chegar aqui.
  if (/^(paguei|quitei|recebi de|ja me pagou|me pagou)\b/.test(t)) return "charge_paid";
  if (/^(cobrar|cobranca de|devo para|devo pro|devo a)\b/.test(t)) return "charge_create";
  return null;
}

/**
 * "cobrar João 500 até dia 10" → { João, 500, 2026-07-10, receivable }
 * "devo para Maria 200"        → { Maria, 200, null, payable }
 */
export function parseChargeCreate(raw: string): {
  direction: "receivable" | "payable";
  counterparty: string;
  amount: number;
  due_date: string | null;
} | null {
  const t = normalize(raw);
  const direction: "receivable" | "payable" = /^(devo para|devo pro|devo a)\b/.test(t) ? "payable" : "receivable";

  const amount = parseAmount(t);
  if (!amount) return null;

  // Nome = o que sobra entre o gatilho e o valor.
  let resto = raw
    .trim()
    .replace(/^\s*(cobrar|cobran[çc]a de|devo para|devo pro|devo a)\s+/i, "")
    .trim();
  const idxValor = resto.search(/\d/);
  if (idxValor > 0) resto = resto.slice(0, idxValor);
  const counterparty = resto
    .replace(/\b(r\$|reais?|de|do|da)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!counterparty) return null;

  const date = parseDate(t);
  const due_date = date ? toISODate(date) : null;

  return { direction, counterparty: counterparty.slice(0, 120), amount, due_date };
}

export async function handleChargeMessage(
  source: string,
  userId: string,
  raw: string,
  intent: ChargeIntent,
): Promise<{ reply: string; ok: boolean }> {
  if (intent === "charge_list_receivable") return listCharges(userId, "receivable");
  if (intent === "charge_list_payable") return listCharges(userId, "payable");
  if (intent === "charge_paid") return markPaid(source, userId, raw);
  return createCharge(source, userId, raw);
}

async function createCharge(source: string, userId: string, raw: string) {
  const p = parseChargeCreate(raw);
  if (!p) {
    return {
      reply: "Não entendi a cobrança. Tenta assim:\n• Cobrar João 500 dia 10\n• Devo para Maria 200",
      ok: false,
    };
  }
  const row = await one<{ id: string }>(
    `INSERT INTO public.charges (user_id, direction, counterparty_name, amount, due_date, description)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [userId, p.direction, p.counterparty, p.amount, p.due_date, raw.trim().slice(0, 500)],
  );
  await syncChargeReminders(row!.id, userId, p.counterparty, p.amount, p.direction, p.due_date, "open");
  await logSystem(source, "info", "Cobrança criada", { direction: p.direction, has_due: !!p.due_date }, userId);

  const quando = p.due_date ? ` (vence ${fmtBR(p.due_date)})` : "";
  const frase =
    p.direction === "receivable"
      ? `Anotado: ${p.counterparty} te deve ${fmtBRL(p.amount)}${quando} ✅`
      : `Anotado: você deve ${fmtBRL(p.amount)} para ${p.counterparty}${quando} ✅`;
  return { reply: p.due_date ? `${frase}\nTe lembro 3 dias antes e no dia.` : frase, ok: true };
}

async function listCharges(userId: string, direction: "receivable" | "payable") {
  const { rows } = await query<{ counterparty_name: string; amount: string; due_date: string | null }>(
    `SELECT counterparty_name, amount, to_char(due_date, 'YYYY-MM-DD') AS due_date
     FROM public.charges
     WHERE user_id = $1 AND direction = $2 AND status = 'open'
     ORDER BY due_date ASC NULLS LAST, created_at DESC
     LIMIT 20`,
    [userId, direction],
  );
  if (rows.length === 0) {
    return {
      reply: direction === "receivable" ? "Ninguém está te devendo nada. 🧉" : "Você não tem contas a pagar anotadas. 🧉",
      ok: true,
    };
  }
  const total = rows.reduce((s, r) => s + Number(r.amount), 0);
  const linhas = rows.map((r) => {
    const venc = r.due_date ? ` — vence ${fmtBR(r.due_date)}${isLate(r.due_date) ? " ⚠️ atrasada" : ""}` : "";
    return `• ${r.counterparty_name}: ${fmtBRL(Number(r.amount))}${venc}`;
  });
  const titulo = direction === "receivable" ? `Quem te deve (${fmtBRL(total)} no total):` : `Suas contas a pagar (${fmtBRL(total)} no total):`;
  return { reply: [titulo, ...linhas].join("\n"), ok: true };
}

async function markPaid(source: string, userId: string, raw: string) {
  const alvo = raw
    .trim()
    .replace(/^\s*(paguei|quitei|recebi de|ja me pagou|me pagou)\s*/i, "")
    .replace(/^(o|a|para|pro|de|do|da)\s+/i, "")
    .replace(/\b(r\$|reais?)\b/gi, " ")
    .replace(/\d+([.,]\d+)?/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!alvo) {
    return { reply: 'Quem foi? Ex.: "paguei o aluguel" ou "recebi de João"', ok: false };
  }
  const row = await one<{ id: string; counterparty_name: string; amount: string; direction: string }>(
    `SELECT id, counterparty_name, amount, direction FROM public.charges
     WHERE user_id = $1 AND status = 'open'
       AND (unaccent_lower(counterparty_name) LIKE '%' || unaccent_lower($2) || '%'
            OR unaccent_lower(COALESCE(description,'')) LIKE '%' || unaccent_lower($2) || '%')
     ORDER BY due_date ASC NULLS LAST, created_at DESC LIMIT 1`,
    [userId, alvo],
  );
  if (!row) {
    return { reply: `Não achei nenhuma cobrança aberta com "${alvo}". Manda "quem me deve" ou "minhas contas a pagar" para ver a lista.`, ok: false };
  }
  await query("UPDATE public.charges SET status='paid', updated_at=now() WHERE id=$1 AND user_id=$2", [row.id, userId]);
  await query("DELETE FROM public.reminder_queue WHERE charge_id=$1 AND status='pending'", [row.id]);
  await logSystem(source, "info", "Cobrança quitada", { direction: row.direction }, userId);

  const v = fmtBRL(Number(row.amount));
  return {
    reply: row.direction === "receivable"
      ? `Boa! Marquei que ${row.counterparty_name} te pagou ${v} ✅`
      : `Boa! Marquei ${row.counterparty_name} (${v}) como pago ✅`,
    ok: true,
  };
}

function toISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function fmtBR(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}`;
}
function isLate(iso: string): boolean {
  return new Date(`${iso}T23:59:59-04:00`).getTime() < Date.now();
}
