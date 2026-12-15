// Integração da FILA import_jobs contra Postgres real. SEGURO: usa tenants
// sintéticos (uuids aleatórios via gen_random_uuid no banco) marcados por
// correlation_id 'wtest:*', NÃO toca no ledger, e limpa tudo ao fim.
// Rodar: set -a; source /etc/csa-infra/server.env; set +a; npm run test:integration
import { randomUUID } from "node:crypto";
import { query, pool } from "../src/db";
import { enqueueImportJob, claimImportJobs, reapStaleJobs } from "../src/ingest/importQueue";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const TAG = `wtest:${randomUUID().slice(0, 8)}`;

async function cleanup() {
  await query(`DELETE FROM public.import_jobs WHERE correlation_id LIKE $1`, [`${TAG}%`]);
}

(async () => {
  await cleanup();
  const tA = randomUUID(), tB = randomUUID();
  const mk = (tenant: string, n: number) => enqueueImportJob({
    tenantId: tenant, documentId: null, contentSha256: `${TAG}-${tenant}-${n}`,
    filename: `f${n}.pdf`, mime: "application/pdf", replyPhone: "550000", queueClass: "BENCH",
    correlationId: TAG,
  });

  // 1) Idempotência do job (§26): mesmo (tenant, sha) 2x → 1 job.
  const e1 = await mk(tA, 1); const e2 = await mk(tA, 1);
  check(e1.created && !e2.created && e1.id === e2.id, "idempotência: mesmo documento não cria 2º job");

  // Enfileira volume: 30 de A e 30 de B.
  for (let i = 2; i <= 31; i++) await mk(tA, i);
  for (let i = 1; i <= 30; i++) await mk(tB, i);
  const total = await query(`SELECT count(*)::int c FROM public.import_jobs WHERE correlation_id=$1`, [TAG]);
  check((total.rows[0] as { c: number }).c === 61, `enfileirou 61 jobs (obtido ${(total.rows[0] as { c: number }).c})`);

  // 2) Backpressure / bounded (§13/§14): claim com limite 8 → no MÁXIMO 8.
  const b1 = await claimImportJobs("BENCH", "w1", 8, 4);
  check(b1.length === 8, `backpressure: claim(limit=8) devolve 8 (obtido ${b1.length})`);

  // 3) Fairness (§15): nesse batch, cada tenant contribui ≤4.
  const perTenant = b1.reduce((m, j) => (m[j.tenant_id] = (m[j.tenant_id] ?? 0) + 1, m), {} as Record<string, number>);
  check(Object.values(perTenant).every((c) => c <= 4), `fairness: nenhum tenant >4 no batch (${JSON.stringify(Object.values(perTenant))})`);
  check(Object.keys(perTenant).length === 2, "fairness: ambos os tenants representados no batch");

  // 4) SKIP LOCKED / sem dupla-reivindicação: próximo claim traz jobs DIFERENTES.
  const b2 = await claimImportJobs("BENCH", "w2", 8, 4);
  const overlap = b2.filter((j) => b1.some((x) => x.id === j.id));
  check(overlap.length === 0, `sem dupla-reivindicação: 2º claim não repete jobs (overlap ${overlap.length})`);

  // 5) Estado: reivindicados ficam EXTRACTING; ninguém em QUEUED foi pulado errado.
  const claimedIds = [...b1, ...b2].map((j) => j.id);
  const st = await query(`SELECT status, count(*)::int c FROM public.import_jobs WHERE correlation_id=$1 GROUP BY status`, [TAG]);
  const byStatus = Object.fromEntries(st.rows.map((r) => [(r as { status: string }).status, (r as { c: number }).c]));
  check(byStatus["EXTRACTING"] === 16 && byStatus["QUEUED"] === 45, `estados: 16 EXTRACTING / 45 QUEUED (obtido ${JSON.stringify(byStatus)})`);

  // 6) Watchdog/reaper (§31): força heartbeat antigo nos 16 ativos → reap volta p/ QUEUED.
  await query(`UPDATE public.import_jobs SET heartbeat_at = now() - interval '10 minutes' WHERE id = ANY($1)`, [claimedIds]);
  const reaped = await reapStaleJobs(300);
  check(reaped >= 16, `watchdog: reaper recuperou ≥16 jobs órfãos (obtido ${reaped})`);
  const q2 = await query(`SELECT count(*)::int c FROM public.import_jobs WHERE correlation_id=$1 AND status='QUEUED'`, [TAG]);
  check((q2.rows[0] as { c: number }).c === 61, `watchdog: todos os 61 de volta em QUEUED (obtido ${(q2.rows[0] as { c: number }).c})`);

  await cleanup();
  await pool.end();
  if (failed) { console.error(`\n${failed} teste(s) de INTEGRAÇÃO FALHARAM ❌`); process.exit(1); }
  console.log("\nWAVE 2 INTEGRAÇÃO (fila Postgres): TODOS PASSARAM ✅");
})().catch(async (e) => { console.error("ERRO:", e); await cleanup().catch(() => {}); await pool.end().catch(() => {}); process.exit(1); });
