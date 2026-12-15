// Handlers de transação e compromisso via WhatsApp (portados para pg).
// Devolvem uma resposta pronta em pt-BR.

import { createHash } from "node:crypto";
import { query, one, isUniqueViolation } from "../db";
import { logSystem } from "../lib/syslog";
import { config } from "../config";
import { parseTransaction, parseCommitment, parseDate, parseTime } from "./parser";
import { parseInstallments, handleInstallmentPurchase } from "./installments";
import { budgetAlert } from "./budgets";
import { localTodayISO } from "../lib/time";
import { normalize } from "./normalize";
import { resolveCardId, cardLimitAlert } from "./cards";
import { maybeAskCategory } from "./categorizeFlow";
import { setPendingState, clearPendingState } from "./statementActions";

const MULTI_VERBS = ["gastei", "paguei", "comprei", "torrei", "perdi", "recebi", "ganhei"];

// Divide "gastei 50 no mercado e 30 no uber" em segmentos parseáveis, propagando
// o verbo inicial para os pedaços sem verbo. Null = não é multi-lançamento.
//
// A vírgula só separa lista quando NÃO for seguida de dígito — assim o separador
// decimal brasileiro ("45,97") fica intacto e não vira dois lançamentos.
const MULTI_SPLIT_RE = /\s+e\s+|,(?!\d)|;/i;
function splitMultiTransaction(raw: string): string[] | null {
  const t = raw.trim();
  if (/\d{1,2}\s*x\b/i.test(normalize(t))) return null; // deixa parcelamento pro caminho dele
  if (!MULTI_SPLIT_RE.test(t)) return null;
  const parts = t.split(MULTI_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;

  const firstVerb = MULTI_VERBS.find((v) => normalize(parts[0]).startsWith(v));
  const segs: string[] = [];
  for (const p of parts) {
    if (!/\d/.test(p)) return null; // um pedaço sem número → não é multi
    const hasVerb = MULTI_VERBS.some((v) => normalize(p).startsWith(v));
    segs.push(hasVerb || !firstVerb ? p : `${firstVerb} ${p}`);
  }
  return segs;
}

async function handleMultiTransaction(
  source: string, user: { id: string }, timestamp: string, originalType: string, segs: string[], idemBasis: string,
): Promise<HandlerOutput | null> {
  const done: Array<{ type: string; amount: number; category: string }> = [];
  for (const seg of segs) {
    const parsed = await parseTransaction(seg);
    if (!parsed.ok) continue;
    const tx = parsed.data;
    // Cartão vale só no segmento que o menciona; ambíguo → caixa (mantém simples).
    const cr = await resolveCardId(user.id, seg);
    const cardId = cr && !("ambiguous" in cr) ? cr.id : null;
    const idemKey = hashKey(`${user.id}:${idemBasis}:${seg}`);
    try {
      await query(
        `INSERT INTO public.transaction_queue (idempotency_key, payload, status)
         VALUES ($1, $2::jsonb, 'pending')`,
        [idemKey, JSON.stringify({
          user_id: user.id, type: tx.type, amount: tx.amount, category: tx.category,
          description: tx.description, recurrence: tx.recurrence ?? null, card_id: cardId, source: "whatsapp",
          original_type: originalType, raw_message: seg, parser_method: parsed.method, received_at: timestamp,
        })],
      );
      done.push({ type: tx.type, amount: tx.amount, category: tx.category });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err; // duplicata → ignora
    }
  }
  if (done.length < 2) return null; // não deu pra registrar 2+ → cai no parse simples
  await logSystem(source, "info", "Multi-lançamento", { count: done.length }, user.id);
  const linhas = [`Registrei ${done.length} lançamentos: ✅`];
  for (const d of done) linhas.push(`• ${d.type === "expense" ? "−" : "+"}${fmtBRL(d.amount)} em ${d.category}`);
  const streak = await computeStreak(user.id);
  if (streak >= 3) linhas.push("", `🔥 ${streak} dias seguidos registrando! Tá voando.`);
  return { reply: linhas.join("\n"), ok: true };
}

// Conta dias CONSECUTIVOS com registro terminando hoje (inclui a transação atual,
// ainda na fila). Vira o "streak" 🔥 de hábito.
async function computeStreak(userId: string): Promise<number> {
  const { rows } = await query<{ d: string }>(
    `SELECT DISTINCT to_char(transaction_date,'YYYY-MM-DD') AS d FROM public.transactions
     WHERE user_id=$1 AND status='realized' AND transaction_date > CURRENT_DATE - interval '90 days'`,
    [userId],
  );
  const days = new Set(rows.map((r) => r.d));
  days.add(localTodayISO());
  const [y, m, dd] = localTodayISO().split("-").map(Number);
  const cur = new Date(Date.UTC(y, m - 1, dd));
  const iso = (x: Date) => `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}-${String(x.getUTCDate()).padStart(2, "0")}`;
  let streak = 0;
  while (days.has(iso(cur))) { streak++; cur.setUTCDate(cur.getUTCDate() - 1); }
  return streak;
}

export interface HandlerInput {
  user: { id: string; subscription_status: string };
  phone_number: string;
  message: string;
  original_type: "text" | "audio";
  timestamp: string;
  /** ID estável do provider (wamid) — base de idempotência anti-reentrega (TM-003). */
  provider_message_id?: string;
}

export interface HandlerOutput {
  reply: string;
  ok: boolean;
  detail?: Record<string, unknown>;
}

const fmtBRL = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function hashKey(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function fmtDateBR(d: Date): string {
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function fmtTimeBR(d: Date): string {
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

const PAY_URL = config.publicUrl.replace(/\/$/, "");
const BLOCKED_REPLY = PAY_URL
  ? `Seu plano não está ativo. Renove pelo Pix pra continuar usando o CSA-Infra+ Money:\n${PAY_URL}/pay-pix 🧉`
  : "Seu plano não está ativo. Regularize no site do CSA-Infra+ Money para continuar. 🧉";
const PARSE_FAIL_TX_REPLY =
  "Não consegui registrar essa transação. Tenta algo como:\n• Gastei 50 no mercado\n• Recebi 1500 de salário";
const PARSE_FAIL_COMMIT_REPLY =
  "Não consegui agendar esse compromisso. Tenta algo como:\n• Reunião amanhã às 14h\n• Pagar boleto dia 20";

export async function handleTransactionMessage(source: string, input: HandlerInput): Promise<HandlerOutput> {
  const { user, phone_number, message, original_type, timestamp, provider_message_id } = input;
  // Base de idempotência: ID estável do provider quando disponível (não muda na
  // reentrega). Só cai no timestamp de processamento quando não houver id (TM-003).
  const idemBasis = provider_message_id || timestamp;

  if (user.subscription_status !== "active") {
    await logSystem(source, "warn", "Bloqueado: assinatura inativa",
      { subscription_status: user.subscription_status, original_type }, user.id);
    return { reply: BLOCKED_REPLY, ok: false, detail: { blocked: true } };
  }

  // Compra parcelada ("em 10x de 200") vira N transações — antes do parse normal,
  // que só extrairia um valor único.
  const inst = parseInstallments(message);
  if (inst) return handleInstallmentPurchase(source, user.id, message, timestamp, inst);

  // Vários lançamentos numa tacada só ("gastei 50 no mercado e 30 no uber").
  const segs = splitMultiTransaction(message);
  if (segs) {
    const multi = await handleMultiTransaction(source, user, timestamp, original_type, segs, idemBasis);
    if (multi) return multi;
  }

  const parsed = await parseTransaction(message);
  if (!parsed.ok) {
    await logSystem(source, "warn", "Parser não extraiu transação",
      { reason: parsed.reason, method: parsed.method }, user.id);
    return { reply: PARSE_FAIL_TX_REPLY, ok: false, detail: { reason: parsed.reason } };
  }

  const tx = parsed.data;

  // Forma de pagamento: cartão só quando a compra menciona um (nome ou "no
  // crédito"). Sem menção → null = débito/caixa (o default). Ambíguo → pergunta.
  const cardRes = await resolveCardId(user.id, message);
  if (cardRes && "ambiguous" in cardRes) {
    return { reply: 'Você tem mais de um cartão. Diz qual, ex.: "no cartão Nubank". 🧉', ok: false };
  }
  const cardId = cardRes?.id ?? null;

  const idemKey = hashKey(`${user.id}:${idemBasis}:${message}`);

  // TM-004: lançamento originado de ÁUDIO é confirmado ANTES de persistir — a
  // transcrição (STT) é probabilística e não pode virar fato financeiro silencioso.
  // Ecoa o valor interpretado e aguarda "sim"/"não" (estado pendente reaproveitado).
  if (original_type === "audio") {
    await setPendingState(user.id, phone_number, AUDIO_CONFIRM_STATE, {
      tx: { type: tx.type, amount: tx.amount, category: tx.category, description: tx.description ?? null, recurrence: tx.recurrence ?? null },
      cardId, idemKey, message, timestamp, parserMethod: parsed.method,
    });
    const verbo = tx.type === "expense" ? "um gasto" : "um recebimento";
    return {
      reply: `Pelo áudio, entendi ${verbo} de ${fmtBRL(tx.amount)} em ${tx.category}${tx.description ? ` (${tx.description})` : ""}.\nConfirma? Responda *sim* pra registrar ou *não* pra cancelar. 🧉`,
      ok: true, detail: { pending_audio_confirm: true },
    };
  }

  return finishTransaction(source, user.id, phone_number, tx, cardId, idemKey, original_type, message, timestamp, parsed.method);
}

interface FinishTx { type: "income" | "expense"; amount: number; category: string; description?: string | null; recurrence?: { day_of_month?: number } | null }

// Enfileira a transação e monta a resposta (dedup, alertas, streak, onboarding).
// Reutilizado pelo caminho direto (texto) e pela confirmação de áudio (TM-004).
async function finishTransaction(
  source: string, userId: string, phone_number: string, tx: FinishTx,
  cardId: string | null, idemKey: string, original_type: string, message: string, timestamp: string, parserMethod: string,
): Promise<HandlerOutput> {
  try {
    await query(
      `INSERT INTO public.transaction_queue (idempotency_key, payload, status)
       VALUES ($1, $2::jsonb, 'pending')`,
      [
        idemKey,
        JSON.stringify({
          user_id: userId, type: tx.type, amount: tx.amount, category: tx.category,
          description: tx.description, recurrence: tx.recurrence ?? null, card_id: cardId,
          source: "whatsapp", original_type, raw_message: message, parser_method: parserMethod, received_at: timestamp,
        }),
      ],
    );
  } catch (err) {
    if (isUniqueViolation(err)) {
      await logSystem(source, "info", "Transação duplicada ignorada", { idemKey }, userId);
      return { reply: "Já registrei essa transação antes. Tudo certo. ✅", ok: true, detail: { duplicate: true } };
    }
    await logSystem(source, "error", "Falha ao enfileirar transação", { error: (err as Error).message }, userId);
    return { reply: "Tive um problema pra registrar agora. Tenta de novo em instantes.", ok: false };
  }

  await logSystem(source, "info", "Transação enfileirada",
    { method: parserMethod, type: tx.type, amount: tx.amount, category: tx.category }, userId);

  const verbo = tx.type === "expense" ? "Gasto registrado" : "Receita registrada";
  const linhas = [`${verbo}: ${fmtBRL(tx.amount)} em ${tx.category}. ✅`];
  if (tx.recurrence?.day_of_month) linhas.push(`Recorrência: todo dia ${tx.recurrence.day_of_month}.`);

  if (tx.type === "expense") {
    const alerta = await budgetAlert(userId, tx.category, tx.amount);
    if (alerta) linhas.push("", alerta);
  }
  if (tx.type === "expense" && cardId) {
    const limAlerta = await cardLimitAlert(userId, cardId, tx.amount);
    if (limAlerta) linhas.push("", limAlerta);
  }
  const streak = await computeStreak(userId);
  if (streak >= 3) linhas.push("", `🔥 ${streak} dias seguidos registrando! Tá voando.`);

  const first = await one<{ n: number }>(
    "SELECT count(*)::int AS n FROM public.transaction_queue WHERE payload->>'user_id' = $1", [userId]);
  if ((first?.n ?? 0) <= 1) {
    linhas.push("", '🎉 Esse foi seu primeiro registro! Quando quiser, é só perguntar: "quanto gastei hoje?"');
  } else {
    const ask = await maybeAskCategory(userId, phone_number, { category: tx.category, description: tx.description ?? "", type: tx.type });
    if (ask) linhas.push("", ask);
  }
  return { reply: linhas.join("\n"), ok: true, detail: { method: parserMethod } };
}

// TM-004: estado e resposta de confirmação de lançamento por áudio.
export const AUDIO_CONFIRM_STATE = "audio_tx_confirm";
const AUDIO_YES_RE = /^\s*(sim|s|confirma(r)?|isso|ok|pode|manda|registra(r)?|claro|com certeza|positivo|👍|✅)\b/i;
const AUDIO_NO_RE = /^\s*(n[aã]o|nao|n|cancela(r)?|deixa|para|nada|esquece|negativo|❌)\b/i;

// Trata a resposta a uma confirmação de áudio pendente. Retorna null se a resposta
// não for sim/não (o roteador então abandona a pendência e segue o fluxo normal).
export async function handleAudioConfirmReply(
  source: string, userId: string, phone: string, ctx: Record<string, unknown>, rawMessage: string,
): Promise<HandlerOutput | null> {
  if (AUDIO_YES_RE.test(rawMessage)) {
    await clearPendingState(userId);
    const tx = ctx.tx as FinishTx;
    return finishTransaction(source, userId, phone, tx, (ctx.cardId as string | null) ?? null,
      String(ctx.idemKey), "audio", String(ctx.message), String(ctx.timestamp), String(ctx.parserMethod));
  }
  if (AUDIO_NO_RE.test(rawMessage)) {
    await clearPendingState(userId);
    return { reply: "Ok, não registrei nada. Se quiser, manda de novo. 🧉", ok: true };
  }
  return null;
}

async function cancelCommitment(source: string, userId: string, raw: string): Promise<HandlerOutput> {
  // Casa quando a mensagem CONTÉM o título do compromisso ("cancela a reunião de
  // amanhã" contém "reunião"). Pega o próximo pendente que bater.
  const row = await one<{ id: string; title: string }>(
    `SELECT id, title FROM public.commitments
     WHERE user_id = $1 AND status <> 'done'
       AND unaccent_lower($2) LIKE '%' || unaccent_lower(title) || '%'
     ORDER BY due_at ASC LIMIT 1`,
    [userId, raw],
  );
  if (!row) {
    return { reply: 'Não achei um compromisso parecido pra cancelar. Seja específico ou manda "meus compromissos".', ok: false };
  }
  await query("DELETE FROM public.reminder_queue WHERE commitment_id = $1 AND status = 'pending'", [row.id]).catch(() => {});
  await query("DELETE FROM public.commitments WHERE id = $1 AND user_id = $2", [row.id, userId]);
  await logSystem(source, "info", "Compromisso cancelado", {}, userId);
  return { reply: `Cancelei o compromisso: ${row.title} ✅`, ok: true };
}

// Agenda os dois lembretes padrão (resumo às 8h do dia + 30 min antes), só se
// ainda estiverem no futuro. Compartilhado entre criar e remarcar.
async function insertCommitmentReminders(userId: string, commitmentId: string, title: string, due: Date): Promise<void> {
  const dailyAt = new Date(due);
  dailyAt.setHours(8, 0, 0, 0);
  if (dailyAt.getTime() > Date.now()) {
    await query(
      `INSERT INTO public.reminder_queue (user_id, commitment_id, channel, reminder_kind, message, next_attempt_at)
       VALUES ($1,$2,'whatsapp','daily',$3,$4)`,
      [userId, commitmentId, `Lembrete: ${title} hoje às ${fmtTimeBR(due)}.`, dailyAt.toISOString()],
    );
  }
  const thirtyMinBefore = new Date(due.getTime() - 30 * 60 * 1000);
  if (thirtyMinBefore.getTime() > Date.now()) {
    await query(
      `INSERT INTO public.reminder_queue (user_id, commitment_id, channel, reminder_kind, message, next_attempt_at)
       VALUES ($1,$2,'whatsapp','30min',$3,$4)`,
      [userId, commitmentId, `Em 30 minutos: ${title}.`, thirtyMinBefore.toISOString()],
    );
  }
}

async function rescheduleCommitment(source: string, userId: string, raw: string): Promise<HandlerOutput> {
  // Acha o compromisso cujo título está contido na mensagem (igual ao cancelar).
  const row = await one<{ id: string; title: string }>(
    `SELECT id, title FROM public.commitments
     WHERE user_id = $1 AND status <> 'done'
       AND unaccent_lower($2) LIKE '%' || unaccent_lower(title) || '%'
     ORDER BY due_at ASC LIMIT 1`,
    [userId, raw],
  );
  if (!row) {
    return { reply: 'Não achei um compromisso parecido pra remarcar. Seja específico ou manda "meus compromissos".', ok: false };
  }
  const norm = normalize(raw);
  const date = parseDate(norm);
  if (!date) {
    return { reply: `Pra quando remarco "${row.title}"? Ex.: "remarca a reunião pra sexta às 15h"`, ok: false };
  }
  const time = parseTime(norm);
  const due = new Date(date);
  if (time) due.setHours(time.h, time.m, 0, 0);
  else due.setHours(9, 0, 0, 0);

  await query(
    `UPDATE public.commitments
        SET due_at=$3, status='pending', reminder_30min_sent_at=NULL, reminder_daily_sent_at=NULL, updated_at=now()
      WHERE id=$1 AND user_id=$2`,
    [row.id, userId, due.toISOString()],
  );
  await query("DELETE FROM public.reminder_queue WHERE commitment_id = $1 AND status = 'pending'", [row.id]).catch(() => {});
  await insertCommitmentReminders(userId, row.id, row.title, due);
  await logSystem(source, "info", "Compromisso remarcado", { due_at: due.toISOString() }, userId);
  return { reply: `Remarquei "${row.title}" para ${fmtDateBR(due)} às ${fmtTimeBR(due)}. 📌`, ok: true };
}

export async function handleCommitmentMessage(source: string, input: HandlerInput): Promise<HandlerOutput> {
  const { user, message, original_type } = input;

  if (user.subscription_status !== "active") {
    await logSystem(source, "warn", "Bloqueado: assinatura inativa",
      { subscription_status: user.subscription_status, original_type }, user.id);
    return { reply: BLOCKED_REPLY, ok: false, detail: { blocked: true } };
  }

  // Remarcar em vez de criar ("adia/remarca a reunião pra sexta às 15h").
  if (/^\s*(adia|adie|adiar|remarca|remarque|remarcar|reagenda|reagende|reagendar|passa|passar)\b/i.test(message)) {
    return rescheduleCommitment(source, user.id, message);
  }

  // Cancelar em vez de criar ("cancela a reunião de amanhã").
  if (/^\s*(cancela|cancele|cancelar|desmarca|desmarque|desmarcar|apaga|apague|apagar|exclui|exclua|excluir|remove|remover)\b/i.test(message)) {
    return cancelCommitment(source, user.id, message);
  }

  const parsed = await parseCommitment(message);
  if (!parsed.ok) {
    await logSystem(source, "warn", "Parser não extraiu compromisso",
      { reason: parsed.reason, method: parsed.method }, user.id);
    return { reply: PARSE_FAIL_COMMIT_REPLY, ok: false, detail: { reason: parsed.reason } };
  }

  const c = parsed.data;
  const due = new Date(c.due_at);
  if (isNaN(due.getTime())) {
    return { reply: PARSE_FAIL_COMMIT_REPLY, ok: false, detail: { reason: "invalid_due_at" } };
  }

  const existing = await one<{ id: string }>(
    "SELECT id FROM public.commitments WHERE user_id = $1 AND title = $2 AND due_at = $3",
    [user.id, c.title, due.toISOString()],
  );

  let duplicate = false;
  if (existing) {
    duplicate = true;
    await logSystem(source, "info", "Compromisso duplicado ignorado", { id: existing.id }, user.id);
  } else {
    const inserted = await one<{ id: string }>(
      `INSERT INTO public.commitments (user_id, title, description, commitment_type, due_at, source, status)
       VALUES ($1,$2,$3,$4,$5,'whatsapp','pending') RETURNING id`,
      [user.id, c.title, c.description ?? null, c.commitment_type, due.toISOString()],
    );
    if (!inserted) {
      return { reply: "Tive um problema pra agendar agora. Tenta de novo em instantes.", ok: false };
    }
    const commitmentId = inserted.id;

    await insertCommitmentReminders(user.id, commitmentId, c.title, due);
    await logSystem(source, "info", "Compromisso criado",
      { commitmentId, commitment_type: c.commitment_type, due_at: due.toISOString() }, user.id);
  }

  const reply = duplicate
    ? `Esse compromisso já estava agendado para ${fmtDateBR(due)} às ${fmtTimeBR(due)}. ✅`
    : `Compromisso agendado: "${c.title}" em ${fmtDateBR(due)} às ${fmtTimeBR(due)}. 📌`;
  return { reply, ok: true, detail: { duplicate, method: parsed.method } };
}
