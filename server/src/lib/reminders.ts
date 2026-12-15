// Helpers de lembrete: enfileiram na reminder_queue existente, que o worker
// process-reminder-queue já despacha pelo WhatsApp (ele só olha user_id,
// message e next_attempt_at — não precisa saber a origem do lembrete).

import { query } from "../db";

/** Hora local do usuário (timezone IANA por usuário) formatada, a partir de um instante
 *  absoluto (due_at é timestamptz). Não assume UTC nem o horário do servidor. */
function localTime(dueAt: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("pt-BR", { timeZone: timezone, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(dueAt);
  } catch { return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(dueAt); }
}

/**
 * Lembretes de um COMPROMISSO (agenda): um 30 min antes e outro na hora. Idempotente:
 * apaga os pendentes e reinsere só os que estão no futuro. O due_at é um instante
 * absoluto (timestamptz); a mensagem formata a hora no timezone do usuário.
 */
export async function syncCommitmentReminders(
  commitmentId: string, userId: string, title: string, dueAt: Date | null, status: string, timezone: string,
): Promise<void> {
  await query("DELETE FROM public.reminder_queue WHERE commitment_id = $1 AND status = 'pending'", [commitmentId]);
  // 'pending' = agendado (o compromisso ainda vai acontecer). done/canceled não lembram.
  if (!dueAt || status !== "pending" || dueAt.getTime() <= Date.now()) return;
  const when = localTime(dueAt, timezone);
  const before = new Date(dueAt.getTime() - 30 * 60_000);
  // 30 min antes (se ainda no futuro) — reminder_kind único por (commitment, kind).
  if (before.getTime() > Date.now()) {
    await query(
      `INSERT INTO public.reminder_queue (user_id, commitment_id, channel, reminder_kind, message, next_attempt_at)
       VALUES ($1,$2,'whatsapp','commitment_30min',$3,$4)
       ON CONFLICT (commitment_id, reminder_kind) WHERE commitment_id IS NOT NULL AND status='pending' DO NOTHING`,
      [userId, commitmentId, `⏰ Em 30 min: ${title} (${when})`, before.toISOString()]);
  }
  // na hora.
  await query(
    `INSERT INTO public.reminder_queue (user_id, commitment_id, channel, reminder_kind, message, next_attempt_at)
     VALUES ($1,$2,'whatsapp','commitment_due',$3,$4)
     ON CONFLICT (commitment_id, reminder_kind) WHERE commitment_id IS NOT NULL AND status='pending' DO NOTHING`,
    [userId, commitmentId, `🔔 Agora: ${title}`, dueAt.toISOString()]);
}

/**
 * Reagenda os lembretes de uma tarefa: apaga os pendentes e, se a tarefa tem
 * prazo no futuro e não está concluída, enfileira um para a hora do prazo.
 * Apagar antes evita lembrete duplicado/fantasma quando a data muda ou a
 * tarefa é concluída.
 */
export async function syncTaskReminder(
  taskId: string,
  userId: string,
  title: string,
  dueAt: Date | null,
  status: string,
): Promise<void> {
  await query("DELETE FROM public.reminder_queue WHERE task_id = $1 AND status = 'pending'", [taskId]);
  if (!dueAt || status === "done" || dueAt.getTime() <= Date.now()) return;

  await query(
    `INSERT INTO public.reminder_queue (user_id, task_id, channel, reminder_kind, message, next_attempt_at)
     VALUES ($1, $2, 'whatsapp', 'task_due', $3, $4)`,
    [userId, taskId, `⏰ Lembrete: ${title}`, dueAt.toISOString()],
  );
}

/**
 * Lembretes de uma cobrança: um 3 dias antes e outro no dia do vencimento.
 * Só agenda os que ainda estão no futuro — cobrança criada em cima do
 * vencimento não deve disparar o aviso de "3 dias antes" atrasado.
 */
export async function syncChargeReminders(
  chargeId: string,
  userId: string,
  counterparty: string,
  amount: number,
  direction: "receivable" | "payable",
  dueDate: string | null,
  status: string,
): Promise<void> {
  await query("DELETE FROM public.reminder_queue WHERE charge_id = $1 AND status = 'pending'", [chargeId]);
  if (!dueDate || status !== "open") return;

  const valor = amount.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const verbo = direction === "receivable" ? "receber de" : "pagar para";
  // 09:00 no fuso do produto (UTC-4) = 13:00 UTC — lembrete de manhã, não à meia-noite.
  const dayStart = new Date(`${dueDate}T13:00:00.000Z`);
  const agenda: Array<{ kind: string; at: Date; msg: string }> = [
    {
      kind: "charge_due_3d",
      at: new Date(dayStart.getTime() - 3 * 24 * 60 * 60 * 1000),
      msg: `📅 Em 3 dias: ${verbo} ${counterparty} — ${valor} (vence ${formatBR(dueDate)})`,
    },
    {
      kind: "charge_due",
      at: dayStart,
      msg: `📅 Hoje: ${verbo} ${counterparty} — ${valor}`,
    },
  ];

  for (const a of agenda) {
    if (a.at.getTime() <= Date.now()) continue;
    await query(
      `INSERT INTO public.reminder_queue (user_id, charge_id, channel, reminder_kind, message, next_attempt_at)
       VALUES ($1, $2, 'whatsapp', $3, $4, $5)`,
      [userId, chargeId, a.kind, a.msg, a.at.toISOString()],
    );
  }
}

/**
 * Lembretes de vencimento da fatura de cartão: um 3 dias antes e outro no dia.
 * Sem valor na mensagem (a fatura muda a cada compra) — manda conferir no app.
 * Só agenda os que ainda estão no futuro; ao pagar, os pendentes são apagados.
 */
export async function syncInvoiceReminders(
  invoiceId: string,
  userId: string,
  cardName: string,
  dueDate: string,
  status: string,
): Promise<void> {
  await query("DELETE FROM public.reminder_queue WHERE invoice_id = $1 AND status = 'pending'", [invoiceId]);
  if (status === "paid") return;

  const dayStart = new Date(`${dueDate}T13:00:00.000Z`); // 09:00 no fuso do produto (UTC-4)
  const agenda: Array<{ kind: string; at: Date; msg: string }> = [
    {
      kind: "invoice_due_3d",
      at: new Date(dayStart.getTime() - 3 * 24 * 60 * 60 * 1000),
      msg: `🧾 Em 3 dias vence a fatura do ${cardName} (${formatBR(dueDate)}). Confira o valor no app 🧉`,
    },
    {
      kind: "invoice_due",
      at: dayStart,
      msg: `🧾 Hoje vence a fatura do ${cardName}. Não esqueça de pagar 🧉`,
    },
  ];

  for (const a of agenda) {
    if (a.at.getTime() <= Date.now()) continue;
    await query(
      `INSERT INTO public.reminder_queue (user_id, invoice_id, channel, reminder_kind, message, next_attempt_at)
       VALUES ($1, $2, 'whatsapp', $3, $4, $5)`,
      [userId, invoiceId, a.kind, a.msg, a.at.toISOString()],
    );
  }
}

function formatBR(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}
