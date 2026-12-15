// E2E do parser CAIXA_APP_EXTRATO_PERIODO_MOBILE contra o PDF REAL
// (test/fixtures/caixa_extrato_periodo.pdf = Comprovante_20260815_120656.pdf).
// Prova, ponta a ponta e sem OCR:
//  • roteamento determinístico (text-first) → layout certificado, 7 lançamentos;
//  • reconciliação DAY (saldos diários + anterior) PASSA e o commit grava 7;
//  • ano vem do cabeçalho por extenso; sinal − = saída; favorecido/documento preservados;
//  • cada lançamento aponta para o DOCUMENTO; evidência (parser/versão) gravada;
//  • idempotência: reenviar o MESMO PDF não duplica;
//  • se a reconciliação FALHA (saldo adulterado) → REVIEW_REQUIRED, ZERO escrita.
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { query, one, pool } from "../src/db";
import { routeExtraction } from "../src/ai/extractRouter";
import { registerStatementItems } from "../src/whatsapp/statementActions";
import { CATEGORY_NAMES } from "../src/whatsapp/parser";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const cents = (n: number) => Math.round(n * 100);

async function mkUser() {
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`cx+${randomUUID().slice(0, 8)}@example.invalid`]);
  await query(`INSERT INTO profiles (id, full_name, subscription_status) VALUES ($1,'Caio Teste','active') ON CONFLICT (id) DO UPDATE SET subscription_status='active'`, [u!.id]);
  return u!.id;
}
async function mkDoc(userId: string, fingerprint: string) {
  return (await one<{ id: string }>(
    `INSERT INTO documents (user_id,filename,mime,size,storage_path,source,content_sha256)
     VALUES ($1,'Comprovante_20260815_120656.pdf','application/pdf',34251,$2,'whatsapp',$3) RETURNING id`,
    [userId, `${userId}/${randomUUID()}.pdf`, fingerprint]))!.id;
}
async function txCount(userId: string) {
  return Number((await one<{ n: string }>(`SELECT count(*) n FROM transactions WHERE user_id=$1`, [userId]))!.n);
}

(async () => {
  const bytes = readFileSync(`${__dirname}/fixtures/caixa_extrato_periodo.pdf`);
  const owner = await mkUser();
  const badUser = await mkUser();
  const users = [owner, badUser];
  const cleanup = async () => {
    for (const uid of users) {
      await query(`DELETE FROM transaction_audit WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM transactions WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM documents WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM profiles WHERE id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM users WHERE id=$1`, [uid]).catch(() => {});
    }
  };
  try {
    // ---------- 1) ROTEAMENTO DETERMINÍSTICO (text-first, sem OCR) ----------
    const routed = await routeExtraction(bytes, "application/pdf", CATEGORY_NAMES, { allowVision: true });
    check(routed.path === "text", `roteou por TEXTO nativo (path=${routed.path}, sem OCR)`);
    check(routed.layoutId === "caixa_extrato_periodo_mobile", `layout = caixa_extrato_periodo_mobile (${routed.layoutId})`);
    check(routed.items.length === 7, `7 lançamentos extraídos (${routed.items.length})`);
    check(routed.granularity === "DAY", `granularidade DAY (${routed.granularity})`);
    check(cents(routed.openingBalance ?? 0) === cents(3130.70), `saldo anterior = 3.130,70 (${routed.openingBalance})`);
    check(routed.items.every((i) => i.type === "expense"), "todos são SAÍDAS (sinal negativo = expense)");
    const total = routed.items.reduce((s, i) => s + i.amount, 0);
    check(cents(total) === cents(522.92), `total = 522,92 (${total.toFixed(2)})`);
    check(routed.items.every((i) => i.date.startsWith("2026-08")), "ano/mes vêm do cabeçalho por extenso (2026-08)");
    check(routed.items.some((i) => /Emanueli Maria Passarinho/i.test(i.description)) && routed.items.some((i) => /46\.966\.569/.test(i.description)),
      "favorecido e documento (46.966.569) preservados na descrição completa");
    const finalCp = routed.checkpoints[routed.checkpoints.length - 1];
    check(finalCp && cents(finalCp.balance) === cents(2607.78), `saldo final (último Saldo do dia) = 2.607,78 (${finalCp?.balance})`);

    // ---------- 2) COMMIT reconciliado (grava 7) ----------
    const fp = createHash("sha256").update(bytes).digest("hex");
    await mkDoc(owner, fp);
    const res1 = await registerStatementItems("test", owner, fp, "Comprovante_20260815_120656.pdf", "application/pdf", routed.items,
      { layoutId: routed.layoutId, openingBalance: routed.openingBalance, granularity: routed.granularity, checkpoints: routed.checkpoints });
    check(res1.status === "COMPLETED", `commit COMPLETED (${res1.status})`);
    check(res1.written === 7, `gravou 7 lançamentos (${res1.written})`);
    check((await txCount(owner)) === 7, "banco tem 7 transações do dono");

    // vínculo ao documento + sinais + valores
    const rows = (await query<{ amount: string; type: string; document_id: string | null; description: string; date: string }>(
      `SELECT amount, type, document_id, description, to_char(transaction_date,'YYYY-MM-DD') date FROM transactions WHERE user_id=$1 ORDER BY transaction_date, amount`, [owner])).rows;
    check(rows.every((r) => r.document_id != null), "cada lançamento aponta para o DOCUMENTO de origem");
    check(rows.every((r) => r.type === "expense"), "todos gravados como expense");
    check(cents(rows.reduce((s, r) => s + Number(r.amount), 0)) === cents(522.92), "soma no banco = 522,92");

    // evidência (parser/versão/validação) no documento
    const doc = await one<{ parser: string | null; ver: string | null; ev: { recon_conflict: number; items_written: number } | null }>(
      `SELECT extract_parser parser, extract_parser_version ver, extract_evidence ev FROM documents WHERE user_id=$1 AND content_sha256=$2`, [owner, fp]);
    check(doc?.parser === "caixa_extrato_periodo_mobile" && !!doc?.ver, `evidência gravada: parser=${doc?.parser} v${doc?.ver}`);
    check(doc?.ev?.recon_conflict === 0 && doc?.ev?.items_written === 7, "evidência da reconciliação: 0 conflito, 7 gravados");

    // ---------- 3) IDEMPOTÊNCIA: reenviar o MESMO PDF não duplica ----------
    const res2 = await registerStatementItems("test", owner, fp, "Comprovante_20260815_120656.pdf", "application/pdf", routed.items,
      { layoutId: routed.layoutId, openingBalance: routed.openingBalance, granularity: routed.granularity, checkpoints: routed.checkpoints });
    check(res2.written === 0, `reenvio gravou 0 (idempotente) (${res2.written})`);
    check((await txCount(owner)) === 7, "banco continua com 7 (sem duplicar)");

    // ---------- 4) RECONCILIAÇÃO FALHA → REVIEW_REQUIRED, ZERO escrita ----------
    const fpBad = createHash("sha256").update(Buffer.concat([bytes, Buffer.from("x")])).digest("hex");
    await mkDoc(badUser, fpBad);
    // adultera o saldo do último dia → a matemática do dia não fecha
    const badCheckpoints = routed.checkpoints.map((c, i) => i === routed.checkpoints.length - 1 ? { ...c, balance: c.balance + 100 } : c);
    const resBad = await registerStatementItems("test", badUser, fpBad, "adulterado.pdf", "application/pdf", routed.items,
      { layoutId: routed.layoutId, openingBalance: routed.openingBalance, granularity: routed.granularity, checkpoints: badCheckpoints });
    check(resBad.status === "REVIEW_REQUIRED", `saldo adulterado → REVIEW_REQUIRED (${resBad.status})`);
    check(resBad.written === 0, "reconciliação falha → ZERO escrita no ledger");
    check((await txCount(badUser)) === 0, "nada foi importado quando a reconciliação falhou");
    check(!!resBad.reviewDetail && /conflict=/.test(resBad.reviewDetail), `motivo técnico registrado (${resBad.reviewDetail})`);
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do CAIXA EXTRATO E2E FALHARAM`); process.exit(1); }
  console.log("\nCAIXA EXTRATO PERÍODO (mobile) E2E: TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message, (e as Error).stack); process.exit(1); });
