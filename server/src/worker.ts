// WORKER DAEMON persistente (WAVE 3) — substitui os systemd timers de poll.
// Elimina a latência artificial (até 30s) esperando um timer.
//
//   job inserido → pg_notify('import_jobs') → daemon acorda → claim (SKIP LOCKED)
//                → processa → volta a aguardar.
//
// LISTEN/NOTIFY é só WAKE-UP; a fila continua sendo o Postgres (import_jobs). Se o
// NOTIFY se perder, o poll fallback (backoff adaptativo, teto 5s) encontra o job.
// Idle → CPU ~zero (sem busy-loop). Graceful shutdown: para de reivindicar, termina
// o batch corrente com segurança, sai. Escala horizontal: rode N processos (cada um
// reivindica via SKIP LOCKED, sem duplicar). Classe via WORKER_KIND=fast|heavy|all.

import { Client } from "pg";
import { config } from "./config";
import { logger } from "./logger";
import { pool } from "./db";
import { processImportQueue } from "./ingest/importWorker";
import { publishOutbox, reapStaleOutbox } from "./ingest/outbox";
import { reapStaleJobs } from "./ingest/importQueue";
import { runRecurring } from "./lib/recurring";
import { buildSha, buildStartedAt } from "./buildInfo";

const KIND = (process.env.WORKER_KIND || "all").toLowerCase();
const DO_FAST = KIND === "fast" || KIND === "all";
const DO_HEAVY = KIND === "heavy" || KIND === "all";
const IDLE_MIN = 50;        // ms — primeiro backoff quando ocioso
const IDLE_MAX = 5000;      // ms — teto do poll fallback (pega NOTIFY perdido)
const REAP_EVERY = 20;      // a cada N ciclos, roda watchdog/reaper

let stopping = false;
let wakeResolve: (() => void) | null = null;

/** Dorme `ms`, mas acorda imediatamente se houver NOTIFY (signalWake). */
function idle(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const t = setTimeout(() => { wakeResolve = null; resolve(); }, ms);
    wakeResolve = () => { clearTimeout(t); wakeResolve = null; resolve(); };
  });
}
function signalWake(): void { if (wakeResolve) wakeResolve(); }

/** Cliente dedicado só para LISTEN (mantém a conexão aberta). Reconecta em erro. */
async function startListener(): Promise<void> {
  for (;;) {
    if (stopping) return;
    const client = new Client({ connectionString: config.databaseUrl });
    try {
      await client.connect();
      client.on("notification", () => signalWake());
      client.on("error", (e) => logger.warn({ err: e.message }, "LISTEN: erro na conexão"));
      await client.query("LISTEN import_jobs");
      await client.query("LISTEN outbox_events");
      logger.info({ kind: KIND }, "worker: LISTEN ativo");
      // Mantém vivo até erro/close.
      await new Promise<void>((resolve) => { client.on("end", resolve); client.on("error", () => resolve()); });
    } catch (e) {
      logger.warn({ err: (e as Error).message }, "LISTEN: falha; reconecta em 2s");
    } finally {
      await client.end().catch(() => {});
    }
    if (stopping) return;
    await new Promise((r) => setTimeout(r, 2000)); // backoff de reconexão
  }
}

async function mainLoop(): Promise<void> {
  let backoff = IDLE_MIN;
  let tick = 0;
  logger.info({ kind: KIND, fast: DO_FAST, heavy: DO_HEAVY, pid: process.pid, build_sha: buildSha(), started_at: buildStartedAt }, "worker daemon iniciado");
  while (!stopping) {
    let worked = 0;
    try {
      if (DO_FAST) worked += (await processImportQueue("FAST")).claimed ?? 0;
      if (DO_HEAVY && !stopping) worked += (await processImportQueue("HEAVY")).claimed ?? 0;
      const ob = await publishOutbox(); worked += ob.published + ob.retried;
      if (++tick % REAP_EVERY === 0) {
        await reapStaleJobs(300); await reapStaleOutbox(120);
        // Recorrências (contas fixas): idempotente e barato quando não há vencidas.
        await runRecurring().catch((e) => logger.warn({ err: (e as Error).message }, "runRecurring falhou"));
      }
    } catch (e) {
      logger.error({ err: (e as Error).message }, "worker: erro no ciclo (continua)");
    }
    if (worked > 0) { backoff = IDLE_MIN; continue; } // ainda tem trabalho → drena já
    await idle(backoff);                              // ocioso → dorme (acorda em NOTIFY)
    backoff = Math.min(backoff * 2, IDLE_MAX);
  }
  logger.info("worker daemon: loop encerrado");
}

async function shutdown(sig: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  logger.info({ sig }, "worker: SIGTERM — encerrando graciosamente (termina o batch atual)");
  signalWake(); // acorda o sleep para sair do loop
  // dá tempo do batch corrente terminar (nunca abandona job reivindicado no meio)
  setTimeout(() => process.exit(0), 15_000).unref();
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

(async () => {
  void startListener();
  await mainLoop();
  await pool.end().catch(() => {});
  process.exit(0);
})().catch((e) => { logger.error({ err: (e as Error).message }, "worker daemon: erro fatal"); process.exit(1); });
