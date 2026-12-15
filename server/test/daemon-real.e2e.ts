// E2E DAEMON-REAL (Incidente #2): prova que o job atravessa o DAEMON csa-infra-worker
// DE VERDADE (via NOTIFY + fila Postgres), NÃO uma chamada in-process a
// processImportQueue/registerStatementItems. Assim comprova que o daemon EM
// EXECUÇÃO roda o build novo (não-stale): as colunas de hardening
// (source_sequence, source_direction_raw e — quando há saldo por linha —
// direction_evidence='balance_delta_authoritative') aparecem ANTES do ledger.
//
// SEGURO: usuário TEMPORÁRIO isolado; limpa tudo ao fim; não toca o ledger real
// (nem os 446 registros-evidência). Enfileira classe FAST (o daemon de produção
// drena FAST/HEAVY; NÃO usa BENCH, que o daemon ignora de propósito).
//
// Rodar (com o daemon ATIVO):
//   set -a; source /etc/csa-infra/server.env; set +a; npx tsx test/daemon-real.e2e.ts
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";
import { documentStorage } from "../src/ingest/documentStorage";
import { enqueueImportJob } from "../src/ingest/importQueue";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
// Extrato Itaú real (85 tx, layout DAY-certificado, text-first determinístico → FAST).
// Override por env DAEMON_E2E_DOC se necessário.
const ITAU = process.env.DAEMON_E2E_DOC
  || "/var/lib/csa-infra/documents/e3e63d12-a70b-4f7a-a143-7d00c228b374/931ee0a3-6e2f-44bd-844c-0acb580dbf91.pdf";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!existsSync(ITAU)) { console.error("SKIP: documento real não encontrado"); await pool.end(); process.exit(0); }
  const bytes = readFileSync(ITAU);
  const sha = createHash("sha256").update(bytes).digest("hex");

  const email = `daemon-e2e+${randomUUID().slice(0, 8)}@example.invalid`;
  const u = await one<{ id: string }>(`INSERT INTO public.users (email, password_hash) VALUES ($1,'x') RETURNING id`, [email]);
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
    // O DAEMON roda como o usuário de serviço 'csa-infra'; se o E2E rodou como root, o
    // arquivo fica root:root e o daemon não lê (DOCUMENT_MISSING). Ajusta o dono.
    try { execFileSync("chown", ["-R", "csa-infra:csa-infra", `${config.documents.dir}/${tenant}`]); } catch { /* não-root: segue */ }
    const doc = await one<{ id: string }>(
      `INSERT INTO public.documents (user_id, filename, mime, size, storage_path, source, content_sha256)
       VALUES ($1,'itau.pdf','application/pdf',$2,$3,'whatsapp',$4) RETURNING id`,
      [tenant, bytes.length, storagePath, sha]);

    // Enfileira FAST e ENTREGA AO DAEMON (NOTIFY dispara no enqueue). NÃO chamamos
    // o worker aqui — quem drena é o processo csa-infra-worker em execução.
    const enq = await enqueueImportJob({ tenantId: tenant, documentId: doc!.id, contentSha256: sha,
      filename: "itau.pdf", mime: "application/pdf", replyPhone: "550000", queueClass: "FAST", correlationId: "daemon-e2e" });
    check(enq.created, "daemon-real: job FAST enfileirado (NOTIFY entregue ao daemon)");

    // Aguarda o DAEMON completar (poll passivo do status; sem processar em-processo).
    let job: { status: string; rows_written: number; locked_by: string | null; error_code: string | null; error_detail: string | null } | null = null;
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      job = await one(`SELECT status, rows_written, locked_by, error_code, error_detail FROM public.import_jobs WHERE tenant_id=$1`, [tenant]);
      if (job && (job.status === "COMPLETED" || job.status === "FAILED" || job.status === "REVIEW")) break;
      await sleep(500);
    }
    if (job && job.status !== "COMPLETED") console.error(`   ⚠ job status=${job.status} error_code=${job.error_code} detail=${job.error_detail}`);
    // COMPLETED + linhas gravadas SEM o teste ter chamado o worker em-processo ⇒ quem
    // reivindicou e drenou foi o DAEMON csa-infra-worker. (locked_by é liberado ao concluir.)
    check(job?.status === "COMPLETED", `daemon-real: DAEMON completou o job (status=${job?.status}; se timeout, worker pode estar parado/stale)`);

    // Assertivas de HARDENING nas linhas GRAVADAS PELO DAEMON — provam build não-stale.
    const rows = await query<{ source_sequence: number | null; source_direction_raw: string | null; direction_evidence: string | null; balance_after: string | null }>(
      `SELECT source_sequence, source_direction_raw, direction_evidence, balance_after
         FROM public.transactions WHERE user_id=$1 ORDER BY source_sequence NULLS LAST`, [tenant]);
    const n = rows.rows.length;
    check(n > 0, `daemon-real: daemon gravou lançamentos (obtido ${n})`);

    const seqNonNull = rows.rows.filter((r) => r.source_sequence != null).length;
    const seqContiguous = rows.rows.every((r, i) => r.source_sequence === i);
    check(n > 0 && seqNonNull === n, `daemon-real: source_sequence populado em 100% (${seqNonNull}/${n}) — daemon roda write-path NOVO (não-stale)`);
    check(seqContiguous, "daemon-real: source_sequence contíguo 0..N-1 (ordem de origem preservada)");

    const rawNonNull = rows.rows.filter((r) => r.source_direction_raw != null).length;
    check(n > 0 && rawNonNull === n, `daemon-real: source_direction_raw preservado em 100% (${rawNonNull}/${n})`);

    // direction_evidence='balance_delta_authoritative' só quando há saldo por linha.
    const withBalance = rows.rows.filter((r) => r.balance_after != null).length;
    const authoritative = rows.rows.filter((r) => r.direction_evidence === "balance_delta_authoritative").length;
    if (withBalance > 0) {
      check(authoritative > 0, `daemon-real: com saldo por linha → direção derivada do saldo antes do ledger (${authoritative} balance_delta_authoritative)`);
    } else {
      console.log(`   ℹ layout SEM saldo por linha (granularidade DAY): balance_delta_authoritative não se aplica; source_sequence/raw comprovam o daemon novo`);
    }
    console.log(`   ⏱ rows=${n} · seq=${seqNonNull}/${n} · raw=${rawNonNull}/${n} · balance_after≠∅=${withBalance} · authoritative=${authoritative}`);
  } finally {
    await cleanup();
    await pool.end();
  }

  if (failed) { console.error(`\n${failed} assert(s) do DAEMON-REAL E2E FALHARAM`); process.exit(1); }
  console.log("\nDAEMON-REAL E2E (job atravessa o daemon csa-infra-worker; hardening antes do ledger): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
