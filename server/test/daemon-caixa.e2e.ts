// E2E DAEMON-REAL do caminho ESTRUTURAL CAIXA (Incidente #3, fase final). Enfileira um
// extrato-imagem CAIXA real como HEAVY para um usuário TEMPORÁRIO e prova que o DAEMON
// em execução extrai via OCR estrutural (não Gemini), reconcilia e grava — com
// direction_evidence=structural_ocr_value_column. SEGURO: usuário temp, limpa ao fim,
// não toca o ledger de ninguém. Rodar com o daemon ATIVO.
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";
import { documentStorage } from "../src/ingest/documentStorage";
import { enqueueImportJob } from "../src/ingest/importQueue";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// doc_1 real (30 lançamentos). Override por DAEMON_CAIXA_DOC.
const DOC = process.env.DAEMON_CAIXA_DOC
  || "/var/lib/csa-infra/documents/f2cfcc02-04c5-4994-8ed3-dd905788e73c/b7fb2583-a579-4c8f-a13b-282765f1c679.pdf";
const EXPECTED = Number(process.env.DAEMON_CAIXA_N || 30);

(async () => {
  if (!existsSync(DOC)) { console.error("SKIP: PDF CAIXA não encontrado"); await pool.end(); process.exit(0); }
  const bytes = readFileSync(DOC);
  const sha = createHash("sha256").update(bytes).digest("hex") + ":" + randomUUID().slice(0, 8);
  const u = await one<{ id: string }>(`INSERT INTO public.users (email, password_hash) VALUES ($1,'x') RETURNING id`, [`caixa-e2e+${randomUUID().slice(0, 8)}@example.invalid`]);
  const tenant = u!.id;
  const cleanup = async () => {
    for (const t of ["transactions", "outbox_events", "import_jobs", "documents"]) {
      const col = t === "documents" || t === "transactions" ? "user_id" : "tenant_id";
      await query(`DELETE FROM public.${t} WHERE ${col}=$1`, [tenant]).catch(() => {});
    }
    await query(`DELETE FROM public.users WHERE id=$1`, [tenant]).catch(() => {});
  };
  try {
    const storagePath = documentStorage.put(tenant, bytes, "application/pdf");
    try { execFileSync("chown", ["-R", "csa-infra:csa-infra", `${config.documents.dir}/${tenant}`]); } catch { /* não-root */ }
    const doc = await one<{ id: string }>(
      `INSERT INTO public.documents (user_id, filename, mime, size, storage_path, source, content_sha256)
       VALUES ($1,'caixa.pdf','application/pdf',$2,$3,'whatsapp',$4) RETURNING id`, [tenant, bytes.length, storagePath, sha]);
    // HEAVY: o daemon roda o caminho de imagem (estrutural → fallback Vision).
    const enq = await enqueueImportJob({ tenantId: tenant, documentId: doc!.id, contentSha256: sha,
      filename: "caixa.pdf", mime: "application/pdf", replyPhone: "550000", queueClass: "HEAVY", correlationId: "caixa-e2e" });
    check(enq.created, "caixa-e2e: job HEAVY enfileirado (entregue ao daemon)");

    let job: { status: string; rows_written: number; error_code: string | null } | null = null;
    const deadline = Date.now() + 90_000; // OCR de várias páginas pode levar
    while (Date.now() < deadline) {
      job = await one(`SELECT status, rows_written, error_code FROM public.import_jobs WHERE tenant_id=$1`, [tenant]);
      if (job && ["COMPLETED", "FAILED", "REVIEW_REQUIRED"].includes(job.status)) break;
      await sleep(1000);
    }
    check(job?.status === "COMPLETED", `caixa-e2e: DAEMON completou (status=${job?.status} err=${job?.error_code ?? "-"})`);
    check(job?.rows_written === EXPECTED, `caixa-e2e: ${EXPECTED} lançamentos gravados (obtido ${job?.rows_written})`);

    const rows = await query<{ n: number; struct: number; seqmax: number; classified: number; mclass: number }>(
      `SELECT count(*)::int n,
              count(*) FILTER (WHERE direction_evidence='structural_ocr_value_column')::int struct,
              max(source_sequence)::int seqmax,
              count(category_status)::int classified,
              count(movement_class)::int mclass FROM public.transactions WHERE user_id=$1`, [tenant]);
    const r = rows.rows[0];
    check(r.n === EXPECTED, `caixa-e2e: ${EXPECTED} transações no ledger (obtido ${r.n})`);
    check(r.struct === EXPECTED, `caixa-e2e: direção 100% via ESTRUTURAL (structural_ocr_value_column) — ${r.struct}/${r.n}`);
    check(r.seqmax === EXPECTED - 1, `caixa-e2e: source_sequence contíguo 0..${EXPECTED - 1} (obtido max ${r.seqmax})`);
    check(r.classified === EXPECTED && r.mclass === EXPECTED, `caixa-e2e: 100% classificado no write-path (category_status ${r.classified}/${r.n}, movement_class ${r.mclass}/${r.n})`);
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do DAEMON-CAIXA E2E FALHARAM`); process.exit(1); }
  console.log("\nDAEMON-CAIXA E2E (extrato-imagem via OCR ESTRUTURAL, através do daemon): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
