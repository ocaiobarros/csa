// Fila de importação sobre PostgreSQL (SELECT … FOR UPDATE SKIP LOCKED).
// Reaproveita o padrão do transaction_queue, agora com state machine explícita,
// fairness multi-tenant e backoff limitado. Zero componente novo (sem Redis).

import type { PoolClient } from "pg";
import { query, one } from "../db";
import {
  ImportState, canTransition, backoffSeconds, RetryClass, terminalFor,
} from "./jobState";

// FAST/HEAVY = produção (processadas pelo daemon). BENCH = isolada para
// testes/benchmark: o daemon NUNCA a processa, então testes de fila contra o
// mesmo Postgres não colidem com o worker live (isolamento §10 no nível de classe).
export type QueueClass = "FAST" | "HEAVY" | "BENCH";

// Estados "em processamento" (para fairness e watchdog).
const PROCESSING: ImportState[] = ["EXTRACTING", "PARSING", "VALIDATING", "RECONCILING", "COMMITTING"];

export interface ImportJob {
  id: string;
  tenant_id: string;
  document_id: string | null;
  content_sha256: string;
  filename: string;
  mime: string;
  source: string;
  reply_phone: string | null;
  wants_delete: boolean;
  status: ImportState;
  queue_class: QueueClass;
  layout_id: string | null;
  attempt: number;
  max_attempts: number;
  correlation_id: string | null;
}

const JOB_COLS = `id, tenant_id, document_id, content_sha256, filename, mime, source,
  reply_phone, wants_delete, status, queue_class, layout_id, attempt, max_attempts, correlation_id`;

export interface EnqueueInput {
  tenantId: string;
  documentId: string | null;
  contentSha256: string;
  filename: string;
  mime: string;
  source?: string;
  replyPhone?: string | null;
  wantsDelete?: boolean;
  queueClass: QueueClass;
  correlationId?: string;
}

/** Cria o job já em QUEUED (o documento já foi persistido antes). Idempotente por
 *  (tenant, content_sha256): reenvio do MESMO documento não cria segundo job. */
export async function enqueueImportJob(input: EnqueueInput): Promise<{ id: string; created: boolean }> {
  const row = await one<{ id: string }>(
    `INSERT INTO public.import_jobs
       (tenant_id, document_id, content_sha256, filename, mime, source, reply_phone, wants_delete,
        queue_class, status, queued_at, next_attempt_at, correlation_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'QUEUED',now(),now(),$10)
     ON CONFLICT (tenant_id, content_sha256) DO NOTHING
     RETURNING id`,
    [input.tenantId, input.documentId, input.contentSha256, input.filename, input.mime,
     input.source ?? "whatsapp", input.replyPhone ?? null, input.wantsDelete ?? false, input.queueClass, input.correlationId ?? null],
  );
  if (row) {
    // Sinal de WAKE-UP (não é a fila — só acorda o daemon). Se o NOTIFY se perder,
    // o poll fallback do worker encontra o job. A fila continua no Postgres.
    await query(`SELECT pg_notify('import_jobs', $1)`, [input.queueClass]).catch(() => {});
    return { id: row.id, created: true };
  }
  // Já existia (mesmo documento) → devolve o job existente.
  const existing = await one<{ id: string }>(
    `SELECT id FROM public.import_jobs WHERE tenant_id=$1 AND content_sha256=$2`,
    [input.tenantId, input.contentSha256],
  );
  return { id: existing?.id ?? "", created: false };
}

/**
 * Reivindica até `limit` jobs QUEUED de uma classe, atômico e concorrência-seguro.
 * Fairness (§15): cada tenant contribui no MÁXIMO `perTenantPerBatch` jobs por claim
 * (row_number por tenant) — nenhum tenant monopoliza o batch; com o timer rodando em
 * ciclos, isso divide o throughput entre tenants. SKIP LOCKED garante que dois
 * workers concorrentes nunca peguem o mesmo job. QUEUED→EXTRACTING, attempt++.
 */
export async function claimImportJobs(
  queueClass: QueueClass, workerId: string, limit: number, perTenantPerBatch = 4,
): Promise<ImportJob[]> {
  const { rows } = await query<ImportJob>(
    `WITH ranked AS (
        SELECT id, row_number() OVER (PARTITION BY tenant_id ORDER BY next_attempt_at, id) AS rn
        FROM public.import_jobs
        WHERE queue_class = $1 AND status = 'QUEUED' AND next_attempt_at <= now()
     ), picked AS (
        SELECT id FROM ranked WHERE rn <= $4 ORDER BY id LIMIT $3
     ), locked AS (
        -- Re-checa status=QUEUED AQUI (nao so no snapshot ranked): sob multiplos
        -- workers, um job pode ser reivindicado por outro ENTRE o pick e o lock; sem
        -- este guard, o UPDATE re-reivindicaria job ja EXTRACTING (dupla-reivindicacao).
        SELECT id FROM public.import_jobs
        WHERE id IN (SELECT id FROM picked) AND status = 'QUEUED'
        FOR UPDATE SKIP LOCKED
     )
     UPDATE public.import_jobs
        SET status='EXTRACTING', locked_at=now(), locked_by=$2, heartbeat_at=now(),
            started_at=COALESCE(started_at, now()), attempt=attempt+1
      WHERE id IN (SELECT id FROM locked)
      RETURNING ${JOB_COLS}`,
    [queueClass, workerId, limit, perTenantPerBatch],
  );
  return rows;
}

/** Transição guardada de status com COMPARE-AND-SWAP: valida a state machine E exige
 *  que o job ainda esteja em `from` E (quando `workerId`) pertença a este worker.
 *  Retorna false se o job não estava no estado/posse esperados (lease perdido). */
export async function transition(
  jobId: string, from: ImportState, to: ImportState, patch: Record<string, unknown> = {}, workerId?: string,
): Promise<boolean> {
  if (!canTransition(from, to)) throw new Error(`transição inválida ${from}→${to}`);
  const sets = ["status=$3", "heartbeat_at=now()"];
  const vals: unknown[] = [jobId, from, to];
  let i = 4;
  for (const [k, v] of Object.entries(patch)) { sets.push(`${k}=$${i++}`); vals.push(v); }
  let where = "id=$1 AND status=$2";
  if (workerId) { const w = i++; vals.push(workerId); where += ` AND locked_by=$${w}`; }
  const r = await one<{ id: string }>(
    `UPDATE public.import_jobs SET ${sets.join(", ")} WHERE ${where} RETURNING id`, vals,
  );
  return !!r;
}

/** Monta o UPDATE de finalização terminal com COMPARE-AND-SWAP: só finaliza se o
 *  job ainda está no estado esperado (`from`) E ainda pertence a este worker
 *  (`workerId`). Evita que um worker antigo (reaped) sobrescreva o estado de um job
 *  já reivindicado por outro. Retorna [sql, vals]. */
function buildFinish(jobId: string, from: ImportState, status: ImportState, patch: Record<string, unknown>, workerId?: string): [string, unknown[]] {
  const sets = ["status=$1", "finished_at=now()", "locked_at=NULL", "locked_by=NULL"];
  const vals: unknown[] = [status];
  let i = 2;
  for (const [k, v] of Object.entries(patch)) { sets.push(`${k}=$${i++}`); vals.push(v); }
  const idIdx = i++; vals.push(jobId);
  const fromIdx = i++; vals.push(from);
  let where = `id=$${idIdx} AND status=$${fromIdx}`;
  if (workerId) { const w = i++; vals.push(workerId); where += ` AND locked_by=$${w}`; }
  return [`UPDATE public.import_jobs SET ${sets.join(", ")} WHERE ${where}`, vals];
}

/** Finaliza em estado TERMINAL (COMPLETED/REVIEW_REQUIRED/FAILED), com CAS. Retorna
 *  true se ESTE worker efetivou a finalização (false = perdeu a corrida/lease). */
export async function finishJob(
  jobId: string, from: ImportState, status: ImportState, patch: Record<string, unknown> = {}, workerId?: string,
): Promise<boolean> {
  if (!canTransition(from, status)) throw new Error(`transição inválida ${from}→${status}`);
  const [sql, vals] = buildFinish(jobId, from, status, patch, workerId);
  const r = await query(sql, vals);
  return (r.rowCount ?? 0) > 0;
}

/** Igual a finishJob, mas na MESMA transação de escrita do ledger (client passado):
 *  ledger + outbox + finalização do job são atômicos. Se o CAS falhar (0 linhas),
 *  o chamador deve dar rollback — outro worker assumiu o job. */
export async function finishJobTx(
  client: PoolClient, jobId: string, from: ImportState, status: ImportState, patch: Record<string, unknown> = {}, workerId?: string,
): Promise<boolean> {
  if (!canTransition(from, status)) throw new Error(`transição inválida ${from}→${status}`);
  const [sql, vals] = buildFinish(jobId, from, status, patch, workerId);
  const r = await client.query(sql, vals);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Após erro: TRANSIENT → volta para QUEUED com backoff (até esgotar max_attempts,
 * então FAILED); DETERMINISTIC → FAILED; REVIEW → REVIEW_REQUIRED. Nunca eterno (§33).
 */
export async function requeueOrTerminal(
  job: ImportJob, cls: RetryClass, errorCode: string, errorDetail: string, workerId?: string,
): Promise<{ outcome: ImportState; applied: boolean }> {
  // CAS: só altera job ainda EM PROCESSAMENTO e (se informado) deste worker — não
  // reabre terminal nem mexe em job já reivindicado por outro (reaped). `applied`
  // diz se ESTE worker efetivou a mudança: false = lease perdido (o chamador NÃO deve
  // contar como falha nem notificar — o novo dono cuida).
  const detail = errorDetail.slice(0, 500);
  const withOwner = (vals: unknown[]): string => {
    let where = "id=$1 AND status = ANY($5)";
    if (workerId) { vals.push(workerId); where += ` AND locked_by=$${vals.length}`; }
    return where;
  };
  if (cls === "TRANSIENT" && job.attempt < job.max_attempts) {
    const delay = backoffSeconds(job.attempt);
    const vals: unknown[] = [job.id, String(delay), errorCode, detail, PROCESSING];
    const where = withOwner(vals);
    const r = await query(
      `UPDATE public.import_jobs
          SET status='QUEUED', locked_at=NULL, locked_by=NULL,
              next_attempt_at = now() + ($2 || ' seconds')::interval,
              error_code=$3, error_detail=$4
        WHERE ${where}`, vals,
    );
    return { outcome: "QUEUED", applied: (r.rowCount ?? 0) > 0 };
  }
  const terminal = cls === "REVIEW" ? "REVIEW_REQUIRED" : "FAILED";
  const vals: unknown[] = [job.id, terminal, errorCode, detail, PROCESSING];
  const where = withOwner(vals);
  const r = await query(
    `UPDATE public.import_jobs
        SET status=$2, finished_at=now(), locked_at=NULL, locked_by=NULL,
            error_code=$3, error_detail=$4
      WHERE ${where}`, vals,
  );
  return { outcome: terminal, applied: (r.rowCount ?? 0) > 0 };
}

/** Watchdog (§31): jobs "em processamento" sem heartbeat há mais de `staleSec`
 *  (worker morreu) voltam a QUEUED para reprocesso — sem retry eterno (respeita
 *  max_attempts na próxima falha). Retorna quantos foram recuperados. */
export async function reapStaleJobs(staleSec = 300): Promise<number> {
  const { rowCount } = await query(
    `UPDATE public.import_jobs
        SET status='QUEUED', locked_at=NULL, locked_by=NULL, next_attempt_at=now()
      WHERE status = ANY($1)
        AND heartbeat_at < now() - ($2 || ' seconds')::interval`,
    [PROCESSING, String(staleSec)],
  );
  return rowCount ?? 0;
}

/** Renova o heartbeat de TODOS os jobs EM PROCESSAMENTO deste worker (owner-scoped).
 *  Cobre também os jobs já reivindicados que aguardam a vez no batch (§30). Um worker
 *  antigo (reaped) NÃO renova o job do novo dono (WHERE locked_by). Retorna quantos. */
export async function heartbeatOwned(workerId: string): Promise<number> {
  const r = await query(
    `UPDATE public.import_jobs SET heartbeat_at=now() WHERE locked_by=$1 AND status = ANY($2)`,
    [workerId, PROCESSING],
  );
  return r.rowCount ?? 0;
}

export async function getJob(jobId: string): Promise<ImportJob | null> {
  return one<ImportJob>(`SELECT ${JOB_COLS} FROM public.import_jobs WHERE id=$1`, [jobId]);
}
