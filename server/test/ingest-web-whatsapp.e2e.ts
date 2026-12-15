// E2E de INGESTÃO UNIFICADA (trava a regressão do P0.1 + P0 source).
// Exige DATABASE_URL de um DB de teste com migrations + um usuário com telefone.
// Cobre: (1) WhatsApp media persiste documents.source='whatsapp' e job.source
// detalhado; (2) upload web enfileira e processa; (3) dedup não duplica.
import { randomUUID } from "node:crypto";
import { query, one, pool } from "../src/db";
import { handleIncomingMedia } from "../src/whatsapp/media";
import { persistAndQueueDocument } from "../src/ingest/ingestDocument";

let fails = 0;
const check = (name: string, cond: boolean, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`);
  if (!cond) fails++;
};

(async () => {
  // usuário de teste com telefone e assinatura ativa
  const phone = "+5567" + Math.floor(100000000 + Math.random() * 899999999);
  const email = `ingest-e2e-${randomUUID().slice(0, 8)}@example.invalid`;
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [email]);
  const uid = u!.id;
  await query(
    `INSERT INTO profiles (id, full_name, phone_number, subscription_status) VALUES ($1,'Teste Ingest',$2,'active')`,
    [uid, phone],
  );

  try {
    // (1) WhatsApp media (Baileys source detalhado) — NÃO pode violar o CHECK de documents.source
    const bytesWa = Buffer.from(`extrato-teste-${randomUUID()}`); // conteúdo único → sem dedup
    const reply = await handleIncomingMedia("whatsapp-media", phone, { bytes: bytesWa, mime: "text/plain", filename: "e.txt" });
    check("WhatsApp media não retorna erro de conta/tipo", /Recebi/.test(reply), reply.slice(0, 40));
    const docWa = await one<{ source: string }>(`SELECT source FROM documents WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`, [uid]);
    check("documents.source = 'whatsapp' (respeita CHECK)", docWa?.source === "whatsapp", `got=${docWa?.source}`);
    const jobWa = await one<{ source: string; status: string }>(`SELECT source,status FROM import_jobs WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 1`, [uid]);
    check("import_jobs.source = 'whatsapp-media' (operacional detalhado)", jobWa?.source === "whatsapp-media", `got=${jobWa?.source}`);

    // (2) upload web (helper direto, docSource app)
    const bytesWeb = Buffer.from(`web-doc-${randomUUID()}`);
    const r = await persistAndQueueDocument({ userId: uid, bytes: bytesWeb, mime: "application/pdf", filename: "w.pdf", docSource: "app", source: "app" });
    check("web upload → status queued", r.status === "queued", r.status);
    const docWeb = await one<{ source: string; content_sha256: string }>(`SELECT source,content_sha256 FROM documents WHERE id=$1`, [(r as any).documentId]);
    check("web documents.source = 'app'", docWeb?.source === "app", `got=${docWeb?.source}`);
    check("web content_sha256 não nulo", !!docWeb?.content_sha256);

    // (3) dedup: reenvio do mesmo conteúdo web → duplicate, sem 2º doc/job
    const before = await one<{ n: string }>(`SELECT count(*)::text n FROM documents WHERE user_id=$1`, [uid]);
    const r2 = await persistAndQueueDocument({ userId: uid, bytes: bytesWeb, mime: "application/pdf", filename: "w.pdf", docSource: "app", source: "app" });
    check("reenvio → status duplicate", r2.status === "duplicate", r2.status);
    const after = await one<{ n: string }>(`SELECT count(*)::text n FROM documents WHERE user_id=$1`, [uid]);
    check("dedup não cria 2º documento", before?.n === after?.n, `${before?.n}→${after?.n}`);
  } finally {
    // limpa
    await query(`DELETE FROM import_jobs WHERE tenant_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM documents WHERE user_id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM profiles WHERE id=$1`, [uid]).catch(() => {});
    await query(`DELETE FROM users WHERE id=$1`, [uid]).catch(() => {});
  }

  console.log(fails === 0 ? "\nINGESTÃO UNIFICADA: TODOS PASSARAM" : `\nINGESTÃO: ${fails} FALHA(S)`);
  await pool.end();
  process.exit(fails === 0 ? 0 : 1);
})();
