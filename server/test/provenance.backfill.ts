// BACKFILL do vínculo transação→documento (Fase 2), determinístico e reversível.
// Reconstrói o idempotency_key = sha256("receipt:userId:content_sha256:i") de cada
// documento e casa com as transações existentes. 100% preciso (não é heurística de
// timestamp). Idempotente. Uso: tsx test/provenance.backfill.ts <user_id> [--apply]
import { createHash } from "node:crypto";
import { query, one } from "../src/db";

(async () => {
  const userId = process.argv[2];
  const apply = process.argv.includes("--apply");
  if (!userId) { console.error("uso: tsx test/provenance.backfill.ts <user_id> [--apply]"); process.exit(2); }

  // documentos do usuário + quantas linhas cada job gravou (limite superior do índice i)
  const docs = (await query<{ id: string; sha: string; rows: number }>(
    `SELECT d.id, d.content_sha256 sha, COALESCE(MAX(j.rows_written),0)::int rows
       FROM public.documents d LEFT JOIN public.import_jobs j ON j.document_id=d.id
      WHERE d.user_id=$1 GROUP BY d.id, d.content_sha256`, [userId])).rows;

  // mapa idempotency_key -> document_id (reconstruído). Gera i até rows+buffer.
  const keyToDoc = new Map<string, string>();
  for (const d of docs) {
    const upto = Math.max(d.rows, 0) + 5; // folga de segurança
    for (let i = 0; i < upto; i++) {
      const k = createHash("sha256").update(`receipt:${userId}:${d.sha}:${i}`).digest("hex");
      keyToDoc.set(k, d.id);
    }
  }

  const tx = (await query<{ id: string; idem: string | null; document_id: string | null }>(
    `SELECT id, idempotency_key idem, document_id FROM public.transactions WHERE user_id=$1`, [userId])).rows;

  let matched = 0, already = 0, unmatched = 0;
  const updates: [string, string][] = [];
  for (const t of tx) {
    const doc = t.idem ? keyToDoc.get(t.idem) : undefined;
    if (!doc) { unmatched++; continue; }
    if (t.document_id === doc) { already++; continue; }
    matched++; updates.push([t.id, doc]);
  }

  console.log(`documentos: ${docs.length} | transações: ${tx.length}`);
  console.log(`vínculos a aplicar: ${matched} | já vinculados: ${already} | sem match: ${unmatched}`);

  if (!apply) { console.log("DRY-RUN (sem --apply): nada escrito."); process.exit(0); }

  for (const [txId, docId] of updates) {
    await query(`UPDATE public.transactions SET document_id=$2 WHERE id=$1`, [txId, docId]);
  }
  const linked = await one<{ n: number }>(`SELECT count(*)::int n FROM public.transactions WHERE user_id=$1 AND document_id IS NOT NULL`, [userId]);
  console.log(`APLICADO. Transações com document_id: ${linked!.n}/${tx.length}`);
  process.exit(0);
})().catch((e) => { console.error("ERRO:", (e as Error).message); process.exit(1); });
