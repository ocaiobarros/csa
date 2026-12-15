// Sincroniza em MÃO DUPLA com o Google Agenda do usuário.
//  • PUSH (app → Google): compromissos, vencimentos de contas e tarefas com prazo viram
//    eventos. Idempotente por hash de conteúdo (google_synced_events, origin='push').
//  • PULL (Google → app): eventos criados direto no Google viram COMPROMISSOS
//    (origin='pull') e agendam lembrete — assim o assistente lembra o usuário deles.
// O push ignora compromissos de origem 'pull' e o pull ignora eventos de origem 'push',
// então nada faz eco de um lado pro outro.
import { createHash } from "node:crypto";
import { query, one } from "../db";
import { config } from "../config";
import { getAccessToken, upsertEvent, deleteEvent, listEvents, type CalEvent, type GoogleEvent } from "./googleCalendar";
import { syncCommitmentReminders } from "./reminders";

const TZ = config.tzOffsetHours; // -4 (Campo Grande/MS)
const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const hashOf = (ev: CalEvent) => createHash("sha256").update(JSON.stringify(ev)).digest("hex").slice(0, 16);

// instante (timestamptz) → RFC3339 com o offset do produto, + duração default.
function timed(dueAt: string, minutes = 60): { start: CalEvent["start"]; end: CalEvent["end"] } {
  const start = new Date(dueAt);
  const end = new Date(start.getTime() + minutes * 60_000);
  const tz = `America/Campo_Grande`;
  return { start: { dateTime: start.toISOString(), timeZone: tz }, end: { dateTime: end.toISOString(), timeZone: tz } };
}

interface Item { kind: "commitment" | "charge" | "task"; ref_id: string; ev: CalEvent }

async function collectItems(userId: string): Promise<Item[]> {
  const items: Item[] = [];
  // Compromissos futuros/recentes (não cancelados).
  const coms = (await query<{ id: string; title: string; description: string | null; due_at: string }>(
    `SELECT id, title, description, due_at FROM public.commitments
      WHERE user_id=$1 AND status <> 'cancelled' AND due_at >= now() - interval '2 days'
        AND id NOT IN (SELECT ref_id FROM public.google_synced_events
                        WHERE user_id=$1 AND kind='commitment' AND origin='pull')
      ORDER BY due_at LIMIT 200`, [userId])).rows;
  for (const c of coms) items.push({ kind: "commitment", ref_id: c.id, ev: { summary: c.title, description: [c.description, "— via CSA-Infra+ Money"].filter(Boolean).join("\n"), ...timed(c.due_at) } });

  // Vencimentos de contas a pagar/receber (em aberto, com data) → evento de DIA INTEIRO.
  const chs = (await query<{ id: string; counterparty_name: string; amount: string; due_date: string; description: string | null }>(
    `SELECT id, counterparty_name, amount::text amount, to_char(due_date,'YYYY-MM-DD') due_date, description
       FROM public.charges WHERE user_id=$1 AND due_date IS NOT NULL AND status IN ('open','pending','overdue')
        AND due_date >= (now() - interval '30 days')::date ORDER BY due_date LIMIT 200`, [userId])).rows;
  for (const c of chs) {
    const day = c.due_date; const next = new Date(day + "T00:00:00Z"); next.setUTCDate(next.getUTCDate() + 1);
    items.push({ kind: "charge", ref_id: c.id, ev: {
      summary: `💰 ${c.counterparty_name} — ${brl(Number(c.amount))}`,
      description: [c.description, "Vencimento — via CSA-Infra+ Money"].filter(Boolean).join("\n"),
      start: { date: day }, end: { date: next.toISOString().slice(0, 10) },
    } });
  }

  // Tarefas com prazo (não concluídas).
  const tks = (await query<{ id: string; title: string; description: string | null; due_at: string }>(
    `SELECT id, title, description, due_at FROM public.tasks
      WHERE user_id=$1 AND due_at IS NOT NULL AND status <> 'done' AND due_at >= now() - interval '2 days'
      ORDER BY due_at LIMIT 200`, [userId])).rows;
  for (const t of tks) items.push({ kind: "task", ref_id: t.id, ev: { summary: `✓ ${t.title}`, description: [t.description, "Tarefa — via CSA-Infra+ Money"].filter(Boolean).join("\n"), ...timed(t.due_at, 30) } });

  return items;
}

export interface SyncResult { created: number; updated: number; deleted: number; skipped: number }

/** Empurra o estado atual do usuário para o Google Agenda. Não lança se um item falhar. */
export async function syncUserToGoogle(userId: string): Promise<SyncResult> {
  const token = await getAccessToken(userId);
  const res: SyncResult = { created: 0, updated: 0, deleted: 0, skipped: 0 };
  if (!token) return res;

  const items = await collectItems(userId);
  const existing = new Map<string, { google_event_id: string; content_hash: string }>();
  for (const r of (await query<{ kind: string; ref_id: string; google_event_id: string; content_hash: string }>(
    "SELECT kind, ref_id, google_event_id, content_hash FROM public.google_synced_events WHERE user_id=$1 AND origin='push'", [userId])).rows) {
    existing.set(`${r.kind}:${r.ref_id}`, { google_event_id: r.google_event_id, content_hash: r.content_hash });
  }

  const seen = new Set<string>();
  for (const it of items) {
    const key = `${it.kind}:${it.ref_id}`;
    seen.add(key);
    const hash = hashOf(it.ev);
    const prev = existing.get(key);
    try {
      if (prev && prev.content_hash === hash) { res.skipped++; continue; } // nada mudou
      const eventId = await upsertEvent(token, prev?.google_event_id ?? null, it.ev);
      if (!eventId) continue;
      await query(
        `INSERT INTO public.google_synced_events (user_id, kind, ref_id, google_event_id, content_hash, origin, updated_at)
         VALUES ($1,$2,$3,$4,$5,'push', now())
         ON CONFLICT (user_id, kind, ref_id) DO UPDATE SET google_event_id=EXCLUDED.google_event_id, content_hash=EXCLUDED.content_hash, updated_at=now()`,
        [userId, it.kind, it.ref_id, eventId, hash]);
      prev ? res.updated++ : res.created++;
    } catch { /* item isolado falhou; segue */ }
  }

  // Apaga os eventos de itens que saíram (não estão mais no conjunto atual).
  for (const [key, meta] of existing) {
    if (seen.has(key)) continue;
    const [kind, ref_id] = key.split(":");
    try { await deleteEvent(token, meta.google_event_id); res.deleted++; } catch { /* ignora */ }
    await query("DELETE FROM public.google_synced_events WHERE user_id=$1 AND kind=$2 AND ref_id=$3", [userId, kind, ref_id]).catch(() => {});
  }

  // Via de volta: traz eventos criados direto no Google para o app (compromissos), para
  // o assistente conhecê-los e lembrar o usuário. Falha isolada não derruba o push.
  try {
    const pulled = await pullGoogleToApp(userId, token);
    res.created += pulled.created; res.updated += pulled.updated; res.deleted += pulled.deleted; res.skipped += pulled.skipped;
  } catch { /* pull falhou; push já foi aplicado */ }

  await query("UPDATE public.google_integration SET last_sync_at=now() WHERE user_id=$1", [userId]).catch(() => {});
  return res;
}

// Janela do PULL: passado recente (pega o que acabou de vencer) até ~4 meses à frente.
const PULL_PAST_DAYS = 2;
const PULL_FUTURE_DAYS = 120;

/** offset do produto como string RFC3339 (ex.: "-04:00"). */
function tzOffsetStr(): string {
  const tz = TZ; const sign = tz < 0 ? "-" : "+"; const abs = Math.abs(tz);
  const hh = String(Math.floor(abs)).padStart(2, "0");
  const mm = String(Math.round((abs - Math.floor(abs)) * 60)).padStart(2, "0");
  return `${sign}${hh}:${mm}`;
}

/** Remove o rodapé automático que o Google injeta nos eventos vindos do Google Tarefas
 *  ("As mudanças feitas no título… acesse https://tasks.google.com/…"), em pt-BR e en.
 *  Se sobrar só o boilerplate, devolve null. */
function cleanGoogleDescription(desc: string | null | undefined): string | null {
  if (!desc) return null;
  let s = desc
    // bloco conhecido pt-BR / en, terminando no link de edição da tarefa
    .replace(/As mudanças feitas[\s\S]*?tasks\.google\.com\/\S+/gi, "")
    .replace(/Changes made to the title[\s\S]*?tasks\.google\.com\/\S+/gi, "")
    // qualquer outra sentença que ainda referencie o link de edição (outros idiomas)
    .replace(/[^.\n]*tasks\.google\.com\/\S+[^.\n]*/gi, "");
  s = s.replace(/\n{3,}/g, "\n\n").trim();
  return s || null;
}

/** Instante de vencimento (ISO) de um evento do Google. Eventos de dia inteiro caem às
 *  09:00 no fuso do produto. null = evento sem início utilizável. */
function eventDueAt(ev: GoogleEvent): string | null {
  if (ev.start?.dateTime) { const d = new Date(ev.start.dateTime); return isNaN(d.getTime()) ? null : d.toISOString(); }
  if (ev.start?.date) { const d = new Date(`${ev.start.date}T09:00:00${tzOffsetStr()}`); return isNaN(d.getTime()) ? null : d.toISOString(); }
  return null;
}

/**
 * PULL Google → app. Cria/atualiza COMPROMISSOS (source='google') a partir dos eventos
 * que o usuário criou direto no Google Agenda, dentro da janela, e agenda os lembretes.
 * Ignora os eventos que NÓS empurramos (origin='push') para não duplicar. Remove os
 * compromissos importados cujo evento sumiu do Google (dentro da janela).
 */
export async function pullGoogleToApp(userId: string, token: string): Promise<SyncResult> {
  const res: SyncResult = { created: 0, updated: 0, deleted: 0, skipped: 0 };
  const now = Date.now();
  const timeMin = new Date(now - PULL_PAST_DAYS * 86_400_000).toISOString();
  const timeMax = new Date(now + PULL_FUTURE_DAYS * 86_400_000).toISOString();
  const events = await listEvents(token, timeMin, timeMax);

  // Eventos que empurramos (não reimportar) e mapa dos que já importamos.
  const pushedIds = new Set<string>();
  const pullMap = new Map<string, { ref_id: string; content_hash: string; due_at: string | null }>();
  for (const r of (await query<{ google_event_id: string; ref_id: string; content_hash: string; origin: string; due_at: string | null }>(
    `SELECT g.google_event_id, g.ref_id, g.content_hash, g.origin, c.due_at
       FROM public.google_synced_events g
       LEFT JOIN public.commitments c ON c.id = g.ref_id AND g.kind = 'commitment'
      WHERE g.user_id = $1`, [userId])).rows) {
    if (r.origin === "push") pushedIds.add(r.google_event_id);
    else pullMap.set(r.google_event_id, { ref_id: r.ref_id, content_hash: r.content_hash, due_at: r.due_at });
  }

  const tz = (await one<{ timezone: string }>("SELECT timezone FROM public.profiles WHERE id=$1", [userId]))?.timezone ?? "America/Sao_Paulo";
  const seen = new Set<string>();

  for (const ev of events) {
    if (ev.status === "cancelled") continue;
    if (pushedIds.has(ev.id)) continue;                       // evento nosso (push): ignora
    if ((ev.description ?? "").includes("via CSA-Infra+ Money")) continue; // cinto e suspensório
    const dueAt = eventDueAt(ev);
    if (!dueAt) continue;
    const title = (ev.summary ?? "").trim() || "(sem título)";
    const description = cleanGoogleDescription(ev.description);
    const hash = createHash("sha256").update(JSON.stringify({ title, dueAt, description })).digest("hex").slice(0, 16);
    const prev = pullMap.get(ev.id);
    seen.add(ev.id);
    try {
      if (prev) {
        if (prev.content_hash === hash) { res.skipped++; continue; }
        await query(
          `UPDATE public.commitments SET title=$3, description=$4, due_at=$5, status='pending', updated_at=now()
             WHERE id=$1 AND user_id=$2`, [prev.ref_id, userId, title, description, dueAt]);
        await query("UPDATE public.google_synced_events SET content_hash=$4, updated_at=now() WHERE user_id=$1 AND kind='commitment' AND ref_id=$2 AND google_event_id=$3",
          [userId, prev.ref_id, ev.id, hash]);
        await syncCommitmentReminders(prev.ref_id, userId, title, new Date(dueAt), "pending", tz);
        res.updated++;
      } else {
        const row = await one<{ id: string }>(
          `INSERT INTO public.commitments (user_id, title, description, commitment_type, due_at, status, source)
           VALUES ($1,$2,$3,'appointment',$4,'pending','google') RETURNING id`,
          [userId, title, description, dueAt]);
        if (!row) continue;
        await query(
          `INSERT INTO public.google_synced_events (user_id, kind, ref_id, google_event_id, content_hash, origin, updated_at)
           VALUES ($1,'commitment',$2,$3,$4,'pull', now())`, [userId, row.id, ev.id, hash]);
        await syncCommitmentReminders(row.id, userId, title, new Date(dueAt), "pending", tz);
        res.created++;
      }
    } catch { /* evento isolado falhou; segue */ }
  }

  // Apaga compromissos importados cujo evento sumiu do Google (só dentro da janela, para
  // não remover por engano os que só ficaram fora do intervalo consultado).
  for (const [gid, meta] of pullMap) {
    if (seen.has(gid)) continue;
    if (!meta.due_at) continue;
    const t = new Date(meta.due_at).getTime();
    if (t < now - PULL_PAST_DAYS * 86_400_000 || t > now + PULL_FUTURE_DAYS * 86_400_000) continue; // fora da janela: não mexe
    try {
      await query("DELETE FROM public.reminder_queue WHERE commitment_id=$1 AND status='pending'", [meta.ref_id]).catch(() => {});
      await query("DELETE FROM public.commitments WHERE id=$1 AND user_id=$2 AND source='google'", [meta.ref_id, userId]);
      await query("DELETE FROM public.google_synced_events WHERE user_id=$1 AND kind='commitment' AND ref_id=$2 AND origin='pull'", [userId, meta.ref_id]);
      res.deleted++;
    } catch { /* ignora */ }
  }
  return res;
}

/**
 * Sincroniza TODOS os usuários com Google Agenda conectado (push + pull). Acionado por um
 * systemd timer para que os eventos criados direto no Google cheguem ao app a tempo de
 * gerar lembrete, mesmo sem o usuário abrir o app. Erro de um usuário não derruba os outros.
 */
export async function syncAllConnectedGoogle(): Promise<{ users: number; created: number; updated: number; deleted: number; failed: number }> {
  const out = { users: 0, created: 0, updated: 0, deleted: 0, failed: 0 };
  const ids = (await query<{ user_id: string }>("SELECT user_id FROM public.google_integration ORDER BY last_sync_at ASC NULLS FIRST LIMIT 500")).rows;
  for (const { user_id } of ids) {
    out.users++;
    try {
      const r = await syncUserToGoogle(user_id);
      out.created += r.created; out.updated += r.updated; out.deleted += r.deleted;
    } catch { out.failed++; }
  }
  return out;
}

// AUTO-SYNC: dispara um sync (fire-and-forget) após mudanças em compromissos/contas/
// tarefas — só se o usuário conectou o Google Agenda. Debounce por usuário (4s) para
// agrupar rajadas de edições numa única sincronização. Silencioso em qualquer falha.
const pendingSync = new Map<string, ReturnType<typeof setTimeout>>();
export function triggerGoogleSync(userId: string): void {
  const prev = pendingSync.get(userId);
  if (prev) clearTimeout(prev);
  pendingSync.set(userId, setTimeout(() => {
    pendingSync.delete(userId);
    void (async () => {
      const connected = await one("SELECT 1 FROM public.google_integration WHERE user_id=$1", [userId]).catch(() => null);
      if (connected) await syncUserToGoogle(userId).catch(() => {});
    })();
  }, 4000));
}
