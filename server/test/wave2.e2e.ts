// E2E do WORKER de ingestão contra Postgres real + carga sanity.
// SEGURO: cria um usuário TEMPORÁRIO e limpa tudo ao fim; a carga sintética não
// toca o ledger. Rodar: set -a; source /etc/csa-infra/server.env; set +a; npx tsx test/wave2.e2e.ts
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { query, one, pool } from "../src/db";
import { documentStorage } from "../src/ingest/documentStorage";
import { enqueueImportJob } from "../src/ingest/importQueue";
import { processImportQueue } from "../src/ingest/importWorker";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const ITAU = process.env.DAEMON_E2E_DOC
  || "/var/lib/csa-infra/documents/e3e63d12-a70b-4f7a-a143-7d00c228b374/931ee0a3-6e2f-44bd-844c-0acb580dbf91.pdf";

async function dbConns(): Promise<number> {
  const r = await one<{ c: number }>(`SELECT count(*)::int c FROM pg_stat_activity WHERE datname=current_database()`);
  return r?.c ?? 0;
}

(async () => {
  if (!existsSync(ITAU)) { console.error("SKIP: documento Itaú real não encontrado"); await pool.end(); process.exit(0); }
  const bytes = readFileSync(ITAU);
  const sha = createHash("sha256").update(bytes).digest("hex");

  // ---- Usuário TEMPORÁRIO ----
  const email = `wtest+${randomUUID().slice(0, 8)}@example.invalid`;
  const u = await one<{ id: string }>(
    `INSERT INTO public.users (email, password_hash) VALUES ($1,'x') RETURNING id`, [email]);
  const tenant = u!.id;
  const cleanup = async () => {
    await query(`DELETE FROM public.transactions WHERE user_id=$1`, [tenant]).catch(() => {});
    await query(`DELETE FROM public.outbox_events WHERE tenant_id=$1`, [tenant]).catch(() => {});
    await query(`DELETE FROM public.import_jobs WHERE tenant_id=$1`, [tenant]).catch(() => {});
    await query(`DELETE FROM public.documents WHERE user_id=$1`, [tenant]).catch(() => {});
    await query(`DELETE FROM public.users WHERE id=$1`, [tenant]).catch(() => {});
  };

  try {
    // Documento persistido via storage abstraction.
    const storagePath = documentStorage.put(tenant, bytes, "application/pdf");
    const doc = await one<{ id: string }>(
      `INSERT INTO public.documents (user_id, filename, mime, size, storage_path, source, content_sha256)
       VALUES ($1,'itau.pdf','application/pdf',$2,$3,'whatsapp',$4) RETURNING id`,
      [tenant, bytes.length, storagePath, sha]);

    // ---- ACK latency (enqueue) vs COMPLETION latency (worker) — §54 ----
    const tEnq = performance.now();
    const enq = await enqueueImportJob({ tenantId: tenant, documentId: doc!.id, contentSha256: sha,
      filename: "itau.pdf", mime: "application/pdf", replyPhone: "550000", queueClass: "BENCH", correlationId: "wtest-e2e" });
    const ackMs = performance.now() - tEnq;
    check(enq.created, "e2e: job enfileirado");

    const tRun = performance.now();
    const r1 = await processImportQueue("BENCH");
    const completionMs = performance.now() - tRun;
    check(r1.completed === 1, `e2e: worker completou 1 job (obtido ${JSON.stringify(r1)})`);

    const txCount = await one<{ c: number }>(`SELECT count(*)::int c FROM public.transactions WHERE user_id=$1`, [tenant]);
    check(txCount!.c === 85, `e2e: 85 transações Itaú gravadas pelo worker (obtido ${txCount!.c})`);

    const job = await one<{ status: string; rows_written: number }>(`SELECT status, rows_written FROM public.import_jobs WHERE tenant_id=$1`, [tenant]);
    check(job!.status === "COMPLETED", `e2e: job COMPLETED (obtido ${job!.status})`);
    check(job!.rows_written === 85, `e2e: rows_written=85 (obtido ${job!.rows_written})`);

    const ob = await one<{ c: number }>(`SELECT count(*)::int c FROM public.outbox_events WHERE tenant_id=$1 AND dedup_key=$2`, [tenant, `import:${enq.id}`]);
    check(ob!.c === 1, `e2e: outbox tem 1 evento atômico (obtido ${ob!.c})`);
    console.log(`   ⏱ ACK=${ackMs.toFixed(1)}ms · COMPLETION=${completionMs.toFixed(0)}ms (worker)`);

    // ---- Idempotência (§25/§26): reenfileira o MESMO doc + reroda worker ----
    const enq2 = await enqueueImportJob({ tenantId: tenant, documentId: doc!.id, contentSha256: sha,
      filename: "itau.pdf", mime: "application/pdf", replyPhone: "550000", queueClass: "BENCH" });
    check(!enq2.created && enq2.id === enq.id, "idempotência: reenvio não cria 2º job");
    const r2 = await processImportQueue("BENCH"); // job já terminal → não reivindicado
    const txCount2 = await one<{ c: number }>(`SELECT count(*)::int c FROM public.transactions WHERE user_id=$1`, [tenant]);
    check(txCount2!.c === 85, `idempotência: reprocesso NÃO duplica (ainda 85; obtido ${txCount2!.c})`);
    check(r2.completed === 0, "idempotência: 2ª rodada não reprocessa job terminal");

    // ---- CARGA SANITY (§52/§53): 100 jobs sintéticos, concorrência controlada ----
    const loadTenant = randomUUID();
    for (let i = 0; i < 100; i++) await enqueueImportJob({ tenantId: loadTenant, documentId: null,
      contentSha256: `wload-${i}`, filename: `x${i}.pdf`, mime: "application/pdf", queueClass: "BENCH", correlationId: "wtest-load" });
    const before = await dbConns();
    const tLoad = performance.now();
    let drained = 0, cycles = 0, peakConns = before;
    while (drained < 100 && cycles < 40) {
      const r = await processImportQueue("BENCH");
      drained += (r.failed ?? 0) + (r.completed ?? 0) + (r.review ?? 0);
      peakConns = Math.max(peakConns, await dbConns());
      cycles++;
      if ((r.claimed ?? 0) === 0) break;
    }
    const loadMs = performance.now() - tLoad;
    const stuck = await one<{ c: number }>(`SELECT count(*)::int c FROM public.import_jobs WHERE tenant_id=$1 AND status NOT IN ('FAILED','COMPLETED','REVIEW_REQUIRED')`, [loadTenant]);
    check(stuck!.c === 0, `carga: 0 jobs presos após dreno (obtido ${stuck!.c})`);
    check(peakConns <= 10, `carga: conexões DB limitadas (pico ${peakConns} ≤ 10)`);
    console.log(`   ⏱ 100 jobs drenados em ${loadMs.toFixed(0)}ms · ${cycles} ciclos · pico conexões=${peakConns}`);
    await query(`DELETE FROM public.import_jobs WHERE tenant_id=$1`, [loadTenant]);
  } finally {
    await cleanup();
  }

  await pool.end();
  if (failed) { console.error(`\n${failed} teste(s) E2E FALHARAM ❌`); process.exit(1); }
  console.log("\nWAVE 2 E2E (worker + idempotência + carga): TODOS PASSARAM ✅");
})().catch(async (e) => { console.error("ERRO:", e); await pool.end().catch(() => {}); process.exit(1); });
