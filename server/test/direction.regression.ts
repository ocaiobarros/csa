// Teste de regressão DETERMINÍSTICO da direção (entrada/saída) dos extratos.
// Roda com: npm test (na pasta server). Sai com código != 0 se algo falhar.
//
// Cobre o bug real encontrado na auditoria dos 8 extratos CAIXA: a IA invertia
// DÉBITO de PIX pra pessoa em "recebido" (casos R$1.197,00 e R$2.587,80). A
// regra correta: o MARCADOR estrutural (D/C, +/−) manda sobre a interpretação.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { directionFromMarker } from "../src/ai/direction";
import { reconcileByBalance } from "../src/ai/reconciliation";
import { detectLayout, resolveDirection, isCertifiedForProduction, MULTIBANK_PRODUCTION_READY, type LayoutId } from "../src/ai/adapters";
import { ledgerWriteGate } from "../src/ai/ledgerGate";

let failed = 0;
const check = (cond: boolean, msg: string) => {
  if (cond) console.log("PASS:", msg);
  else { console.error("FAIL:", msg); failed++; }
};

// --- Regressão dos bugs reais (marcador vence a interpretação da IA) ---
check(directionFromMarker("D", "income").type === "expense", "R$1.197,00: dc=D + IA diz income → DEBIT (expense)");
check(directionFromMarker("D", "income").type === "expense", "R$2.587,80: dc=D + IA diz income → DEBIT (expense)");
check(directionFromMarker("D", "income").evidence === "dc_suffix", "evidência = dc_suffix (estrutural)");
check(directionFromMarker("C", "expense").type === "income", "dc=C + IA diz expense → CREDIT (income)");
check(directionFromMarker("-", "income").type === "expense", "sinal '-' → DEBIT (PicPay/Itaú)");
check(directionFromMarker("+", "expense").type === "income", "sinal '+' → CREDIT");
check(directionFromMarker(null, "income").type === "income", "sem marcador → cai no fallback da IA");
check(directionFromMarker("", "expense").type === "expense", "marcador vazio → fallback");

// --- Golden dataset dos 8 extratos CAIXA (auditoria manual 100%) ---
const golden = readFileSync(join(process.cwd(), "test/fixtures/caixa/golden.tsv"), "utf8")
  .trim().split("\n").slice(1);
check(golden.length === 446, `golden CAIXA: ${golden.length} lançamentos (esperado 446)`);
check(golden.every((l) => ["C", "D"].includes(l.split("\t")[4])), "golden: toda linha tem direção C ou D");
// Cada linha do golden, passada pela função, resolve pra direção esperada.
check(
  golden.every((l) => {
    const dir = l.split("\t")[4];
    const expected = dir === "D" ? "expense" : "income";
    return directionFromMarker(dir, "income").type === expected;
  }),
  "golden: directionFromMarker reproduz a direção de todos os 446 lançamentos",
);

// --- Reconciliação por saldo (VALIDADOR — nunca muda direção) ---
{
  // Caso normal: saldo confirma a saída. 1000 - 200 = 800.
  const r = reconcileByBalance(
    [{ amount: 200, type: "expense", balanceAfter: 800, sortKey: "2026-08-01T10:00:00" }], 1000);
  check(r.statuses[0] === "PASS", "recon: 1000 −200 = 800 → PASS");
  check(r.statementDiff === 0, "recon: statementDiff = R$0,00");
}
{
  // CONFLITO: direção estrutural diz income, mas o saldo caiu (movimento de saída).
  // Deve marcar CONFLICT e NÃO alterar a direção (type continua 'income').
  const input = [{ amount: 200, type: "income" as const, balanceAfter: 800, sortKey: "2026-08-01T10:00:00" }];
  const r = reconcileByBalance(input, 1000);
  check(r.statuses[0] === "CONFLICT", "recon: income + saldo cai → CONFLICT");
  check(input[0].type === "income", "recon: CONFLICT NÃO reescreve a direção (fail-closed)");
}
{
  // Sem saldo no documento → NOT_AVAILABLE (não inventa).
  const r = reconcileByBalance(
    [{ amount: 50, type: "expense", balanceAfter: null, sortKey: "2026-08-01T10:00:00" }], 1000);
  check(r.statuses[0] === "NOT_AVAILABLE", "recon: sem saldo → NOT_AVAILABLE");
}
{
  // Cadeia de 3 (ordem embaralhada na entrada; reconcilia por ordem cronológica).
  const r = reconcileByBalance([
    { amount: 200, type: "income", balanceAfter: 1050, sortKey: "2026-08-01T12:00:00" },
    { amount: 50, type: "expense", balanceAfter: 850, sortKey: "2026-08-01T11:00:00" },
    { amount: 100, type: "expense", balanceAfter: 900, sortKey: "2026-08-01T10:00:00" },
  ], 1000);
  check(r.pass === 3 && r.conflict === 0, "recon: cadeia 1000 −100 −50 +200 = 1050 → 3 PASS");
}

// --- Registry: detecção de layout por assinatura estrutural ---
check(detectLayout("Extrato por período\nHistórico/Complemento\nFavorecido\nSALDO ANTERIOR")?.id === "caixa_account_period_v1", "detect: CAIXA");
check(detectLayout("PicPay\nExtrato de conta\nForma de pagamento\nSaldo ao final do dia")?.id === "picpay_account_v1", "detect: PicPay");
check(detectLayout("Itaú\nlançamentos\nSALDO DO DIA\nsaldo (R$)")?.id === "itau_account_statement_v1", "detect: Itaú");
check(detectLayout("Bradesco Celular\nCrédito (R$)\nDébito (R$)\nDocto.")?.id === "bradesco_mobile_account_v1", "detect: Bradesco");
check(detectLayout("recibo qualquer sem assinatura de banco") === null, "detect: desconhecido → null (UNKNOWN → REVIEW_REQUIRED, fail-closed)");

// --- Direção determinística por layout (rule específica) ---
check(resolveDirection("dc_suffix", "D", "income").type === "expense", "CAIXA: D → expense");
check(resolveDirection("dc_suffix", "C", "expense").type === "income", "CAIXA: C → income");
check(resolveDirection("signed_amount", "-", "income").type === "expense", "PicPay/Itaú: '-' → expense");
check(resolveDirection("signed_amount", "+", "expense").type === "income", "PicPay/Itaú: '+' → income");
check(resolveDirection("credit_debit_column", "credit", "expense").type === "income", "Bradesco: coluna Crédito → income");
check(resolveDirection("credit_debit_column", "debit", "income").type === "expense", "Bradesco: coluna Débito → expense");
check(resolveDirection("credit_debit_column", "credit", "expense").evidence === "credit_debit_column", "Bradesco: evidência = credit_debit_column");

// --- Fixtures dos exemplos documentados (PicPay/Itaú signed_amount, Bradesco coluna) ---
for (const [bank, rule] of [["picpay", "signed_amount"], ["itau", "signed_amount"], ["bradesco", "credit_debit_column"]] as const) {
  const lines = readFileSync(join(process.cwd(), `test/fixtures/${bank}/spec-examples.tsv`), "utf8")
    .split("\n").filter((l) => l && !l.startsWith("#"));
  const ok = lines.every((l) => {
    const cols = l.split("\t");
    const marker = cols[bank === "bradesco" ? 0 : rule === "signed_amount" && bank === "picpay" ? 2 : 0];
    const expected = cols[cols.length - 1];
    return resolveDirection(rule, marker, "income").type === expected;
  });
  check(ok, `fixture ${bank}: direção reproduz os exemplos documentados`);
}

// --- Detecção: falso-positivo e marcador único (fail-closed) ---
check(detectLayout("Bradesco") === null, "detect: só o nome do banco (1 marcador) → null (exige assinatura)");
check(detectLayout("Itaú\nlançamentos\nSALDO DO DIA\nsaldo (R$)")?.id !== "bradesco_mobile_account_v1", "detect: doc Itaú NÃO casa adapter Bradesco");
check(detectLayout("Extrato por período\nHistórico/Complemento\nFavorecido")?.id !== "itau_account_statement_v1", "detect: doc CAIXA NÃO casa adapter Itaú");

// --- HARD GATE de certificação (só documento REAL conta) ---
check(isCertifiedForProduction("caixa_account_period_v1") === true, "gate: CAIXA certificado (golden real 446/446)");
check(isCertifiedForProduction("picpay_account_v1") === true, "gate: PicPay CERTIFICADO (golden real 34 tx, reconciliação DAY 20/20)");
check(isCertifiedForProduction("itau_account_statement_v1") === true, "gate: Itaú CERTIFICADO (golden real 85 tx, reconciliação DAY 31/31)");
check(isCertifiedForProduction("bradesco_mobile_account_v1") === true, "gate: Bradesco CERTIFICADO (golden real 226 tx, totais + cadeia de saldo)");
check(MULTIBANK_PRODUCTION_READY === true, "gate: MULTIBANK_PRODUCTION_READY = TRUE (CAIXA+Bradesco+Itaú+PicPay real_golden)");

// --- TESTE NEGATIVO DO GATE DE ESCRITA (§23) — permanente ---
// registerStatementItems chama ledgerWriteGate ANTES de qualquer INSERT: gate
// nega → 0 gravações. Aqui provamos a decisão (pura), sem tocar no banco.
{
  // Adapter falso/não-certificado + transações "válidas" → REJEIÇÃO (0 writes).
  const fake = ledgerWriteGate("fake_bank_v1" as LayoutId, 50);
  check(fake.allow === false && !fake.allow && fake.reason === "UNCERTIFIED_LAYOUT", "gate-write: adapter não-certificado → REJEITA (UNCERTIFIED_LAYOUT, 0 writes)");
  // Layout desconhecido (null / unknown) → 0 writes.
  check(ledgerWriteGate(null, 30).allow === false, "gate-write: layout null → REJEITA (0 writes)");
  check(ledgerWriteGate("unknown_layout", 30).allow === false, "gate-write: unknown_layout → REJEITA (0 writes)");
  // Certificado porém extração vazia → 0 writes (não termina em silêncio).
  const empty = ledgerWriteGate("caixa_account_period_v1", 0);
  check(empty.allow === false && !empty.allow && empty.reason === "EXTRACTION_EMPTY", "gate-write: certificado + 0 itens → REJEITA (EXTRACTION_EMPTY)");
  // Certificado com lançamentos → PERMITE.
  check(ledgerWriteGate("bradesco_mobile_account_v1", 5).allow === true, "gate-write: certificado + itens → PERMITE escrita");
  check(ledgerWriteGate("itau_account_statement_v1", 85).allow === true, "gate-write: Itaú certificado → PERMITE");
  check(ledgerWriteGate("picpay_account_v1", 34).allow === true, "gate-write: PicPay certificado → PERMITE");
}

if (failed) { console.error(`\n${failed} teste(s) FALHARAM ❌`); process.exit(1); }
console.log("\nTODOS OS TESTES PASSARAM ✅");
