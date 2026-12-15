// Workers: fila de transações, fila de lembretes, resumo diário e limpeza.
// Acionados pelos systemd timers via endpoints internos (CRON_SECRET).
// Portados 1:1 dos processadores originais; dispatch de WhatsApp via Baileys.

import { query, one, isUniqueViolation, pool } from "../db";
import { ensureInvoice } from "../lib/invoices";
import { syncInvoiceReminders } from "../lib/reminders";
import { logSystem } from "../lib/syslog";
import { sendWhatsApp, getWhatsAppStatus } from "../whatsapp/baileys";
import { isCloudProvider, sendReminderCloud } from "../whatsapp/cloud";
import { humanizeReply } from "../ai/layer";
import { fetchUsdBrl } from "../lib/fx";
import { localTodayISO, localYesterdayISO, monthBoundsLocal } from "../lib/time";
import { deleteAllUserDocuments } from "../lib/storage";
import { getSetting, setSetting, getOperatorPhone, getOpsConfig } from "../lib/settings";
import { sendWhatsAppSmart } from "../lib/waSend";
import { config } from "../config";

const fmtBRL = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function txBackoff(attempts: number): number {
  return [1, 2, 5, 15, 60][Math.min(attempts, 4)];
}
function remBackoff(attempts: number): number {
  return [1, 5, 15, 30, 60][Math.min(attempts, 4)];
}

// ---------- Fila de transações ----------
export async function processTransactionQueue(): Promise<Record<string, number>> {
  const BATCH = 25;
  // Libera locks órfãos (> 5 min).
  await query(
    `UPDATE public.transaction_queue SET status='pending', locked_at=NULL
     WHERE status='processing' AND locked_at < now() - interval '5 minutes'`,
  );

  const { rows: jobs } = await query<{
    id: string; payload: Record<string, unknown>; attempts: number; max_attempts: number; idempotency_key: string;
  }>(
    `SELECT id, payload, attempts, max_attempts, idempotency_key
     FROM public.transaction_queue
     WHERE status='pending' AND next_attempt_at <= now()
     ORDER BY next_attempt_at ASC LIMIT $1`,
    [BATCH],
  );
  if (jobs.length === 0) return { processed: 0 };

  let ok = 0, dead = 0, retried = 0;
  for (const job of jobs) {
    // Lock otimista.
    const locked = await one<{ id: string }>(
      `UPDATE public.transaction_queue SET status='processing', locked_at=now()
       WHERE id=$1 AND status='pending' RETURNING id`,
      [job.id],
    );
    if (!locked) continue;

    const payload = job.payload;
    const userId = payload.user_id as string | undefined;
    if (!userId) {
      await query(
        `UPDATE public.transaction_queue SET status='failed', attempts=attempts+1,
         last_error='missing user_id', processed_at=now() WHERE id=$1`,
        [job.id],
      );
      dead++;
      continue;
    }

    try {
      const amount = Number(payload.amount);
      const type = payload.type as "income" | "expense";
      if (!(amount > 0) || (type !== "income" && type !== "expense")) throw new Error("invalid payload");

      // Compra no cartão: resolve a fatura do ciclo de hoje. Se o cartão sumiu
      // (arquivado/excluído), cai pra caixa (card_id nulo).
      let cardId = (payload.card_id as string | undefined) ?? null;
      let invoiceId: string | null = null;
      if (cardId) {
        const inv = await ensureInvoice(pool, userId, cardId, localTodayISO());
        if (inv) {
          invoiceId = inv.id;
          if (inv.created) await syncInvoiceReminders(inv.id, userId, inv.card_name, inv.due_date, "open").catch(() => {});
        } else {
          cardId = null;
        }
      }

      // Data do lançamento: usa a data do payload (ex.: data lida na foto da nota)
      // quando vier num formato válido; senão, hoje. Não aceita data futura.
      const rawDate = payload.transaction_date;
      const txDate =
        typeof rawDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) && rawDate <= localTodayISO()
          ? rawDate
          : localTodayISO();

      let txId: string | undefined;
      let wasReplay = false;
      try {
        const tx = await one<{ id: string }>(
          `INSERT INTO public.transactions
             (user_id, amount, type, category, description, source, transaction_date, idempotency_key, card_id, invoice_id)
           VALUES ($1,$2,$3,$4,$5,$6, $8::date, $7, $9, $10) RETURNING id`,
          [userId, amount, type, (payload.category as string) || "Outros",
            (payload.description as string) ?? null, (payload.source as string) || "whatsapp",
            job.idempotency_key, txDate, cardId, invoiceId],
        );
        txId = tx?.id;
      } catch (err) {
        if (isUniqueViolation(err) && job.idempotency_key) {
          const existing = await one<{ id: string }>(
            "SELECT id FROM public.transactions WHERE idempotency_key=$1", [job.idempotency_key]);
          if (!existing?.id) throw err;
          txId = existing.id;
          wasReplay = true;
        } else {
          throw err;
        }
      }

      const rec = payload.recurrence as { day_of_month?: number; rule?: string } | null | undefined;
      if (!wasReplay && rec && typeof rec.day_of_month === "number") {
        const day = Math.max(1, Math.min(28, rec.day_of_month));
        const now = new Date();
        const next = new Date(now.getFullYear(), now.getMonth(), day);
        if (next <= now) next.setMonth(next.getMonth() + 1);
        await query(
          `INSERT INTO public.recurring_transactions
             (user_id, type, amount, description, recurrence_rule, day_of_month, next_run_at, active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,true)`,
          [userId, type, amount, (payload.description as string) ?? null, rec.rule || "monthly", day, next.toISOString()],
        );
      }

      await query(
        `UPDATE public.transaction_queue SET status='done', transaction_id=$2, processed_at=now(), last_error=NULL
         WHERE id=$1 AND status IN ('processing','pending')`,
        [job.id, txId],
      );
      ok++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const attempts = job.attempts + 1;
      if (attempts >= job.max_attempts) {
        await query(
          "UPDATE public.transaction_queue SET status='failed', attempts=$2, last_error=$3, processed_at=now() WHERE id=$1",
          [job.id, attempts, msg],
        );
        await logSystem("process-transaction-queue", "error", "Job esgotou retries", { job_id: job.id, error: msg }, userId);
        dead++;
      } else {
        const next = new Date(Date.now() + txBackoff(attempts) * 60_000).toISOString();
        await query(
          "UPDATE public.transaction_queue SET status='pending', attempts=$2, last_error=$3, next_attempt_at=$4, locked_at=NULL WHERE id=$1",
          [job.id, attempts, msg, next],
        );
        retried++;
      }
    }
  }
  const result = { processed: jobs.length, ok, dead, retried };
  await logSystem("process-transaction-queue", "info", "Lote processado", result);
  return result;
}

// ---------- Fila de lembretes ----------
export async function processReminderQueue(): Promise<Record<string, number>> {
  const BATCH = 50;
  // Reaper: 'sending' presos (processo morreu entre o claim e o resultado) voltam a
  // 'pending' para reprocesso — sem retry eterno (respeita o teto de attempts).
  await query(`UPDATE public.reminder_queue SET status='pending', updated_at=now()
               WHERE status='sending' AND updated_at < now() - interval '5 minutes'`);
  const { rows: jobs } = await query<{
    id: string; user_id: string; channel: string; message: string; attempts: number;
  }>(
    `SELECT id, user_id, channel, message, attempts
     FROM public.reminder_queue
     WHERE status='pending' AND next_attempt_at <= now()
     ORDER BY next_attempt_at ASC LIMIT $1`,
    [BATCH],
  );
  if (jobs.length === 0) return { processed: 0 };

  let sent = 0, failed = 0, dead = 0;
  for (const job of jobs) {
    // CLAIM ATÔMICO — garante DISPARO ÚNICO: só um worker envia este lembrete, mesmo
    // sob concorrência/retry/restart. Se outro já reivindicou, rowCount=0 → pula.
    const claimed = await query(
      "UPDATE public.reminder_queue SET status='sending', updated_at=now() WHERE id=$1 AND status='pending' RETURNING id", [job.id]);
    if (claimed.rowCount === 0) continue;

    const profile = await one<{ phone_number: string | null; subscription_status: string; wa_jid: string | null; full_name: string | null }>(
      "SELECT phone_number, subscription_status, wa_jid, full_name FROM public.profiles WHERE id=$1", [job.user_id]);

    // Sem telefone ou plano inativo → descarta o lembrete.
    if (!profile?.phone_number || profile.subscription_status !== "active") {
      await query("UPDATE public.reminder_queue SET status='skipped', updated_at=now() WHERE id=$1", [job.id]);
      continue;
    }

    // Session-aware na Cloud: texto livre se dentro da janela de 24h; senão, template.
    const ok = job.channel !== "whatsapp"
      ? false
      : isCloudProvider()
        ? await sendReminderCloud(profile.phone_number, profile.full_name ?? "", job.message)
        : await sendWhatsApp(profile.phone_number, job.message, profile.wa_jid);
    if (ok) {
      await query("UPDATE public.reminder_queue SET status='sent', sent_at=now(), updated_at=now() WHERE id=$1", [job.id]);
      sent++;
    } else {
      const attempts = job.attempts + 1;
      if (attempts >= 5) {
        await query("UPDATE public.reminder_queue SET status='failed', attempts=$2, updated_at=now() WHERE id=$1", [job.id, attempts]);
        dead++;
      } else {
        const next = new Date(Date.now() + remBackoff(attempts) * 60_000).toISOString();
        await query(
          "UPDATE public.reminder_queue SET status='pending', attempts=$2, next_attempt_at=$3, updated_at=now() WHERE id=$1",
          [job.id, attempts, next],
        );
        failed++;
      }
    }
  }
  const result = { processed: jobs.length, sent, failed, dead };
  await logSystem("process-reminder-queue", "info", "Lote de lembretes processado", result);
  return result;
}

// ---------- Resumo diário ----------
async function buildSummary(user: { id: string; full_name: string | null }): Promise<string | null> {
  const yISO = localYesterdayISO();
  const { firstISO, lastISO } = monthBoundsLocal();
  const { rows: yRows } = await query<{ amount: string; category: string; type: string }>(
    `SELECT amount, category, type FROM public.transactions
     WHERE user_id=$1 AND status='realized' AND transaction_date=$2`, [user.id, yISO]);
  const { rows: mRows } = await query<{ amount: string; type: string }>(
    `SELECT amount, type FROM public.transactions
     WHERE user_id=$1 AND status='realized' AND transaction_date>=$2 AND transaction_date<=$3`,
    [user.id, firstISO, lastISO]);

  let yExpense = 0, yIncome = 0;
  const byCat = new Map<string, number>();
  for (const r of yRows) {
    const a = Number(r.amount);
    if (r.type === "expense") { yExpense += a; byCat.set(r.category, (byCat.get(r.category) ?? 0) + a); }
    else if (r.type === "income") yIncome += a;
  }
  let mIncome = 0, mExpense = 0;
  for (const r of mRows) {
    const a = Number(r.amount);
    if (r.type === "income") mIncome += a; else if (r.type === "expense") mExpense += a;
  }
  const hasY = yRows.length > 0, hasM = mRows.length > 0;
  if (!hasY && !hasM) return null;

  // Abre como "Resumo do dia" (não "Bom dia") para não repetir a saudação do
  // bom-dia matinal, que já roda mais cedo. Sem nome, não força um fallback esquisito.
  const firstName = user.full_name?.trim().split(/\s+/)[0];
  const lines: string[] = [`📊 Resumo do dia${firstName ? `, ${firstName}` : ""} 🧉`, ""];
  if (hasY) {
    if (yExpense > 0) {
      lines.push(`Ontem você gastou ${fmtBRL(yExpense)}`);
      for (const [c, v] of [...byCat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)) lines.push(`• ${c}: ${fmtBRL(v)}`);
    } else lines.push("Ontem você não registrou nenhum gasto.");
    if (yIncome > 0) lines.push(`Recebeu ${fmtBRL(yIncome)}.`);
    lines.push("");
  }
  if (hasM) {
    const saldo = mIncome - mExpense;
    lines.push(`Saldo do mês: ${fmtBRL(saldo)} (${saldo >= 0 ? "positivo" : "negativo"}).`);
  }
  return lines.join("\n").trim();
}

export async function runDailySummary(_onlyPhone?: string): Promise<Record<string, number>> {
  // Resumo diário DESCONTINUADO (2026-07-26): proativo/fora da janela na Cloud API
  // (viraria template pago pra todos, todo dia). Desligado a pedido do dono. No-op.
  return { processed: 0, sent: 0, skipped: 0, failed: 0 };
}

async function runDailySummaryDisabled(onlyPhone?: string): Promise<Record<string, number>> {
  const todayISO = localTodayISO();
  const params: unknown[] = [];
  let where = "subscription_status='active' AND phone_number IS NOT NULL";
  if (onlyPhone) { params.push(onlyPhone); where += ` AND phone_number = $${params.length}`; }
  const { rows: users } = await query<{ id: string; full_name: string | null; phone_number: string; wa_jid: string | null }>(
    `SELECT id, full_name, phone_number, wa_jid FROM public.profiles WHERE ${where}`, params);

  let processed = 0, sent = 0, skipped = 0, failed = 0;
  for (const u of users) {
    processed++;
    if (!onlyPhone) {
      const already = await one<{ id: string }>(
        `SELECT id FROM public.system_logs
         WHERE source='daily-summary' AND message='sent' AND user_id=$1 AND metadata @> $2::jsonb LIMIT 1`,
        [u.id, JSON.stringify({ date: todayISO })]);
      if (already) { skipped++; continue; }
    }
    let summary: string | null;
    try { summary = await buildSummary(u); }
    catch (e) { failed++; await logSystem("daily-summary", "error", "Falha ao montar resumo", { error: (e as Error).message }, u.id); continue; }
    if (!summary) { skipped++; await logSystem("daily-summary", "info", "skipped_no_data", { date: todayISO }, u.id); continue; }

    let finalText = summary;
    try { finalText = await humanizeReply(summary, "resumo diário automático"); } catch { finalText = summary; }

    const ok = await sendWhatsApp(u.phone_number, finalText, u.wa_jid);
    if (ok) { sent++; await logSystem("daily-summary", "info", "sent", { date: todayISO, length: finalText.length }, u.id); }
    else { failed++; await logSystem("daily-summary", "warn", "dispatch_failed", { date: todayISO }, u.id); }
  }
  const result = { processed, sent, skipped, failed };
  await logSystem("daily-summary", "info", "run_complete", result);
  return result;
}

// ---------- Resumo semanal (domingo) ----------
function isoDate(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
// offset 0 = semana atual (segunda→hoje); 1 = semana passada inteira (seg→dom).
function weekBounds(offsetWeeks: number): { firstISO: string; lastISO: string } {
  const [y, m, d] = localTodayISO().split("-").map(Number);
  const today = new Date(Date.UTC(y, m - 1, d));
  const dow = (today.getUTCDay() + 6) % 7; // 0 = segunda
  const mon = new Date(today); mon.setUTCDate(today.getUTCDate() - dow - offsetWeeks * 7);
  let end = today;
  if (offsetWeeks > 0) { end = new Date(mon); end.setUTCDate(mon.getUTCDate() + 6); }
  return { firstISO: isoDate(mon), lastISO: isoDate(end) };
}
async function weekExpense(userId: string, firstISO: string, lastISO: string): Promise<{ total: number; byCat: Map<string, number> }> {
  const { rows } = await query<{ amount: string; category: string }>(
    `SELECT amount, category FROM public.transactions
     WHERE user_id=$1 AND type='expense' AND status='realized' AND transaction_date>=$2 AND transaction_date<=$3`,
    [userId, firstISO, lastISO]);
  const byCat = new Map<string, number>();
  let total = 0;
  for (const r of rows) { const a = Number(r.amount); total += a; byCat.set(r.category, (byCat.get(r.category) ?? 0) + a); }
  return { total, byCat };
}
async function buildWeeklySummary(user: { id: string; full_name: string | null }): Promise<string | null> {
  const cur = weekBounds(0), prev = weekBounds(1);
  const now = await weekExpense(user.id, cur.firstISO, cur.lastISO);
  if (now.total === 0) return null; // sem gastos na semana → não incomoda
  const last = await weekExpense(user.id, prev.firstISO, prev.lastISO);

  const first = user.full_name?.trim().split(/\s+/)[0];
  const lines: string[] = [`📊 Resumo da semana${first ? `, ${first}` : ""} 🧉`, "", `Você gastou ${fmtBRL(now.total)} esta semana.`];
  if (last.total > 0) {
    const diff = now.total - last.total;
    const pct = Math.round(Math.abs(diff) / last.total * 100);
    if (diff > 0) lines.push(`É ${fmtBRL(diff)} (${pct}%) a mais que a semana passada.`);
    else if (diff < 0) lines.push(`É ${fmtBRL(-diff)} (${pct}%) a menos que a semana passada. 👏`);
  }
  const top = [...now.byCat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  lines.push("", "Onde foi:");
  for (const [c, v] of top) lines.push(`• ${c}: ${fmtBRL(v)}`);
  if (top[0]) lines.push("", `A categoria que mais pesou foi *${top[0][0]}* (${fmtBRL(top[0][1])}). Fica de olho nela. 💪`);
  return lines.join("\n").trim();
}
export async function runWeeklySummary(_onlyPhone?: string): Promise<Record<string, number>> {
  // Resumo semanal DESCONTINUADO (2026-07-26): mesmo motivo do diário. No-op.
  return { processed: 0, sent: 0, skipped: 0, failed: 0 };
}

async function runWeeklySummaryDisabled(onlyPhone?: string): Promise<Record<string, number>> {
  const weekKey = weekBounds(0).firstISO;
  const params: unknown[] = [];
  let where = "subscription_status='active' AND phone_number IS NOT NULL";
  if (onlyPhone) { params.push(onlyPhone); where += ` AND phone_number = $${params.length}`; }
  const { rows: users } = await query<{ id: string; full_name: string | null; phone_number: string; wa_jid: string | null }>(
    `SELECT id, full_name, phone_number, wa_jid FROM public.profiles WHERE ${where}`, params);

  let processed = 0, sent = 0, skipped = 0, failed = 0;
  for (const u of users) {
    processed++;
    if (!onlyPhone) {
      const already = await one<{ id: string }>(
        `SELECT id FROM public.system_logs WHERE source='weekly-summary' AND message='sent' AND user_id=$1 AND metadata @> $2::jsonb LIMIT 1`,
        [u.id, JSON.stringify({ week: weekKey })]);
      if (already) { skipped++; continue; }
    }
    let summary: string | null;
    try { summary = await buildWeeklySummary(u); }
    catch (e) { failed++; await logSystem("weekly-summary", "error", "Falha ao montar resumo", { error: (e as Error).message }, u.id); continue; }
    if (!summary) { skipped++; continue; }
    let finalText = summary;
    try { finalText = await humanizeReply(summary, "resumo semanal automático"); } catch { finalText = summary; }
    const ok = await sendWhatsApp(u.phone_number, finalText, u.wa_jid);
    if (ok) { sent++; await logSystem("weekly-summary", "info", "sent", { week: weekKey }, u.id); }
    else { failed++; await logSystem("weekly-summary", "warn", "dispatch_failed", { week: weekKey }, u.id); }
  }
  const result = { processed, sent, skipped, failed };
  await logSystem("weekly-summary", "info", "run_complete", result);
  return result;
}

// ---------- Limpeza (retenção) ----------
export async function runCleanup(): Promise<Record<string, number>> {
  await query("SELECT public.cleanup_rate_limit_log()");
  const conv = await one<{ cleanup_expired_conversation_states: number }>(
    "SELECT public.cleanup_expired_conversation_states() AS cleanup_expired_conversation_states");
  const logs = await query("DELETE FROM public.system_logs WHERE created_at < now() - interval '30 days'");
  const result = {
    conversation_states: conv?.cleanup_expired_conversation_states ?? 0,
    system_logs_deleted: logs.rowCount,
  };
  await logSystem("cleanup", "info", "Limpeza concluída", result);
  return result;
}

// ---------- Bom dia (mensagem matinal 06:00) ----------
// Dicas seguras e GERAIS de educação financeira — sem recomendar ativo
// específico, prometer retorno ou citar número inventado. Rotacionam por dia.
const MORNING_TIPS = [
  "Anote cada gasto assim que ele acontecer — 30 segundos hoje evitam a surpresa no fim do mês.",
  "Antes de uma compra por impulso, espere 24h. Se ainda fizer sentido amanhã, compre com consciência.",
  "Revise suas assinaturas: aquele serviço que você não usa há meses pode virar dinheiro no seu bolso.",
  "Separe uma parte do que entra para a reserva de emergência antes de gastar o resto.",
  "Compare o preço por quilo/litro no mercado — o pacote maior nem sempre é o mais barato.",
  "Pagou uma conta? Registre na hora aqui no CSA-Infra+ Money pra não esquecer nenhum boleto.",
  "Defina um teto de gasto para hoje e tente respeitar. Pequenas metas diárias somam no mês.",
  "Cobrar quem te deve também é organização: mande um lembrete gentil e mantenha suas contas em dia.",
  "Café, lanche, corrida de app: os 'pequenos' gastos do dia são os que mais escapam. Anote todos.",
  "Antes de parcelar, veja se cabe à vista. Juros de parcelamento costumam custar caro no total.",
  "Feira no fim da tarde costuma ter preço melhor — planejar a compra já economiza.",
  "Olhe seus gastos da semana passada: onde deu pra economizar sem sofrer? Repita hoje.",
  "Guarde os comprovantes importantes em Documentos — na hora de conferir, você agradece.",
  "Combine as contas do mês com a data que o dinheiro entra pra nunca ficar no vermelho.",
  "Um objetivo claro (viagem, reserva, um sonho) deixa mais fácil dizer 'não' ao gasto à toa.",
];

const MORNING_NUDGES = [
  "Bora manter o foco nas finanças hoje? 🧉",
  "Gasto consciente hoje, tranquilidade amanhã. 💚",
  "Cada registro te deixa mais no controle. Vamos juntos! 🚀",
  "Organização é liberdade. Bom dia e bons negócios! ☀️",
];

// Índice estável por dia (roda a lista ao longo do ano, sem repetir seguido).
function dayIndex(): number {
  const now = new Date();
  const start = new Date(now.getFullYear(), 0, 0);
  return Math.floor((now.getTime() - start.getTime()) / 86400000);
}

export async function runMorningBriefing(_onlyPhone?: string): Promise<Record<string, number>> {
  // Recurso "bom dia" DESCONTINUADO (2026-07-26): na Cloud API oficial ele seria
  // um template de MARKETING (caro) disparado pra todos, todo dia. Desligado a
  // pedido do dono. Mantido como no-op para o timer/rota não quebrarem.
  return { processed: 0, sent: 0, skipped: 0, failed: 0 };
}

async function runMorningBriefingDisabled(onlyPhone?: string): Promise<Record<string, number>> {
  const todayISO = localTodayISO();
  const usd = await fetchUsdBrl(); // dado real; null se a fonte falhar

  let dollarLine = "";
  if (usd) {
    const seta = usd.pctChange > 0.05 ? "▲" : usd.pctChange < -0.05 ? "▼" : "→";
    const pct = Math.abs(usd.pctChange).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 });
    dollarLine = `💵 Dólar hoje: ${fmtBRL(usd.bid)} (${seta} ${pct}% no dia)`;
    // Contexto derivado APENAS do sinal da variação real (sem inventar nada).
    if (usd.pctChange > 0.5) dollarLine += "\nSubiu — de olho em importados, viagens e combustível.";
    else if (usd.pctChange < -0.5) dollarLine += "\nCaiu — pode aliviar quem paga em dólar.";
  }

  const params: unknown[] = [];
  let where = "subscription_status='active' AND phone_number IS NOT NULL";
  if (onlyPhone) { params.push(onlyPhone); where += ` AND phone_number = $${params.length}`; }
  const { rows: users } = await query<{ id: string; full_name: string | null; phone_number: string; wa_jid: string | null }>(
    `SELECT id, full_name, phone_number, wa_jid FROM public.profiles WHERE ${where}`, params);

  const tip = MORNING_TIPS[dayIndex() % MORNING_TIPS.length];
  const nudge = MORNING_NUDGES[dayIndex() % MORNING_NUDGES.length];

  let processed = 0, sent = 0, skipped = 0, failed = 0;
  for (const u of users) {
    processed++;
    if (!onlyPhone) {
      const already = await one<{ id: string }>(
        `SELECT id FROM public.system_logs
         WHERE source='morning-briefing' AND message='sent' AND user_id=$1 AND metadata @> $2::jsonb LIMIT 1`,
        [u.id, JSON.stringify({ date: todayISO })]);
      if (already) { skipped++; continue; }
    }
    const primeiro = u.full_name?.trim().split(" ")[0];
    const saud = primeiro ? `Bom dia, ${primeiro}! ☀️🧉` : "Bom dia! ☀️🧉";
    const msg = [saud, dollarLine, `💡 ${tip}`, nudge].filter(Boolean).join("\n\n");

    const ok = await sendWhatsApp(u.phone_number, msg, u.wa_jid);
    if (ok) { sent++; await logSystem("morning-briefing", "info", "sent", { date: todayISO, has_usd: !!usd }, u.id); }
    else { failed++; await logSystem("morning-briefing", "warn", "dispatch_failed", { date: todayISO }, u.id); }
  }
  const result = { processed, sent, skipped, failed };
  await logSystem("morning-briefing", "info", "run_complete", { ...result, usd_ok: usd ? 1 : 0 });
  return result;
}

// ---------- Ciclo de vida da assinatura (Pix, sem recorrência) ----------
// Roda 1x/dia. Faz três coisas, por usuário com vigência definida:
//   1) avisa antes de vencer (5 e 1 dia) e no vencimento;
//   2) ao vencer, entra em CARÊNCIA de 30 dias (status past_due) — dados
//      preservados; avisa 7 e 1 dia antes de apagar;
//   3) passada a carência, APAGA os dados do usuário (mantém login e histórico
//      de pagamento) e marca inativo.
// A carência (em dias) é configurável no /admin — ver getOpsConfig (default 30).

function renewUrl(): string {
  return (config.publicUrl?.replace(/\/$/, "") || "");
}

// Apaga os dados operacionais do usuário. NÃO remove login, perfil, histórico de
// pagamento nem categorias — a pessoa pode voltar, re-assinar e começar limpa.
async function wipeUserData(userId: string): Promise<void> {
  // TM-031: o wipe NÃO pode falhar em silêncio (deixaria dados parciais/órfãos
  // sem ninguém saber). Coleta as falhas e alerta o operador via system_logs.
  const failures: string[] = [];
  try { deleteAllUserDocuments(userId); } catch (e) { failures.push(`documents(fs): ${(e as Error).message}`); }
  // Ordem indiferente: todas as FKs são CASCADE/SET NULL.
  const tables = [
    "reminder_queue", "transactions", "recurring_transactions", "tasks", "projects",
    "charges", "commitments", "documents", "conversation_state",
    "calendar_sync_logs", "google_calendar_connections",
    "card_invoices", "credit_cards",
  ];
  for (const t of tables) {
    try {
      await query(`DELETE FROM public.${t} WHERE user_id = $1`, [userId]);
    } catch (e) {
      failures.push(`${t}: ${(e as Error).message}`);
    }
  }
  if (failures.length > 0) {
    await logSystem("subscription-lifecycle", "error",
      "Wipe de dados do usuário INCOMPLETO — pode haver dados parciais/órfãos", { userId, failures });
  }
}

interface LifecycleRow {
  id: string;
  phone_number: string | null;
  wa_jid: string | null;
  full_name: string | null;
  subscription_status: string;
  next_billing_date: string | null;
  last_alert_key: string | null;
  dte: number; // dias até vencer (negativo = já venceu)
  dtd: number; // dias até apagar (fim da carência)
}

// Envia um alerta uma única vez por (vigência, estágio). `force` ignora a trava
// (usado no aviso final de exclusão, que ocorre só uma vez).
async function sendLifecycleAlert(p: LifecycleRow, stage: string, text: string, force = false): Promise<boolean> {
  if (!p.phone_number) return false;
  const key = `${p.next_billing_date}:${stage}`;
  if (!force && p.last_alert_key === key) return false;
  const ok = await sendWhatsApp(p.phone_number, text, p.wa_jid);
  if (ok && !force) {
    await query("UPDATE public.profiles SET last_alert_key = $2 WHERE id = $1", [p.id, key]).catch(() => {});
    p.last_alert_key = key;
  }
  return ok;
}

const fmtBRDate = (iso: string | null): string => {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
};

export async function runSubscriptionLifecycle(): Promise<Record<string, number>> {
  const today = localTodayISO();
  const url = renewUrl();
  const graceDays = (await getOpsConfig()).grace_days; // configurável no /admin (fallback GRACE_DAYS)

  const { rows } = await query<LifecycleRow>(
    `SELECT id, phone_number, wa_jid, full_name, subscription_status,
            to_char(next_billing_date,'YYYY-MM-DD') AS next_billing_date,
            last_alert_key,
            (next_billing_date - $1::date) AS dte,
            ((next_billing_date + ($2 || ' days')::interval)::date - $1::date) AS dtd
       FROM public.profiles
      WHERE next_billing_date IS NOT NULL
        AND subscription_status IN ('active', 'past_due')`,
    [today, String(graceDays)],
  );

  let expired = 0, wiped = 0, alerts = 0;

  for (const p of rows) {
    const nome = p.full_name?.trim().split(/\s+/)[0];
    const ola = nome ? `${nome}, ` : "";

    // 1) Venceu agora: active → past_due (começa a carência de 30 dias).
    if (p.subscription_status === "active" && p.dte < 0) {
      await query("UPDATE public.profiles SET subscription_status = 'past_due' WHERE id = $1", [p.id]);
      p.subscription_status = "past_due";
      expired++;
      const msg = [
        `⚠️ ${ola}seu plano do CSA-Infra+ Money venceu.`,
        "",
        `Você tem *${graceDays} dias* para renovar sem perder nada — todos os seus dados ficam guardadinhos. Depois desse prazo, eles são apagados.`,
        "",
        `Renove pelo Pix em segundos: ${url}/pay-pix 🧉`,
      ].join("\n");
      if (await sendLifecycleAlert(p, "due", msg)) alerts++;
      continue; // no dia do vencimento não manda outros alertas
    }

    // 2) Carência acabou: apaga os dados e marca inativo.
    if (p.subscription_status === "past_due" && p.dtd < 0) {
      await wipeUserData(p.id);
      await query(
        "UPDATE public.profiles SET subscription_status = 'inactive', next_billing_date = NULL, last_alert_key = NULL WHERE id = $1",
        [p.id],
      );
      wiped++;
      await logSystem("subscription-lifecycle", "warn", "Dados apagados após carência", {}, p.id);
      const msg = [
        `${ola}o prazo de retenção dos seus dados no CSA-Infra+ Money terminou e eles foram apagados.`,
        "",
        "Sem ressentimentos! 🧉 Quando quiser voltar, é só assinar de novo que você começa com tudo limpo:",
        `${url}/pay-pix`,
      ].join("\n");
      await sendLifecycleAlert(p, "deleted", msg, true);
      continue;
    }

    // 3) Alertas de aproximação.
    if (p.subscription_status === "active" && (p.dte === 5 || p.dte === 1)) {
      const quando = p.dte === 1 ? "amanhã" : `em ${p.dte} dias`;
      const msg = [
        `🔔 ${ola}seu plano do CSA-Infra+ Money vence ${quando} (${fmtBRDate(p.next_billing_date)}).`,
        "",
        `Como o pagamento é via Pix, a renovação não é automática. Garanta já pra não parar de registrar: ${url}/pay-pix 🧉`,
      ].join("\n");
      if (await sendLifecycleAlert(p, `pre-${p.dte}`, msg)) alerts++;
    } else if (p.subscription_status === "past_due" && (p.dtd === 7 || p.dtd === 1)) {
      const quando = p.dtd === 1 ? "amanhã" : `em ${p.dtd} dias`;
      const msg = [
        `⏳ ${ola}atenção: seus dados do CSA-Infra+ Money serão apagados ${quando}.`,
        "",
        `Renove agora pra não perder seu histórico: ${url}/pay-pix 🧉`,
      ].join("\n");
      if (await sendLifecycleAlert(p, `grace-${p.dtd}`, msg)) alerts++;
    }
  }

  const result = { scanned: rows.length, expired, wiped, alerts };
  await logSystem("subscription-lifecycle", "info", "Ciclo de vida processado", result);
  return result;
}

// ---------- Monitoramento operacional ----------
// O produto inteiro passa por uma única sessão do WhatsApp. Se ela cair, tudo
// para em silêncio. Como não dá pra avisar POR WhatsApp que o WhatsApp caiu, o
// watchdog: (a) registra a queda em log de erro (visível no admin) e (b) quando
// RECONECTA, avisa o operador quanto tempo ficou fora.
const WA_DOWN_ALERT_MIN = 10; // só considera "queda" relevante acima disso

interface WatchState { connected: boolean; since: string }

// Número que recebe os alertas de operador: setting do /admin com fallback para
// a env. Vazio = ninguém configurou → alertas ficam só no log.
async function resolveOperatorPhone(): Promise<string> {
  return (await getOperatorPhone()) || config.operatorPhone;
}

// Alerta ao operador via envio inteligente (passa o wa_jid do destinatário para
// não cair no "Aguardando mensagem"). Ver lib/waSend.
const sendToOperator = sendWhatsAppSmart;

export interface QueueStuck {
  reminder_overdue: number; // lembretes pending que já passaram da hora
  tx_failed: number;        // transações em dead-letter (esgotaram retries)
  tx_overdue: number;       // transações pending atrasadas
  tx_stuck_lock: number;    // locks presos (worker parado)
  total: number;
}

// Conta itens "travados" nas filas. Fonte única, usada pelo watchdog, pelo
// endpoint do /admin e pelo resumo diário.
export async function queueStuckSummary(): Promise<QueueStuck> {
  const row = await one<{ a: string; b: string; c: string; d: string }>(
    `SELECT
       (SELECT count(*) FROM public.reminder_queue
          WHERE status='pending' AND next_attempt_at < now() - interval '15 minutes') AS a,
       (SELECT count(*) FROM public.transaction_queue WHERE status='failed') AS b,
       (SELECT count(*) FROM public.transaction_queue
          WHERE status='pending' AND next_attempt_at < now() - interval '15 minutes') AS c,
       (SELECT count(*) FROM public.transaction_queue
          WHERE status='processing' AND locked_at < now() - interval '15 minutes') AS d`,
  );
  const reminder_overdue = Number(row?.a ?? 0);
  const tx_failed = Number(row?.b ?? 0);
  const tx_overdue = Number(row?.c ?? 0);
  const tx_stuck_lock = Number(row?.d ?? 0);
  return { reminder_overdue, tx_failed, tx_overdue, tx_stuck_lock, total: reminder_overdue + tx_failed + tx_overdue + tx_stuck_lock };
}

interface QueueWatchState { stuck: boolean; since: string }

// Avisa o operador quando uma fila TRAVA (transição saudável→travada) e quando
// NORMALIZA (travada→saudável). Dedupe via setting — não repete a cada 10 min.
async function checkQueueHealth(operatorPhone: string): Promise<void> {
  const s = await queueStuckSummary();
  const prev = (await getSetting<QueueWatchState>("queue_watchdog")) ?? { stuck: false, since: new Date().toISOString() };
  const isStuck = s.total > 0;
  if (isStuck === prev.stuck) return; // sem mudança de estado → nada a fazer

  const now = new Date().toISOString();
  if (isStuck) {
    const parts: string[] = [];
    if (s.tx_failed) parts.push(`${s.tx_failed} transação(ões) com falha`);
    if (s.tx_overdue) parts.push(`${s.tx_overdue} transação(ões) atrasada(s)`);
    if (s.tx_stuck_lock) parts.push(`${s.tx_stuck_lock} com lock preso`);
    if (s.reminder_overdue) parts.push(`${s.reminder_overdue} lembrete(s) atrasado(s)`);
    if (operatorPhone) {
      await sendToOperator(operatorPhone, `⚠️ Fila travada: ${parts.join(", ")}.\nVeja em /admin → Sistema → Filas (dá pra reprocessar por lá).`);
    }
    await logSystem("queue-watchdog", "warn", "Fila travada", { ...s });
  } else {
    if (operatorPhone) await sendToOperator(operatorPhone, "✅ Filas normalizaram — nenhum item travado.");
    await logSystem("queue-watchdog", "info", "Filas normalizaram", {});
  }
  await setSetting("queue_watchdog", { stuck: isStuck, since: now });
}

export async function runWhatsappWatchdog(): Promise<Record<string, unknown>> {
  const cloud = isCloudProvider();
  const status = getWhatsAppStatus();
  const operatorPhone = await resolveOperatorPhone();
  // Saúde das filas roda toda vez que o watchdog dispara (mesmo timer ~10 min).
  // No provedor Cloud não há conexão persistente (Baileys) a monitorar: envia
  // sempre; nos demais, só quando o bot está conectado.
  await checkQueueHealth(cloud || status.connected ? operatorPhone : "");

  // Cloud API não tem "queda de conexão" para vigiar — encerra sem alarme falso.
  if (cloud) return { provider: "cloud" };

  if (!status.enabled) return { enabled: false };

  const now = new Date();
  const prev = (await getSetting<WatchState>("whatsapp_watchdog")) ?? { connected: status.connected, since: now.toISOString() };
  const minutesSince = (Math.max(0, now.getTime() - new Date(prev.since).getTime()) / 60000);

  if (status.connected) {
    // Reconectou depois de uma queda relevante → avisa o operador (agora dá).
    if (!prev.connected && minutesSince >= WA_DOWN_ALERT_MIN && operatorPhone) {
      const dur = minutesSince >= 120 ? `${Math.round(minutesSince / 60)}h` : `${Math.round(minutesSince)} min`;
      await sendToOperator(operatorPhone,
        `✅ Bot do WhatsApp reconectou. Ficou fora ~${dur}. Durante esse tempo, mensagens e alertas não saíram.`);
      await logSystem("whatsapp-watchdog", "info", "WhatsApp reconectou", { minutes_down: Math.round(minutesSince) });
    }
    await setSetting("whatsapp_watchdog", { connected: true, since: prev.connected ? prev.since : now.toISOString() });
    return { connected: true };
  }

  // Está fora do ar.
  if (prev.connected) {
    await setSetting("whatsapp_watchdog", { connected: false, since: now.toISOString() });
    await logSystem("whatsapp-watchdog", "warn", "WhatsApp desconectado", {});
    return { connected: false, just_dropped: true };
  }
  // Continua fora — escala para erro quando passa do limite (visível no admin).
  if (minutesSince >= WA_DOWN_ALERT_MIN) {
    await logSystem("whatsapp-watchdog", "error", `WhatsApp fora do ar há ~${Math.round(minutesSince)} min`, {});
  }
  return { connected: false, minutes_down: Math.round(minutesSince) };
}

// Resumo diário de saúde do sistema no WhatsApp do operador: falhas das últimas
// 24h (erros/avisos por origem) + status da conexão. Uma mensagem por dia.
// Alertas operacionais frequentes (§L): checa condições e AVISA o operador em
// alertas críticos (não só resumo diário). Idempotência leve: só notifica critical.
export async function runOpsAlerts(): Promise<Record<string, unknown>> {
  const { checkOpsAlerts } = await import("../lib/opsAlerts");
  const { alerts, metrics } = await checkOpsAlerts();
  const critical = alerts.filter((a) => a.level === "critical");
  if (critical.length > 0) {
    const phone = await resolveOperatorPhone();
    if (phone) {
      const linhas = ["🚨 CSA-Infra+: alerta operacional CRÍTICO", "", ...critical.map((a) => `• ${a.condition}: ${a.value}`)];
      await sendWhatsAppSmart(phone, linhas.join("\n")).catch(() => {});
    }
    await logSystem("ops-alerts", "error", "Alerta operacional crítico", { critical, metrics });
  } else if (alerts.length > 0) {
    await logSystem("ops-alerts", "warn", "Alertas operacionais", { alerts, metrics });
  }
  return { alerts: alerts.length, critical: critical.length, metrics };
}

export async function runOpsDigest(): Promise<Record<string, unknown>> {
  const operatorPhone = await resolveOperatorPhone();
  if (!operatorPhone) {
    await logSystem("ops-digest", "warn", "Telefone de alertas não configurado — resumo não enviado", {});
    return { sent: false, reason: "no_operator_phone" };
  }

  const { rows } = await query<{ source: string; level: string; n: string }>(
    `SELECT source, level, count(*) AS n
       FROM public.system_logs
      WHERE created_at > now() - interval '24 hours'
        AND level IN ('error', 'warn')
        AND source <> 'security'
      GROUP BY source, level
      ORDER BY (level = 'error') DESC, n DESC
      LIMIT 15`,
  );
  const errors = rows.filter((r) => r.level === "error");
  const warns = rows.filter((r) => r.level === "warn");
  const wa = getWhatsAppStatus();

  const qs = await queueStuckSummary();
  const linhas: string[] = ["🩺 *CSA-Infra+: resumo do dia*", ""];
  linhas.push(wa.enabled ? (wa.connected ? "• WhatsApp: conectado ✅" : "• WhatsApp: *DESCONECTADO* ⚠️") : "• WhatsApp: desligado");
  linhas.push(qs.total === 0 ? "• Filas: ok ✅" : `• Filas: *${qs.total} item(ns) travado(s)* ⚠️`);

  if (errors.length === 0 && warns.length === 0) {
    linhas.push("• Nenhuma falha nas últimas 24h. Tudo certo! 🧉");
  } else {
    if (errors.length) {
      linhas.push("", "*Erros (24h):*");
      for (const e of errors) linhas.push(`• ${e.source}: ${e.n}`);
    }
    if (warns.length) {
      const totalW = warns.reduce((s, w) => s + Number(w.n), 0);
      linhas.push("", `*Avisos:* ${totalW} no total (${warns.slice(0, 5).map((w) => `${w.source} ${w.n}`).join(", ")})`);
    }
  }

  const ok = await sendToOperator(operatorPhone, linhas.join("\n"));
  await logSystem("ops-digest", ok ? "info" : "warn", ok ? "Resumo enviado" : "Falha ao enviar resumo",
    { errors: errors.length, warns: warns.length });
  return { sent: ok, errors: errors.length, warns: warns.length };
}
