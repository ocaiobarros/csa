// Parcelamento: "comprei uma TV em 10x de 200" / "1000 em 10x" / "em 12x de 150".
// Cria N transações — a 1ª realizada agora e as demais planejadas (planned) nos
// meses seguintes. É o jeito que o brasileiro compra; o parser normal só pegava
// um valor único.

import { createHash } from "node:crypto";
import { withTransaction, isUniqueViolation } from "../db";
import { logSystem } from "../lib/syslog";
import { normalize } from "./normalize";
import { matchCategory } from "./parser";
import { localTodayISO } from "../lib/time";
import { resolveCardId, cardLimitAlert } from "./cards";
import { ensureInvoice } from "../lib/invoices";
import { syncInvoiceReminders } from "../lib/reminders";

const fmtBRL = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pad = (n: number) => String(n).padStart(2, "0");

// Converte "200" / "1.500,00" / "1500" / "200,50" em número.
function parseAmountToken(s: string): number | null {
  let x = s.trim();
  if (x.includes(",")) x = x.replace(/\./g, "").replace(",", ".");
  else {
    const parts = x.split(".");
    if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3)) x = x.replace(/\./g, "");
  }
  const n = Number(x);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function parseInstallments(raw: string): { count: number; perAmount: number } | null {
  const t = normalize(raw);
  const cx = t.match(/(\d{1,2})\s*x\b/);
  if (!cx) return null;
  const count = Number(cx[1]);
  if (count < 2 || count > 60) return null;

  let per: number | null = null;
  // "Nx de VALOR" ou "Nx VALOR" → por parcela.
  const after = t.match(/\d{1,2}\s*x\s*(?:de\s*)?(?:r\$\s*)?(\d[\d.,]*)/);
  if (after) per = parseAmountToken(after[1]);

  let total: number | null = null;
  if (per == null) {
    // "VALOR ... em Nx" → valor total.
    const before = t.match(/(\d[\d.,]*)\s*(?:reais\s*)?(?:em\s*)?\d{1,2}\s*x/);
    if (before) total = parseAmountToken(before[1]);
  }

  const perAmount = per != null ? per : total != null ? total / count : null;
  if (perAmount == null || !(perAmount > 0)) return null;
  return { count, perAmount: Math.round(perAmount * 100) / 100 };
}

export async function handleInstallmentPurchase(
  source: string, userId: string, raw: string, timestamp: string,
  inst: { count: number; perAmount: number },
): Promise<{ reply: string; ok: boolean }> {
  const category = matchCategory(raw) ?? "Outros";
  const total = Math.round(inst.perAmount * inst.count * 100) / 100;
  const idem = createHash("sha256").update(`inst:${userId}:${timestamp}:${raw}`).digest("hex");
  const [y, m, d] = localTodayISO().split("-").map(Number);
  const dayClamped = Math.min(d, 28); // evita estouro de mês (ex.: dia 31)

  // Cartão (opcional): cada parcela cai na fatura do SEU mês. Ambíguo → caixa.
  const cr = await resolveCardId(userId, raw);
  const cardId = cr && !("ambiguous" in cr) ? cr.id : null;
  // Faturas criadas neste lote — agendamos os lembretes só APÓS o commit.
  const novasFaturas: Array<{ id: string; card_name: string; due_date: string }> = [];

  try {
    await withTransaction(async (client) => {
      for (let k = 0; k < inst.count; k++) {
        const due = new Date(Date.UTC(y, m - 1 + k, dayClamped));
        const dateISO = `${due.getUTCFullYear()}-${pad(due.getUTCMonth() + 1)}-${pad(due.getUTCDate())}`;
        const realized = k === 0;
        // Fatura do ciclo da data DESTA parcela (mês k à frente).
        const inv = cardId ? await ensureInvoice(client, userId, cardId, dateISO) : null;
        if (inv?.created) novasFaturas.push({ id: inv.id, card_name: inv.card_name, due_date: inv.due_date });
        await client.query(
          `INSERT INTO public.transactions
             (user_id, amount, type, category, description, source, transaction_date, due_date, status, idempotency_key, card_id, invoice_id)
           VALUES ($1, $2, 'expense', $3, $4, 'whatsapp', $5::date, $6::date, $7, $8, $9, $10)`,
          [
            userId, inst.perAmount, category,
            `Parcela ${k + 1}/${inst.count}`,
            dateISO, realized ? null : dateISO,
            realized ? "realized" : "planned",
            realized ? idem : null, // a chave só na 1ª — barra reenvio do lote todo
            inv ? cardId : null, inv?.id ?? null,
          ],
        );
      }
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { reply: "Já registrei essas parcelas antes. Tudo certo. ✅", ok: true };
    throw err;
  }

  // Commit ok: agenda os lembretes de vencimento das faturas novas.
  for (const f of novasFaturas) {
    await syncInvoiceReminders(f.id, userId, f.card_name, f.due_date, "open").catch(() => {});
  }

  await logSystem(source, "info", "Parcelamento registrado", { count: inst.count, per: inst.perAmount, category }, userId);
  let reply = `Parcelei: ${inst.count}x de ${fmtBRL(inst.perAmount)} (total ${fmtBRL(total)}) em ${category}.\nA 1ª entra agora e as próximas ficam previstas nos meses seguintes. ✅`;
  // Alerta de estouro de limite: o parcelamento compromete o valor TOTAL de uma vez.
  if (cardId) {
    const limAlerta = await cardLimitAlert(userId, cardId, total);
    if (limAlerta) reply += `\n\n${limAlerta}`;
  }
  return { reply, ok: true };
}
