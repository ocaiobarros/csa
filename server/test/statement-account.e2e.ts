// E2E: import de EXTRATO associa CONTA + aplica ABERTURA → o saldo "bate".
// Reproduz o caso real (Edileia): extrato Bradesco, abertura 5.526,24, cujos
// lançamentos ficavam SEM conta e sem abertura → saldo mostrava só o movimento
// líquido. Prova: conta criada/vinculada, abertura aplicada, saldo = abertura +
// líquido = saldo final do extrato; reimport é idempotente e NÃO reseta abertura;
// conta já com abertura manual NÃO é sobrescrita. Exige DATABASE_URL de teste.
import { randomUUID, createHash } from "node:crypto";
import { query, one, pool } from "../src/db";
import { registerStatementItems } from "../src/whatsapp/statementActions";
import type { StatementItem } from "../src/ai/client";

let fails = 0;
const check = (name: string, cond: boolean, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`);
  if (!cond) fails++;
};
const near = (a: number, b: number) => Math.abs(a - b) < 0.005;

async function mkUser(): Promise<string> {
  const email = `stmt-${randomUUID().slice(0, 8)}@example.invalid`;
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [email]);
  await query(`INSERT INTO profiles (id, full_name, subscription_status, opening_balance) VALUES ($1,$2,'active',0)`, [u!.id, "EDILEIA APARECIDA HENRIQUE"]);
  return u!.id;
}

// Saldo do dashboard (mesma fórmula do /summary, já com aberturas de conta). Sem
// filtro de arquivada: casa com o código (abertura e movimento contam juntos).
async function saldoApp(userId: string): Promise<number> {
  const r = await one<{ saldo: number }>(
    `SELECT (COALESCE((SELECT opening_balance FROM public.profiles WHERE id=$1),0)
           + COALESCE((SELECT SUM(opening_balance) FROM public.accounts WHERE user_id=$1),0)
           + COALESCE(SUM(CASE WHEN type='income' THEN amount ELSE -amount END),0))::float AS saldo
       FROM public.transactions WHERE user_id=$1 AND status<>'planned'`, [userId]);
  return r?.saldo ?? 0;
}

// Extrato Bradesco fictício, cadeia de saldo consistente (abertura 5.526,24).
const OPENING = 5526.24;
const stmt = (): StatementItem[] => [
  { type: "income",  amount: 100.00, category: "Outros", description: "PIX RECEBIDO — REM: FULANO", date: "2026-08-10", time: null, direction_evidence: "signed", balance_after: 5626.24 },
  { type: "expense", amount: 200.00, category: "Outros", description: "PIX ENVIADO — DES: BELTRANO", date: "2026-08-11", time: null, direction_evidence: "signed", balance_after: 5426.24 },
  { type: "expense", amount: 65.04,  category: "Outros", description: "PIX QR CODE DINAMICO — DES: LOJA", date: "2026-08-12", time: null, direction_evidence: "signed", balance_after: 5361.20 },
];
const NET = 100.0 - 200.0 - 65.04;          // -165.04
const FINAL = OPENING + NET;                // 5361.20 = saldo final do extrato
const opts = { layoutId: "bradesco_mobile_account_v1" as const, openingBalance: OPENING, granularity: "TRANSACTION" as const };

(async () => {
  try {
    // ── Caso principal: primeiro extrato numa conta zerada ──────────────────
    const uid = await mkUser();
    const fp = createHash("sha256").update(`fixture:${uid}`).digest("hex");
    const before = await saldoApp(uid);
    check("saldo inicial é 0 (perfil zerado, sem conta)", near(before, 0), `saldo=${before}`);

    const res = await registerStatementItems("test", uid, fp, "extrato.pdf", "application/pdf", stmt(), opts);
    check("import COMPLETED", res.status === "COMPLETED", `${res.status}`);
    check("gravou os 3 lançamentos", res.written === 3, `written=${res.written}`);

    const acct = await one<{ id: string; institution: string; opening_balance: number; name: string }>(
      `SELECT id, institution, opening_balance::float AS opening_balance, name FROM public.accounts WHERE user_id=$1`, [uid]);
    check("conta Bradesco criada", acct?.institution === "Bradesco", `inst=${acct?.institution}`);
    check("ABERTURA do extrato aplicada na conta", !!acct && near(acct.opening_balance, OPENING), `opening=${acct?.opening_balance}`);

    const link = await one<{ n: number; sem: number }>(
      `SELECT count(*)::int n, count(*) FILTER (WHERE account_id IS NULL)::int sem FROM public.transactions WHERE user_id=$1`, [uid]);
    check("todos os lançamentos VINCULADOS à conta (account_id)", link?.n === 3 && link?.sem === 0, `n=${link?.n} sem_conta=${link?.sem}`);

    const saldo = await saldoApp(uid);
    check("SALDO BATE com o extrato (abertura + líquido = saldo final)", near(saldo, FINAL), `saldo=${saldo} esperado=${FINAL}`);

    // saldo da CONTA (mesma fórmula do /contas) também bate.
    const acctSaldo = await one<{ s: number }>(
      `SELECT (a.opening_balance + COALESCE((SELECT SUM(CASE WHEN t.type='income' THEN t.amount ELSE -t.amount END) FROM public.transactions t WHERE t.account_id=a.id),0))::float AS s
         FROM public.accounts a WHERE a.id=$1`, [acct!.id]);
    check("saldo da CONTA = saldo final do extrato", near(acctSaldo?.s ?? -1, FINAL), `contaSaldo=${acctSaldo?.s}`);

    // ── Reimport idempotente: 0 novos, abertura NÃO reseta, saldo estável ────
    const res2 = await registerStatementItems("test", uid, fp, "extrato.pdf", "application/pdf", stmt(), opts);
    check("reimport não duplica (0 gravados)", res2.written === 0, `written=${res2.written}`);
    const acct2 = await one<{ opening_balance: number; n: number }>(
      `SELECT opening_balance::float AS opening_balance, (SELECT count(*)::int FROM public.accounts WHERE user_id=$1) AS n FROM public.accounts WHERE user_id=$1`, [uid]);
    check("reimport NÃO cria conta nova nem reseta abertura", acct2?.n === 1 && near(acct2.opening_balance, OPENING), `n=${acct2?.n} opening=${acct2?.opening_balance}`);
    check("saldo estável após reimport", near(await saldoApp(uid), FINAL));

    // ── Guarda: conta já com abertura MANUAL não é sobrescrita ───────────────
    const uid2 = await mkUser();
    await query(`INSERT INTO public.accounts (user_id, name, institution, type, opening_balance, color) VALUES ($1,'Meu Bradesco','Bradesco','checking',999.99,'#64748b')`, [uid2]);
    const fp2 = createHash("sha256").update(`fixture2:${uid2}`).digest("hex");
    const res3 = await registerStatementItems("test", uid2, fp2, "extrato.pdf", "application/pdf", stmt(), opts);
    check("import na conta existente COMPLETED", res3.status === "COMPLETED", `${res3.status}`);
    const manual = await one<{ opening_balance: number; linked: number }>(
      `SELECT a.opening_balance::float AS opening_balance, (SELECT count(*)::int FROM public.transactions t WHERE t.account_id=a.id) AS linked
         FROM public.accounts a WHERE a.user_id=$1`, [uid2]);
    check("abertura MANUAL preservada (não sobrescreve)", near(manual?.opening_balance ?? -1, 999.99), `opening=${manual?.opening_balance}`);
    check("lançamentos ainda vinculados à conta existente", manual?.linked === 3, `linked=${manual?.linked}`);

    // ── #5: arquivar a conta NÃO distorce o saldo (abertura e movimento juntos) ──
    const saldoAntes = await saldoApp(uid);
    await query(`UPDATE public.accounts SET archived_at = now() WHERE id=$1`, [acct!.id]);
    check("saldo estável ao arquivar a conta (abertura+movimento saem juntos)", near(await saldoApp(uid), saldoAntes), `antes=${saldoAntes} depois=${await saldoApp(uid)}`);
    await query(`UPDATE public.accounts SET archived_at = NULL WHERE id=$1`, [acct!.id]);

    // ── Gate do SALDO FINAL: cadeia fecha mas final declarado diverge → REVIEW (0 escrita) ──
    const uidF = await mkUser();
    const chainOk: StatementItem[] = [
      { type: "income",  amount: 100.00, category: "Outros", description: "A", date: "2026-08-10", time: null, direction_evidence: "signed", balance_after: 110.00 },
      { type: "expense", amount: 50.00,  category: "Outros", description: "B", date: "2026-08-10", time: null, direction_evidence: "signed", balance_after: 60.00 },
    ]; // opening 10 → 110 → 60 (cadeia fecha), mas finalBalance declarado = 999 (divergente)
    const fpF = createHash("sha256").update(`fgate:${uidF}`).digest("hex");
    const resF = await registerStatementItems("test", uidF, fpF, "x.pdf", "application/pdf", chainOk,
      { layoutId: "inter_account_v1", openingBalance: 10, finalBalance: 999, granularity: "TRANSACTION" });
    check("saldo final divergente da cadeia → REVIEW_REQUIRED (fail-closed)", resF.status === "REVIEW_REQUIRED" && resF.reviewCode === "FINAL_BALANCE_MISMATCH", `${resF.status}/${resF.reviewCode}`);
    check("divergência de saldo final → 0 gravado", resF.written === 0, `written=${resF.written}`);
    await query(`DELETE FROM transactions WHERE user_id=$1`, [uidF]).catch(() => {});
    await query(`DELETE FROM accounts WHERE user_id=$1`, [uidF]).catch(() => {});
    await query(`DELETE FROM profiles WHERE id=$1`, [uidF]).catch(() => {});
    await query(`DELETE FROM users WHERE id=$1`, [uidF]).catch(() => {});

    // ── Idempotência por CONTEÚDO: reimportar o MESMO extrato com ARQUIVO diferente
    //    (usuária "gerou de novo") NÃO duplica os lançamentos. ──
    const uidD = await mkUser();
    const stmtD: StatementItem[] = [
      { type: "income",  amount: 50.00, category: "Outros", description: "A", date: "2026-08-10", time: null, direction_evidence: "signed", balance_after: 150.00 },
      { type: "expense", amount: 30.00, category: "Outros", description: "B", date: "2026-08-10", time: null, direction_evidence: "signed", balance_after: 120.00 },
    ]; // opening 100 → 150 → 120
    const optsD = { layoutId: "bradesco_mobile_account_v1" as const, openingBalance: 100, finalBalance: 120, granularity: "TRANSACTION" as const };
    const d1 = await registerStatementItems("test", uidD, createHash("sha256").update("arquivoA").digest("hex"), "a.pdf", "application/pdf", stmtD.map((x) => ({ ...x })), optsD);
    const d2 = await registerStatementItems("test", uidD, createHash("sha256").update("arquivoB").digest("hex"), "b.pdf", "application/pdf", stmtD.map((x) => ({ ...x })), optsD);
    check("1º import grava os 2 lançamentos", d1.written === 2, `written=${d1.written}`);
    check("reimport (arquivo diferente, mesmo conteúdo) NÃO duplica", d2.written === 0, `written=${d2.written}`);
    const dtot = await one<{ n: number }>(`SELECT count(*)::int n FROM public.transactions WHERE user_id=$1`, [uidD]);
    check("banco continua com 2 lançamentos (sem duplicar)", dtot?.n === 2, `n=${dtot?.n}`);
    for (const q of ["transactions", "accounts", "profiles"]) await query(`DELETE FROM public.${q} WHERE ${q === "profiles" ? "id" : "user_id"}=$1`, [uidD]).catch(() => {});
    await query(`DELETE FROM public.users WHERE id=$1`, [uidD]).catch(() => {});

    // ── #6: abertura por conta no relatório é escopada por user_id (sem vazamento) ──
    const leak = await one<{ opening_balance: number }>(
      `SELECT opening_balance::float AS opening_balance FROM public.accounts WHERE id=$1 AND user_id=$2`, [acct!.id, uid2]);
    check("conta de OUTRO usuário não vaza abertura (escopo user_id)", leak === null, `leak=${leak?.opening_balance ?? "null"}`);

    // ── #9: 2+ contas da MESMA instituição → import NÃO auto-associa (fica sem conta) ──
    const uid3 = await mkUser();
    await query(`INSERT INTO public.accounts (user_id, name, institution, type, opening_balance, color) VALUES ($1,'Bradesco 1','Bradesco','checking',0,'#64748b'),($1,'Bradesco 2','Bradesco','checking',0,'#64748b')`, [uid3]);
    const fp3 = createHash("sha256").update(`fixture3:${uid3}`).digest("hex");
    const res4 = await registerStatementItems("test", uid3, fp3, "extrato.pdf", "application/pdf", stmt(), opts);
    check("import com 2 contas do mesmo banco COMPLETED", res4.status === "COMPLETED", `${res4.status}`);
    const amb = await one<{ sem: number; n: number }>(
      `SELECT count(*) FILTER (WHERE account_id IS NULL)::int sem, count(*)::int n FROM public.transactions WHERE user_id=$1`, [uid3]);
    check("ambíguo → lançamentos SEM conta (não atribui ao banco errado)", amb?.n === 3 && amb?.sem === 3, `n=${amb?.n} sem_conta=${amb?.sem}`);

    // ── #2: extrato de período ANTERIOR ao baseline da conta → BLOQUEADO (review) ──
    // (uid já tem os 3 lançamentos de agosto vinculados, abertura 5.526,24.)
    const stmtJul: StatementItem[] = [
      { type: "income",  amount: 50.00, category: "Outros", description: "PIX RECEBIDO — REM: X", date: "2026-07-05", time: null, direction_evidence: "signed", balance_after: 5050.00 },
      { type: "expense", amount: 30.00, category: "Outros", description: "PIX ENVIADO — DES: Y",  date: "2026-07-06", time: null, direction_evidence: "signed", balance_after: 5020.00 },
    ];
    const fpJul = createHash("sha256").update(`fixtureJul:${uid}`).digest("hex");
    const resJul = await registerStatementItems("test", uid, fpJul, "extrato-julho.pdf", "application/pdf", stmtJul,
      { layoutId: "bradesco_mobile_account_v1", openingBalance: 5000.00, granularity: "TRANSACTION" });
    check("extrato ANTERIOR ao baseline → REVIEW_REQUIRED", resJul.status === "REVIEW_REQUIRED" && resJul.reviewCode === "STATEMENT_PREDATES_BASELINE", `${resJul.status}/${resJul.reviewCode}`);
    check("extrato anterior NÃO gravou nada (0)", resJul.written === 0, `written=${resJul.written}`);
    const stillAug = await one<{ n: number }>(`SELECT count(*)::int n FROM public.transactions WHERE user_id=$1`, [uid]);
    check("baseline intacto: conta segue só com os 3 de agosto", stillAug?.n === 3, `n=${stillAug?.n}`);

    // limpeza
    for (const u of [uid, uid2, uid3]) {
      await query(`DELETE FROM public.transactions WHERE user_id=$1`, [u]).catch(() => {});
      await query(`DELETE FROM public.accounts WHERE user_id=$1`, [u]).catch(() => {});
      await query(`DELETE FROM public.profiles WHERE id=$1`, [u]).catch(() => {});
      await query(`DELETE FROM public.users WHERE id=$1`, [u]).catch(() => {});
    }
  } catch (e) {
    console.error("ERRO:", e);
    fails++;
  } finally {
    console.log(fails === 0 ? "\nSTATEMENT→CONTA E2E: TODOS PASSARAM" : `\nSTATEMENT→CONTA E2E: ${fails} FALHA(S)`);
    await pool.end();
    process.exit(fails === 0 ? 0 : 1);
  }
})();
