// E2E de RASTREABILIDADE (Fase 2). Prova, contra a API HTTP real + daemon:
//   • documento → lançamento (o doc importado gera transações vinculadas);
//   • lançamento → documento (detalhe traz proveniência + preview seguro);
//   • trava 1: preview autorizado por user; acesso cruzado é bloqueado (404);
//   • trava 2: vínculo não se perde/duplica; nº de docs vinculados == esperado.
// SEGURO: usuários TEMPORÁRIOS; limpa ao fim. Requer daemon ativo + API no ar.
import { randomUUID, createHash } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";
import { documentStorage } from "../src/ingest/documentStorage";
import { enqueueImportJob } from "../src/ingest/importQueue";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const API = `http://127.0.0.1:${config.port}`;
const DOC = process.env.PROV_E2E_DOC
  || "/var/lib/csa-infra/documents/f2cfcc02-04c5-4994-8ed3-dd905788e73c/04ca25db-3809-4d6c-b046-3fbcc36a0185.pdf";

async function mkUser(): Promise<{ id: string; token: string }> {
  const u = await one<{ id: string }>(`INSERT INTO public.users (email, password_hash) VALUES ($1,'x') RETURNING id`, [`prov+${randomUUID().slice(0, 8)}@example.invalid`]);
  await query(`INSERT INTO public.profiles (id, full_name) VALUES ($1,'Fulano Teste') ON CONFLICT (id) DO NOTHING`, [u!.id]);
  const token = jwt.sign({ sub: u!.id, email: "prov@example.invalid" }, config.jwtSecret, { expiresIn: "1h" });
  return { id: u!.id, token };
}

(async () => {
  if (!existsSync(DOC)) { console.error("SKIP: PDF CAIXA não encontrado"); await pool.end(); process.exit(0); }
  const bytes = readFileSync(DOC);
  const sha = createHash("sha256").update(bytes).digest("hex") + ":" + randomUUID().slice(0, 8);
  const owner = await mkUser();
  const attacker = await mkUser();
  const cleanup = async () => {
    for (const uid of [owner.id, attacker.id]) {
      // ordem respeita a FK RESTRICT: transações (que referenciam documents) primeiro.
      await query(`DELETE FROM public.transaction_audit WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM public.transactions WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM public.document_audit WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM public.outbox_events WHERE tenant_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM public.import_jobs WHERE tenant_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM public.documents WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM public.profiles WHERE id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM public.users WHERE id=$1`, [uid]).catch(() => {});
    }
  };

  try {
    const storagePath = documentStorage.put(owner.id, bytes, "application/pdf");
    try { execFileSync("chown", ["-R", "csa-infra:csa-infra", `${config.documents.dir}/${owner.id}`]); } catch { /* não-root */ }
    const doc = await one<{ id: string }>(
      `INSERT INTO public.documents (user_id, filename, mime, size, storage_path, source, content_sha256)
       VALUES ($1,'extrato-caixa.pdf','application/pdf',$2,$3,'whatsapp',$4) RETURNING id`, [owner.id, bytes.length, storagePath, sha]);
    await enqueueImportJob({ tenantId: owner.id, documentId: doc!.id, contentSha256: sha, filename: "extrato-caixa.pdf", mime: "application/pdf", replyPhone: "550000", queueClass: "HEAVY", correlationId: "prov-e2e" });

    // aguarda o DAEMON concluir
    let job: { status: string; rows_written: number } | null = null;
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      job = await one(`SELECT status, rows_written FROM public.import_jobs WHERE tenant_id=$1`, [owner.id]);
      if (job && ["COMPLETED", "FAILED", "REVIEW_REQUIRED"].includes(job.status)) break;
      await sleep(1000);
    }
    check(job?.status === "COMPLETED" && (job?.rows_written ?? 0) > 0, `daemon importou o documento (status=${job?.status}, rows=${job?.rows_written})`);

    // DOCUMENTO → LANÇAMENTO: todas as transações vinculadas ao doc
    const linked = await one<{ n: number; total: number }>(
      `SELECT count(*) FILTER (WHERE document_id=$2)::int n, count(*)::int total FROM public.transactions WHERE user_id=$1`, [owner.id, doc!.id]);
    check(linked!.n === linked!.total && linked!.n === (job?.rows_written ?? -1), `documento→lançamento: ${linked!.n}/${linked!.total} vinculadas ao doc (trava 2: nada desvinculado)`);

    // LANÇAMENTO → DOCUMENTO: detalhe com proveniência
    const tx = await one<{ id: string }>(`SELECT id FROM public.transactions WHERE user_id=$1 AND category_status='needs_review' LIMIT 1`, [owner.id])
            ?? await one<{ id: string }>(`SELECT id FROM public.transactions WHERE user_id=$1 LIMIT 1`, [owner.id]);
    const detailRes = await fetch(`${API}/api/transactions/${tx!.id}`, { headers: { authorization: `Bearer ${owner.token}` } });
    check(detailRes.ok, `GET detalhe do lançamento (${detailRes.status})`);
    const detail = await detailRes.json() as { transaction: Record<string, unknown>; provenance: Record<string, unknown> };
    check(detail.provenance?.has_document === true, "lançamento→documento: detalhe indica documento vinculado");
    check(!!detail.provenance?.origin, `origem presente: ${JSON.stringify(detail.provenance?.origin)}`);
    check(detail.transaction?.normalized_description != null, "descrição normalizada exposta");
    check(detail.transaction?.source_datetime_raw != null || detail.transaction?.occurred_at != null, "data/hora da transação exposta");
    check(detail.transaction?.imported_at != null, "data/hora de recebimento (imported_at) exposta");
    check(detail.transaction?.movement_class != null && detail.transaction?.category_status != null, "movement_class + status expostos");
    if (detail.transaction?.category_status === "needs_review") check(!!detail.provenance?.review_reason, `motivo de revisão presente: ${JSON.stringify(detail.provenance?.review_reason)}`);

    // PREVIEW SEGURO (trava 1): dono acessa inline; atacante recebe 404
    const okPrev = await fetch(`${API}/api/transactions/${tx!.id}/document`, { headers: { authorization: `Bearer ${owner.token}` } });
    check(okPrev.ok && (okPrev.headers.get("content-disposition") || "").startsWith("inline"), `preview do dono: inline (${okPrev.status}, ${okPrev.headers.get("content-disposition")})`);
    const crossPrev = await fetch(`${API}/api/transactions/${tx!.id}/document`, { headers: { authorization: `Bearer ${attacker.token}` } });
    check(crossPrev.status === 404, `acesso cruzado ao preview bloqueado (atacante recebeu ${crossPrev.status})`);
    const crossDetail = await fetch(`${API}/api/transactions/${tx!.id}`, { headers: { authorization: `Bearer ${attacker.token}` } });
    check(crossDetail.status === 404, `acesso cruzado ao detalhe bloqueado (atacante recebeu ${crossDetail.status})`);

    // ===== INTEGRIDADE (correção Fase 2): excluir doc vinculado NÃO apaga a proveniência =====
    const docId = (await one<{ document_id: string }>(`SELECT document_id FROM public.transactions WHERE id=$1`, [tx!.id]))!.document_id;
    // DELETE por clique comum → ARQUIVA (soft delete), não apaga.
    const delRes = await fetch(`${API}/api/documents/${docId}`, { method: "DELETE", headers: { authorization: `Bearer ${owner.token}`, "content-type": "application/json" }, body: JSON.stringify({ reason: "teste" }) });
    const delBody = await delRes.json() as { archived?: boolean; linked_transactions?: number };
    check(delRes.ok && delBody.archived === true, `DELETE de doc vinculado → ARQUIVADO, não apagado (${JSON.stringify(delBody)})`);
    // documento ainda existe no banco (soft delete) e o vínculo permanece
    const stillThere = await one<{ n: number; del: string | null }>(`SELECT count(*)::int n, max(deleted_at)::text del FROM public.documents WHERE id=$1`, [docId]);
    check(stillThere!.n === 1 && stillThere!.del != null, "documento permanece no banco, marcado como arquivado (não excluído fisicamente)");
    const linkKept = await one<{ n: number }>(`SELECT count(*)::int n FROM public.transactions WHERE document_id=$1`, [docId]);
    check((linkKept!.n ?? 0) === (job?.rows_written ?? -1), `vínculo PRESERVADO após arquivar: ${linkKept!.n} transações ainda apontam pro doc`);
    // some da LISTA comum de documentos, mas o preview pela transação continua funcionando
    const listRes = await (await fetch(`${API}/api/documents`, { headers: { authorization: `Bearer ${owner.token}` } })).json() as { documents: { id: string }[] };
    check(!listRes.documents.some((d) => d.id === docId), "doc arquivado some da lista comum de Documentos");
    const previewAfter = await fetch(`${API}/api/transactions/${tx!.id}/document`, { headers: { authorization: `Bearer ${owner.token}` } });
    check(previewAfter.ok, "preview do comprovante pela transação AINDA funciona após arquivar (evidência preservada)");
    // FK RESTRICT: tentativa de DELETE físico direto no banco é barrada
    let fkBlocked = false;
    try { await query(`DELETE FROM public.documents WHERE id=$1`, [docId]); } catch { fkBlocked = true; }
    check(fkBlocked, "FK RESTRICT barra exclusão física de doc vinculado no próprio banco");
    // purge por clique é impossível: exige arquivado + 0 vínculos + confirmação forte
    const purgeRes = await fetch(`${API}/api/documents/${docId}/purge`, { method: "POST", headers: { authorization: `Bearer ${owner.token}`, "content-type": "application/json" }, body: JSON.stringify({ confirm: "extrato-caixa.pdf" }) });
    check(purgeRes.status === 409, `purge de doc com vínculos é recusado (${purgeRes.status}, evidência protegida)`);
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do PROVENANCE E2E FALHARAM`); process.exit(1); }
  console.log("\nPROVENANCE E2E (doc↔lançamento, preview seguro, acesso cruzado bloqueado): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
