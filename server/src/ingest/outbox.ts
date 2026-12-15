// Transactional Outbox (§34/§35). O evento de notificação é gravado na MESMA
// transação do efeito financeiro (commit no ledger). Um publisher (worker) despacha
// depois, com dedup por dedup_key — commit e evento são atômicos; a publicação é
// idempotente (reenviar não duplica notificação financeira).

import type { PoolClient } from "pg";
import { query, one } from "../db";
import { logSystem } from "../lib/syslog";
import { sendWhatsAppSmart } from "../lib/waSend";

export interface OutboxEvent {
  aggregateId: string;
  tenantId: string;
  eventType: "notification";
  dedupKey: string;
  payload: { phone: string; text: string };
}

/** Insere o evento DENTRO da transação do chamador (mesmo client). Idempotente
 *  por dedup_key (ON CONFLICT DO NOTHING). */
export async function insertOutboxTx(client: PoolClient, ev: OutboxEvent): Promise<void> {
  await client.query(
    `INSERT INTO public.outbox_events
       (aggregate_type, aggregate_id, tenant_id, event_type, payload, dedup_key, status, next_attempt_at)
     VALUES ('import_job', $1, $2, $3, $4::jsonb, $5, 'pending', now())
     ON CONFLICT (dedup_key) DO NOTHING`,
    [ev.aggregateId, ev.tenantId, ev.eventType, JSON.stringify(ev.payload), ev.dedupKey],
  );
}

const OUT_BACKOFF = [5, 15, 60, 300, 900];

/** Publisher: despacha eventos pendentes (claim SKIP LOCKED), marca published.
 *  Reexecutável sem duplicar (o próprio dispatch é a única ação; published_at trava).
 *  Retorna contadores. Acionado pelo mesmo timer do worker de importação. */
export async function publishOutbox(limit = 50): Promise<Record<string, number>> {
  const { rows } = await query<{ id: string; payload: { phone: string; text: string }; attempts: number; max_attempts: number }>(
    `WITH cand AS (
        SELECT id FROM public.outbox_events
        WHERE status='pending' AND next_attempt_at <= now()
        ORDER BY next_attempt_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT $1
     )
     UPDATE public.outbox_events SET status='publishing'
      WHERE id IN (SELECT id FROM cand)
      RETURNING id, payload, attempts, max_attempts`,
    [limit],
  );
  let published = 0, retried = 0, dead = 0;
  for (const ev of rows) {
    try {
      // TM-011: sendWhatsAppSmart devolve false em falha (não lança) — trata o
      // retorno como erro para cair no ramo de retry/dead, senão a notificação
      // seria marcada 'published' sem ter sido entregue.
      const sent = await sendWhatsAppSmart(ev.payload.phone, ev.payload.text);
      if (!sent) throw new Error("send_failed");
      await query(`UPDATE public.outbox_events SET status='published', published_at=now() WHERE id=$1`, [ev.id]);
      published++;
    } catch (err) {
      const attempts = ev.attempts + 1;
      if (attempts >= ev.max_attempts) {
        await query(`UPDATE public.outbox_events SET status='dead', attempts=$2, last_error=$3 WHERE id=$1`,
          [ev.id, attempts, String((err as Error).message).slice(0, 500)]);
        dead++;
      } else {
        const delay = OUT_BACKOFF[Math.min(attempts, OUT_BACKOFF.length - 1)];
        await query(
          `UPDATE public.outbox_events
              SET status='pending', attempts=$2, next_attempt_at=now() + ($3 || ' seconds')::interval, last_error=$4
            WHERE id=$1`,
          [ev.id, attempts, String(delay), String((err as Error).message).slice(0, 500)]);
        retried++;
      }
    }
  }
  if (published || dead) await logSystem("outbox", "info", "Outbox publicado", { published, retried, dead });
  return { published, retried, dead };
}

/** Recupera eventos travados em 'publishing' (worker morreu no meio) → 'pending'. */
export async function reapStaleOutbox(staleSec = 120): Promise<number> {
  const { rowCount } = await query(
    `UPDATE public.outbox_events SET status='pending'
      WHERE status='publishing' AND created_at < now() - ($1 || ' seconds')::interval`,
    [String(staleSec)]);
  return rowCount ?? 0;
}
