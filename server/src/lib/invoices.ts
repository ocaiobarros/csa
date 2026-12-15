// Ciclo de fatura de cartão de crédito.
//
// Uma compra entra na fatura definida pelo DIA DE FECHAMENTO do cartão: compra
// no dia do fechamento ou antes entra na fatura que fecha neste mês; depois do
// fechamento, rola para a do mês seguinte. O vencimento sai do fechamento: se o
// dia de vencimento é maior que o de fechamento, vence no mesmo mês; senão, no
// mês seguinte (o clássico "vence ~10 dias depois de fechar").
//
// `invoiceCycleFor` é PURA (recebe a data como ISO, não lê relógio). Toda a
// aritmética é em UTC, igual ao parcelamento (installments.ts).

import type { Pool, PoolClient } from "pg";
import { pool, withTransaction } from "../db";
import { localTodayISO } from "./time";
import { syncInvoiceReminders } from "./reminders";

// Aceita tanto um client de transação (installments/web POST) quanto o pool
// direto (worker da fila). O upsert da fatura é atômico, então não exige um
// client dedicado.
type Querier = Pick<Pool | PoolClient, "query">;

const pad = (n: number): string => String(n).padStart(2, "0");

function daysInMonth(y: number, m0: number): number {
  // m0 = mês 0-based; dia 0 do mês seguinte = último dia deste mês.
  return new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
}

// Normaliza (ano, mês possivelmente fora de 0..11, dia) para uma data válida,
// grampeando o dia ao tamanho do mês (ex.: 31 em fevereiro → 28/29).
function cycleDate(y: number, m0: number, day: number): { y: number; m0: number; iso: string } {
  const base = new Date(Date.UTC(y, m0, 1));
  const ny = base.getUTCFullYear();
  const nm0 = base.getUTCMonth();
  const d = Math.min(day, daysInMonth(ny, nm0));
  return { y: ny, m0: nm0, iso: `${ny}-${pad(nm0 + 1)}-${pad(d)}` };
}

export interface InvoiceCycle {
  closingDate: string; // YYYY-MM-DD
  dueDate: string; // YYYY-MM-DD
}

export function invoiceCycleFor(dateISO: string, closingDay: number, dueDay: number): InvoiceCycle {
  const [y, m, d] = dateISO.split("-").map(Number);
  const m0 = m - 1;
  const closeThis = Math.min(closingDay, daysInMonth(y, m0));
  // Ciclo: neste mês se a compra é até o fechamento; senão, mês seguinte.
  const close = cycleDate(y, d <= closeThis ? m0 : m0 + 1, closingDay);
  // Vencimento: mesmo mês do fechamento se dueDay > closingDay; senão mês seguinte.
  const due = cycleDate(close.y, dueDay > closingDay ? close.m0 : close.m0 + 1, dueDay);
  return { closingDate: close.iso, dueDate: due.iso };
}

export interface EnsuredInvoice {
  id: string;
  due_date: string; // YYYY-MM-DD
  status: string;
  created: boolean; // true se a fatura foi criada agora (para agendar lembrete)
  card_name: string;
}

// Encontra ou cria a fatura do ciclo a que `dateISO` pertence, para o cartão.
// Recebe um client pg (roda dentro de withTransaction no parcelamento, ou com um
// client dedicado no worker). Retorna null se o cartão não existe/não é do usuário.
export async function ensureInvoice(
  client: Querier,
  userId: string,
  cardId: string,
  dateISO: string,
): Promise<EnsuredInvoice | null> {
  const card = await client.query<{ name: string; closing_day: number; due_day: number }>(
    "SELECT name, closing_day, due_day FROM public.credit_cards WHERE id = $1 AND user_id = $2 AND archived = false",
    [cardId, userId],
  );
  if (card.rowCount === 0) return null;
  const { closingDate, dueDate } = invoiceCycleFor(dateISO, card.rows[0].closing_day, card.rows[0].due_day);
  const res = await client.query<Omit<EnsuredInvoice, "card_name">>(
    `INSERT INTO public.card_invoices (user_id, card_id, closing_date, due_date, status)
     VALUES ($1, $2, $3::date, $4::date, 'open')
     ON CONFLICT (card_id, closing_date) DO UPDATE SET updated_at = now()
     RETURNING id, to_char(due_date, 'YYYY-MM-DD') AS due_date, status, (xmax = 0) AS created`,
    [userId, cardId, closingDate, dueDate],
  );
  return { ...res.rows[0], card_name: card.rows[0].name };
}

export interface OpeningInstallment {
  amount: number; // valor de cada parcela
  count: number; // quantas parcelas ainda faltam
}
export interface OpeningBalance {
  currentInvoice?: number | null; // fatura atual em aberto (vence agora)
  installments?: OpeningInstallment[]; // parcelamentos em andamento
}

// Saldo inicial do cartão (quando o usuário já usava antes de cadastrar):
// - a fatura atual entra como despesa "Saldo anterior do cartão" na fatura de hoje;
// - as parcelas a vencer entram como despesas PLANNED, cada uma na sua fatura
//   futura (mês k à frente), pra o disponível já contar tudo mas pagar a fatura
//   atual NÃO liberar as parcelas futuras.
// Nada sai do caixa até cada fatura ser paga (aí settleInvoice as realiza).
export async function seedCardOpeningBalance(userId: string, cardId: string, opts: OpeningBalance): Promise<void> {
  const current = opts.currentInvoice ?? 0;
  if (current > 0) {
    const inv = await ensureInvoice(pool, userId, cardId, localTodayISO());
    if (inv) {
      await pool.query(
        `INSERT INTO public.transactions
           (user_id, amount, type, category, description, source, transaction_date, status, card_id, invoice_id)
         VALUES ($1, $2, 'expense', 'Contas', 'Saldo anterior do cartão', 'app', CURRENT_DATE, 'realized', $3, $4)`,
        [userId, current, cardId, inv.id],
      );
      if (inv.created) await syncInvoiceReminders(inv.id, userId, inv.card_name, inv.due_date, "open").catch(() => {});
    }
  }

  const [y, m, d] = localTodayISO().split("-").map(Number);
  const day = Math.min(d, 28);
  for (const parc of opts.installments ?? []) {
    if (!(parc.amount > 0) || !(parc.count >= 1)) continue;
    for (let k = 1; k <= parc.count; k++) {
      const due = new Date(Date.UTC(y, m - 1 + k, day));
      const dateISO = `${due.getUTCFullYear()}-${pad(due.getUTCMonth() + 1)}-${pad(due.getUTCDate())}`;
      const inv = await ensureInvoice(pool, userId, cardId, dateISO);
      if (!inv) continue;
      await pool.query(
        `INSERT INTO public.transactions
           (user_id, amount, type, category, description, source, transaction_date, due_date, status, card_id, invoice_id)
         VALUES ($1, $2, 'expense', 'Contas', $3, 'app', $4::date, $4::date, 'planned', $5, $6)`,
        [userId, parc.amount, `Parcela a vencer ${k}/${parc.count} (saldo inicial)`, dateISO, cardId, inv.id],
      );
      if (inv.created) await syncInvoiceReminders(inv.id, userId, inv.card_name, inv.due_date, "open").catch(() => {});
    }
  }
}

export type SettleResult =
  | { ok: true; paid: number; computed: number; delta: number }
  | { ok: false; reason: "not_found" | "already_paid" };

// Liquida a fatura: vira 'paid', guarda paid_amount, apaga lembretes pendentes e,
// se o valor pago difere do total derivado, lança uma transação de ajuste amarrada
// à fatura pra o caixa bater exato. Compartilhado entre a rota REST e o WhatsApp.
export async function settleInvoice(userId: string, invoiceId: string, paidAmount?: number): Promise<SettleResult> {
  return withTransaction(async (client) => {
    const inv = await client.query<{ card_id: string; status: string; total: string }>(
      `SELECT ci.card_id, ci.status,
              COALESCE((SELECT SUM(CASE WHEN t.type='expense' THEN t.amount ELSE -t.amount END)
                        FROM public.transactions t WHERE t.invoice_id = ci.id), 0) AS total
       FROM public.card_invoices ci WHERE ci.id = $1 AND ci.user_id = $2 FOR UPDATE`,
      [invoiceId, userId],
    );
    if (inv.rowCount === 0) return { ok: false, reason: "not_found" };
    if (inv.rows[0].status === "paid") return { ok: false, reason: "already_paid" };

    const computed = Number(inv.rows[0].total);
    const paid = paidAmount ?? computed;
    const delta = Math.round((paid - computed) * 100) / 100;

    await client.query(
      "UPDATE public.card_invoices SET status='paid', paid_at=now(), paid_amount=$2, updated_at=now() WHERE id=$1",
      [invoiceId, paid],
    );
    // Pagou a fatura → as parcelas previstas dela viram realizadas (agora saíram
    // do caixa de fato).
    await client.query("UPDATE public.transactions SET status='realized' WHERE invoice_id = $1 AND status = 'planned'", [invoiceId]);
    await client.query("DELETE FROM public.reminder_queue WHERE invoice_id = $1 AND status = 'pending'", [invoiceId]);

    if (Math.abs(delta) >= 0.01) {
      await client.query(
        `INSERT INTO public.transactions
           (user_id, amount, type, category, description, source, transaction_date, status, card_id, invoice_id)
         VALUES ($1,$2,$3,'Contas','Ajuste de fatura','app',CURRENT_DATE,'realized',$4,$5)`,
        [userId, Math.abs(delta), delta > 0 ? "expense" : "income", inv.rows[0].card_id, invoiceId],
      );
    }
    return { ok: true, paid, computed, delta };
  });
}
