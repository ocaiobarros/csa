// Worker de ingestão — drena a fila import_jobs, roda o pipeline CERTIFICADO e
// grava no ledger via gate, com outbox atômico. Idempotente e recuperável.
//
// FAST  = PDF textual/determinístico (sem Vision) — barato, alto throughput.
// HEAVY = imagem/scan (Vision) — caro; não bloqueia a fila FAST.
// Um PDF-imagem chega como FAST, o worker detecta "sem texto" e o reencaminha p/ HEAVY
// SEM chamar a IA (economia). Concorrência é limitada pelo BATCH (backpressure §13).

import { hostname } from "node:os";
import { performance } from "node:perf_hooks";
import { query, withTransaction } from "../db";
import { logSystem } from "../lib/syslog";
import { CATEGORY_NAMES } from "../whatsapp/parser";
import { routeExtraction } from "../ai/extractRouter";
import { registerStatementItems, beginDeleteFlow } from "../whatsapp/statementActions";
import { documentStorage } from "./documentStorage";
import { insertOutboxTx } from "./outbox";
import {
  claimImportJobs, requeueOrTerminal, transition, finishJobTx, heartbeatOwned, reapStaleJobs,
  type ImportJob, type QueueClass,
} from "./importQueue";
import { classifyError, REVIEW_CODES } from "./jobState";
import { metrics } from "../lib/metrics";

const WORKER_ID = `${hostname()}:${process.pid}`;
const HEARTBEAT_MS = 60_000; // renova o lease durante ops longas (Vision/OCR) — evita reap falso (§30/§31)
const BATCH: Record<QueueClass, number> = { FAST: 8, HEAVY: 2, BENCH: 8 }; // backpressure: HEAVY é caro
const PER_TENANT_PER_BATCH = 4; // fairness (§15): máx. jobs por tenant por ciclo

interface DocRow { storage_path: string; mime: string }

/** Processa uma classe da fila. Chamado pelos timers (FAST frequente, HEAVY espaçado). */
export async function processImportQueue(queueClass: QueueClass): Promise<Record<string, number>> {
  await reapStaleJobs(300); // recupera jobs de workers mortos
  const jobs = await claimImportJobs(queueClass, WORKER_ID, BATCH[queueClass], PER_TENANT_PER_BATCH);
  metrics.gauge("import_jobs_claimed", jobs.length, { class: queueClass });
  let completed = 0, review = 0, failed = 0, requeued = 0, rerouted = 0;

  // Heartbeat OWNER-SCOPED em lote: renova todos os jobs deste worker (inclusive os
  // já reivindicados que aguardam a vez), evitando reap falso durante ops longas
  // (Vision/OCR). unref: não segura o event loop; clearInterval no finally (P0.4).
  const hb = setInterval(() => { void heartbeatOwned(WORKER_ID).catch(() => {}); }, HEARTBEAT_MS);
  if (typeof hb.unref === "function") hb.unref();
  try {
  for (const job of jobs) {
    const t0 = performance.now();
    try {
      const doc = await loadDocument(job);
      const bytes = documentStorage.get(job.tenant_id, doc.storage_path);
      if (!bytes) throw deterministic("DOCUMENT_MISSING", "arquivo não encontrado no storage");

      const routed = await routeExtraction(bytes, doc.mime, CATEGORY_NAMES, { allowVision: queueClass === "HEAVY" });

      // PDF-imagem detectado no FAST → reencaminha p/ HEAVY sem chamar Vision.
      // CAS de lease: um worker antigo (reaped) NÃO pode reabrir um job já terminal/
      // reivindicado por outro — só reencaminha se ainda em EXTRACTING e deste worker.
      if (routed.status === "NEEDS_HEAVY") {
        const r = await query(
          `UPDATE public.import_jobs SET status='QUEUED', queue_class='HEAVY', locked_at=NULL,
             locked_by=NULL, next_attempt_at=now()
           WHERE id=$1 AND status='EXTRACTING' AND locked_by=$2`, [job.id, WORKER_ID]);
        if ((r.rowCount ?? 0) === 0) {
          await logSystem(job.source, "warn", "Worker: lease perdido no reroute (outro worker assume)", { job_id: job.id }, job.tenant_id);
          continue;
        }
        rerouted++; continue;
      }

      // §21: a Vision às vezes devolve 0 itens para um documento VÁLIDO (falha transitória
      // — comprovado no Incidente #3: docs que extraem 30/32 linhas retornaram vazio em
      // dry-runs). Se o layout foi reconhecido (caminho Vision) e veio vazio, RETRY LIMITADO
      // antes de desistir; só então REVIEW_REQUIRED/EXTRACTION_EMPTY. Nunca grava ledger.
      if (routed.path === "vision" && routed.status === "EXTRACTION_EMPTY" && !job.wants_delete) {
        metrics.counter("vision_extraction_empty", 1);
        const cls = job.attempt < job.max_attempts ? "TRANSIENT" : "REVIEW";
        const res = await requeueOrTerminal(job, cls, "EXTRACTION_EMPTY",
          `vision retornou 0 itens (tentativa ${job.attempt}/${job.max_attempts})`, WORKER_ID);
        if (!res.applied) { // lease perdido — não conta nem notifica; o novo dono cuida
          await logSystem(job.source, "warn", "vision_extraction_empty: lease perdido (outro worker assume)", { job_id: job.id }, job.tenant_id);
          continue;
        }
        if (res.outcome === "QUEUED") { requeued++; }
        else { // esgotou: requeueOrTerminal já gravou REVIEW_REQUIRED+error_code; só notifica
          if (job.reply_phone) await enqueueNotice(job, `review:${job.id}`,
            `📄 Recebi seu extrato (${job.filename}), mas não consegui ler os lançamentos desta vez. Ele ficou guardado; pode reenviar. 🧉`).catch(() => {});
          review++;
        }
        await logSystem(job.source, "warn", "vision_extraction_empty", { job_id: job.id, attempt: job.attempt, outcome: res.outcome }, job.tenant_id);
        continue;
      }

      // Fluxo de exclusão (interativo) — casa e pede confirmação; sem gate/commit.
      if (job.wants_delete) {
        const reply = routed.items.length === 0
          ? "Não consegui ler lançamentos desse arquivo pra localizar o que excluir. 🧉"
          : await beginDeleteFlow(job.tenant_id, job.reply_phone ?? "", routed.items);
        await commitTerminal(job, "REVIEW_REQUIRED", reply, { rows_detected: routed.items.length });
        review++; continue;
      }

      // Transições com CAS de posse (WORKER_ID): um worker reaped não pode avançar a
      // state machine do job já reivindicado por outro. Falhou o CAS → lease perdido.
      const advanced =
        (await transition(job.id, "EXTRACTING", "PARSING", { rows_detected: routed.items.length, layout_id: routed.layoutId }, WORKER_ID)) &&
        (await transition(job.id, "PARSING", "VALIDATING", {}, WORKER_ID)) &&
        (await transition(job.id, "VALIDATING", "RECONCILING", {}, WORKER_ID)) &&
        (await transition(job.id, "RECONCILING", "COMMITTING", {}, WORKER_ID));
      if (!advanced) throw deterministic("LEASE_LOST", "lease perdido durante as transições de estado");

      // COMMIT ATÔMICO: ledger + notificação (outbox) + FINALIZAÇÃO DO JOB na MESMA
      // transação (§34). Se o processo morrer, ou tudo entra ou nada — o job nunca
      // fica preso em COMMITTING (P0.2). CAS de lease: se outro worker assumiu, rollback.
      const finalStatus = await withTransaction(async (client) => {
        const res = await registerStatementItems(
          job.source, job.tenant_id, job.content_sha256, job.filename, job.mime, routed.items,
          { layoutId: routed.layoutId, openingBalance: routed.openingBalance, finalBalance: routed.finalBalance, granularity: routed.granularity, checkpoints: routed.checkpoints, client },
        );
        await insertOutboxTx(client, {
          aggregateId: job.id, tenantId: job.tenant_id, eventType: "notification",
          dedupKey: `import:${job.id}`, payload: { phone: job.reply_phone ?? "", text: res.reply },
        });
        const st = res.status === "COMPLETED" ? "COMPLETED" : "REVIEW_REQUIRED";
        // §28: em REVIEW grava error_code/error_detail no job.
        const patch: Record<string, unknown> = { rows_written: res.written, rows_valid: routed.items.length, layout_id: routed.layoutId };
        if (res.status !== "COMPLETED" && res.reviewCode) { patch.error_code = res.reviewCode; patch.error_detail = (res.reviewDetail ?? "").slice(0, 500); }
        const owned = await finishJobTx(client, job.id, "COMMITTING", st, patch, WORKER_ID);
        if (!owned) throw deterministic("LEASE_LOST", "job reivindicado por outro worker durante o commit");
        return st;
      });
      if (finalStatus === "COMPLETED") completed++; else review++;
      metrics.observe("import_commit_ms", performance.now() - t0, { class: queueClass });
    } catch (err) {
      const cls = classifyError(err);
      const code = (err as { code?: string }).code ?? cls;
      if (code === "LEASE_LOST") {
        // Perdemos o lease no commit (reaped + reivindicado por outro worker): o novo
        // dono reprocessa (rollback já ocorreu). Não conta como falha.
        await logSystem(job.source, "warn", "Worker: lease perdido no commit (outro worker assume)", { job_id: job.id }, job.tenant_id);
        continue;
      }
      const res = await requeueOrTerminal(job, cls, code, (err as Error).message ?? String(err), WORKER_ID);
      if (!res.applied) { // lease perdido no tratamento de erro — não conta nem notifica
        await logSystem(job.source, "warn", "Worker: lease perdido no tratamento de erro (outro worker assume)", { job_id: job.id }, job.tenant_id);
        continue;
      }
      const outcome = res.outcome;
      if (outcome === "QUEUED") requeued++;
      else if (outcome === "REVIEW_REQUIRED") review++;
      else failed++;
      // Notifica falha terminal (best-effort via outbox — sem efeito financeiro).
      if (outcome === "FAILED" && job.reply_phone) {
        await enqueueFailureNotice(job).catch(() => {});
      }
      await logSystem(job.source, cls === "TRANSIENT" ? "warn" : "error", "Worker de importação: erro",
        { job_id: job.id, layout: job.layout_id, retry_class: cls, code, outcome }, job.tenant_id);
    } finally {
      // §29: fechamento de LOTE. Quando vários extratos chegam juntos, envia UM resumo
      // ("N extratos: X lançados, Y em revisão") só depois que TODOS terminarem.
      // Idempotente por dedupKey → só um resumo por lote, com números reais.
      await maybeAnnounceBatch(job).catch(() => {});
    }
  }
  } finally {
    clearInterval(hb); // encerra o heartbeat em lote deste worker
  }

  metrics.counter("import_jobs_completed", completed, { class: queueClass });
  metrics.counter("import_jobs_review", review, { class: queueClass });
  metrics.counter("import_jobs_failed", failed, { class: queueClass });
  return { claimed: jobs.length, completed, review, failed, requeued, rerouted };
}

async function loadDocument(job: ImportJob): Promise<DocRow> {
  const { rows } = await query<DocRow>(
    `SELECT storage_path, mime FROM public.documents WHERE id=$1 AND user_id=$2`,
    [job.document_id, job.tenant_id]);
  if (!rows[0]) throw deterministic("DOCUMENT_MISSING", "documento não encontrado");
  return rows[0];
}

/** Grava terminal + outbox (para casos sem commit financeiro, ex.: delete/review). */
async function commitTerminal(job: ImportJob, status: "REVIEW_REQUIRED" | "COMPLETED", reply: string, patch: Record<string, unknown>): Promise<void> {
  // Outbox + finalização do job na MESMA transação (atômico); CAS de lease.
  await withTransaction(async (client) => {
    await insertOutboxTx(client, {
      aggregateId: job.id, tenantId: job.tenant_id, eventType: "notification",
      dedupKey: `import:${job.id}`, payload: { phone: job.reply_phone ?? "", text: reply },
    });
    const owned = await finishJobTx(client, job.id, "EXTRACTING", status, patch, WORKER_ID);
    if (!owned) throw deterministic("LEASE_LOST", "job reivindicado por outro worker");
  });
}

async function enqueueFailureNotice(job: ImportJob): Promise<void> {
  await enqueueNotice(job, `import-fail:${job.id}`,
    `📄 Tive um problema técnico ao processar seu arquivo (${job.filename}). Ele ficou guardado em "Documentos"; pode tentar reenviar mais tarde. 🧉`);
}

/** Insere APENAS a notificação (outbox), sem transicionar o job — usado quando o status
 *  do job já foi definido por outra função (ex.: requeueOrTerminal). Idempotente por dedupKey. */
async function enqueueNotice(job: ImportJob, dedupKey: string, text: string): Promise<void> {
  await withTransaction(async (client) => {
    await insertOutboxTx(client, {
      aggregateId: job.id, tenantId: job.tenant_id, eventType: "notification",
      dedupKey, payload: { phone: job.reply_phone ?? "", text },
    });
  });
}

/** §29: resumo de LOTE. Um "lote" = jobs do mesmo tenant criados numa janela curta
 *  (±5min). Só anuncia quando NENHUM está pendente (todos terminais). dedupKey estável
 *  (menor id do lote) garante 1 único resumo mesmo com N finishers concorrentes. Números
 *  SEMPRE reais (contados do banco). Não envia para lote de 1 (segue a msg individual). */
async function maybeAnnounceBatch(job: ImportJob): Promise<void> {
  if (!job.reply_phone) return;
  const { rows } = await query<{ total: number; completed: number; review: number; failed: number; pending: number; anchor: string }>(
    `WITH me AS (SELECT created_at FROM public.import_jobs WHERE id=$1),
          batch AS (
            SELECT j.id, j.status FROM public.import_jobs j, me
             WHERE j.tenant_id=$2 AND j.queue_class <> 'BENCH'
               AND j.created_at BETWEEN me.created_at - interval '5 min' AND me.created_at + interval '5 min')
     SELECT count(*)::int total,
            count(*) FILTER (WHERE status='COMPLETED')::int completed,
            count(*) FILTER (WHERE status='REVIEW_REQUIRED')::int review,
            count(*) FILTER (WHERE status='FAILED')::int failed,
            count(*) FILTER (WHERE status NOT IN ('COMPLETED','REVIEW_REQUIRED','FAILED'))::int pending,
            min(id)::text anchor
       FROM batch`, [job.id, job.tenant_id]);
  const b = rows[0];
  if (!b || b.total < 2 || b.pending > 0) return;  // lote de 1, ou ainda processando
  const parts = [`${b.completed} lançado${b.completed === 1 ? "" : "s"}`];
  if (b.review > 0) parts.push(`${b.review} em revisão`);
  if (b.failed > 0) parts.push(`${b.failed} com erro`);
  const text = b.review === 0 && b.failed === 0
    ? `✅ Processei seus ${b.total} extratos: todos os ${b.completed} lançados. 🧉`
    : `📥 Recebi ${b.total} extratos: ${parts.join(", ")}. Os que precisam de revisão ficaram guardados em "Documentos". 🧉`;
  await enqueueNotice(job, `batch-summary:${b.anchor}`, text);
}

function deterministic(code: string, message: string): Error & { code: string } {
  const e = new Error(message) as Error & { code: string };
  e.code = REVIEW_CODES.has(code) ? code : code; // mantém o código; classifyError decide
  return e;
}
