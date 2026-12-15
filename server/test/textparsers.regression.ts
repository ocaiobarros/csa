// Regressão dos PARSERS TEXT-FIRST contra GOLDENS REAIS (documentos de verdade).
// Entrada = texto -layout determinístico (fixture), sem IA. Cada golden foi
// validado contra o documento real por MÚLTIPLAS fontes independentes: totais
// declarados pelo próprio extrato + cadeia de saldo (coluna Saldo) fechando linha
// a linha + conferência visual. NÃO é "saída do parser virando expected".
//
// Roda com: npx tsx test/textparsers.regression.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBradesco } from "../src/ai/parsers/bradesco";
import { parseItau } from "../src/ai/parsers/itau";
import { parsePicpay } from "../src/ai/parsers/picpay";
import { parseNubank } from "../src/ai/parsers/nubank";
import { parseInter } from "../src/ai/parsers/inter";
import { reconcile, type ReconItem } from "../src/ai/reconciliation";
import { detectLayout } from "../src/ai/adapters";
import type { ParsedStatement } from "../src/ai/parsers/types";

let failed = 0;
const check = (cond: boolean, msg: string) => {
  if (cond) console.log("PASS:", msg);
  else { console.error("FAIL:", msg); failed++; }
};
const cents = (n: number) => Math.round(n * 100);
const fx = (p: string) => readFileSync(join(process.cwd(), "test/fixtures", p), "utf8");

// Reconciliação TRANSACTION independente: opening + soma corrente == balanceAfter.
function chainCloses(p: ParsedStatement): { breaks: number; first: string } {
  if (p.openingBalance == null) return { breaks: -1, first: "sem opening" };
  let bal = cents(p.openingBalance), breaks = 0, first = "";
  for (const it of p.items) {
    bal += it.type === "income" ? cents(it.amount) : -cents(it.amount);
    if (it.balanceAfter != null && cents(it.balanceAfter) !== bal) {
      breaks++;
      if (!first) first = `${it.date} ${it.description.slice(0, 24)}`;
    }
  }
  return { breaks, first };
}

// ---------------- BRADESCO (bradesco_mobile_account_v1) ----------------
{
  const p = parseBradesco(fx("bradesco/real-layout.txt"));
  const credits = p.items.filter((i) => i.type === "income");
  const debits = p.items.filter((i) => i.type === "expense");
  const sumC = credits.reduce((s, i) => s + cents(i.amount), 0);
  const sumD = debits.reduce((s, i) => s + cents(i.amount), 0);

  check(p.status === "OK", "bradesco: status OK");
  check(p.items.length === 226, `bradesco: 226 transações (obtido ${p.items.length})`);
  check(sumC === 6656364, `bradesco: crédito R$66.563,64 (obtido ${(sumC / 100).toFixed(2)})`);
  check(sumD === 6872491, `bradesco: débito R$68.724,91 (obtido ${(sumD / 100).toFixed(2)})`);
  // Totais DECLARADOS pelo documento (prova independente do parser).
  check(cents(p.documentTotals?.credit ?? -1) === sumC, "bradesco: crédito == total declarado no doc (diff R$0,00)");
  check(cents(p.documentTotals?.debit ?? -1) === sumD, "bradesco: débito == total declarado no doc (diff R$0,00)");
  check(cents(p.openingBalance ?? -1) === 216127, "bradesco: opening_balance R$2.161,27");
  // Cadeia de saldo fecha em TODAS as linhas → valida direção+valor+ordem 1 a 1.
  const chain = chainCloses(p);
  check(chain.breaks === 0, `bradesco: cadeia de saldo fecha nas 226 (quebras ${chain.breaks}${chain.first ? " 1ª:" + chain.first : ""})`);
  // Direção SEMPRE por coluna, nunca por descrição.
  check(p.items.every((i) => i.directionEvidence === "credit_debit_column"), "bradesco: direção 100% por coluna (credit_debit_column)");
  // Sem hora inventada: Docto. NÃO vira hora; precision date.
  check(p.timePrecision === "date", "bradesco: time_precision = date");
  check(p.items.every((i) => i.time === null), "bradesco: invented_transaction_times = 0 (time sempre null)");
  check(p.balanceGranularity === "TRANSACTION", "bradesco: balance_granularity = TRANSACTION");
  // Docto preserva zeros à esquerda (é identificador, não número).
  check(p.items[0].docNumber === "0205246", `bradesco: docto preserva zero à esquerda (obtido ${p.items[0].docNumber})`);
  // Nenhuma linha de continuação (REM:/DES:) virou transação.
  check(p.items.every((i) => !/^REM:|^DES:/i.test(i.description)), "bradesco: continuation_rows_as_transactions = 0");

  // Lock de regressão: bate exatamente o golden versionado.
  const golden = fx("bradesco/golden.tsv").trim().split("\n").slice(1);
  check(golden.length === p.items.length, `bradesco: golden.tsv tem ${p.items.length} linhas`);
  const matches = golden.every((line, idx) => {
    const [date, type, amount, bal, doc] = line.split("\t");
    const it = p.items[idx];
    return it.date === date && it.type === type && it.amount.toFixed(2) === amount &&
      (it.balanceAfter == null ? "" : it.balanceAfter.toFixed(2)) === bal && (it.docNumber ?? "") === doc;
  });
  check(matches, "bradesco: parser reproduz o golden.tsv linha a linha");
}

// ---------------- ITAÚ (itau_account_statement_v1) ----------------
{
  const p = parseItau(fx("itau/real-layout.txt"));
  const credits = p.items.filter((i) => i.type === "income");
  const debits = p.items.filter((i) => i.type === "expense");
  const sumC = credits.reduce((s, i) => s + cents(i.amount), 0);
  const sumD = debits.reduce((s, i) => s + cents(i.amount), 0);

  check(p.status === "OK", "itau: status OK");
  check(p.items.length === 85, `itau: 85 transações (obtido ${p.items.length})`);
  check(credits.length === 21 && debits.length === 64, `itau: 21 créditos / 64 débitos (obtido ${credits.length}/${debits.length})`);
  // Direção 100% pelo sinal, nunca pela descrição.
  check(p.items.every((i) => i.directionEvidence === "signed_amount"), "itau: direção 100% pelo sinal (signed_amount)");
  // SALDO DO DIA nunca vira transação.
  check(p.items.every((i) => !/SALDO\s+DO\s+DIA/i.test(i.description)), "itau: saldo_do_dia_as_transactions = 0");
  // Sem hora inventada (layout não fornece hora).
  check(p.timePrecision === "date" && p.items.every((i) => i.time === null), "itau: invented_transaction_times = 0 (precision date)");
  check(p.balanceGranularity === "DAY", "itau: balance_granularity = DAY");
  check((p.checkpoints?.length ?? 0) === 32, `itau: 32 checkpoints DAY, excl. data de emissão (obtido ${p.checkpoints?.length})`);
  // Prova independente: reconciliação DAY fecha todos os dias do período (0 conflito).
  const reconItems: ReconItem[] = p.items.map((i) => ({ amount: i.amount, type: i.type, balanceAfter: i.balanceAfter, sortKey: `${i.date}T00:00:00` }));
  const rep = reconcile(reconItems, "DAY", { openingBalance: p.openingBalance, checkpoints: p.checkpoints });
  check(rep.conflict === 0, `itau: reconciliação DAY sem conflito (conflitos ${rep.conflict})`);
  check(rep.pass === 31, `itau: 31 dias reconciliam PASS (obtido ${rep.pass})`);
  check(rep.overall === "PASS", "itau: reconciliação DAY overall PASS");
  // créditos − débitos = saldo final do período (+0,91) — corroboração independente.
  check(sumC - sumD === 91, `itau: créditos−débitos = R$0,91 (saldo final do período; obtido ${(sumC - sumD) / 100})`);

  // Lock de regressão contra o golden versionado.
  const golden = fx("itau/golden.tsv").trim().split("\n").slice(1);
  check(golden.length === p.items.length, `itau: golden.tsv tem ${p.items.length} linhas`);
  const matches = golden.every((line, idx) => {
    const [date, type, amount] = line.split("\t");
    const it = p.items[idx];
    return it.date === date && it.type === type && it.amount.toFixed(2) === amount;
  });
  check(matches, "itau: parser reproduz o golden.tsv linha a linha");
}

// ---------------- PICPAY (picpay_account_v1) ----------------
{
  const p = parsePicpay(fx("picpay/real-layout.txt"));
  const credits = p.items.filter((i) => i.type === "income");
  const debits = p.items.filter((i) => i.type === "expense");

  check(p.status === "OK", "picpay: status OK");
  check(p.items.length === 34, `picpay: 34 transações (obtido ${p.items.length})`);
  check(credits.length === 13 && debits.length === 21, `picpay: 13 créditos / 21 débitos (obtido ${credits.length}/${debits.length})`);
  check(p.items.every((i) => i.directionEvidence === "signed_amount"), "picpay: direção 100% pelo sinal (+/−)");
  // Hora presente → precision minute, occurred_at = data + hora.
  check(p.timePrecision === "minute" && p.items.every((i) => /^\d{2}:\d{2}$/.test(i.time ?? "")), "picpay: time_precision = minute (hora em toda transação)");
  check(p.balanceGranularity === "DAY", "picpay: balance_granularity = DAY");
  // "Com cartão" (2) são transações reais mas não afetam saldo.
  check(p.items.filter((i) => i.balanceAffecting === false).length === 2, "picpay: 2 transações 'Com cartão' marcadas como não-afetam-saldo");
  // Prova independente: reconciliação DAY fecha sem conflito.
  const reconItems: ReconItem[] = p.items.map((i) => ({ amount: i.amount, type: i.type, balanceAfter: i.balanceAfter, sortKey: `${i.date}T${i.time ?? "00:00"}`, balanceAffecting: i.balanceAffecting }));
  const rep = reconcile(reconItems, "DAY", { openingBalance: p.openingBalance, checkpoints: p.checkpoints });
  check(rep.conflict === 0, `picpay: reconciliação DAY sem conflito (conflitos ${rep.conflict})`);
  check(rep.pass === 20, `picpay: 20 dias reconciliam PASS (obtido ${rep.pass})`);
  check(rep.overall === "PASS", "picpay: reconciliação DAY overall PASS");

  const golden = fx("picpay/golden.tsv").trim().split("\n").slice(1);
  check(golden.length === p.items.length, `picpay: golden.tsv tem ${p.items.length} linhas`);
  const matches = golden.every((line, idx) => {
    const [date, time, type, amount, ba] = line.split("\t");
    const it = p.items[idx];
    return it.date === date && it.time === time && it.type === type && it.amount.toFixed(2) === amount && String(it.balanceAffecting !== false) === ba;
  });
  check(matches, "picpay: parser reproduz o golden.tsv linha a linha");
}

// ---------------- NUBANK (nubank_account_v1) — fixture sintética sanitizada ----------------
// Estrutura fiel ao extrato real (Nu Pagamentos), DADOS FICTÍCIOS. Prova a cadeia
// PDF-texto → detect → parse → reconcile DAY pelos totais diários declarados.
{
  const txt = fx("nubank/real-layout.txt");
  check(detectLayout(txt)?.id === "nubank_account_v1", `nubank: detectLayout = nubank_account_v1 (obtido ${detectLayout(txt)?.id})`);
  const p = parseNubank(txt);
  check(p.status === "OK", "nubank: status OK");
  check(p.items.length === 6, `nubank: 6 lançamentos (obtido ${p.items.length})`);
  const cr = p.items.filter((i) => i.type === "income").length, db = p.items.filter((i) => i.type === "expense").length;
  check(cr === 3 && db === 3, `nubank: 3 entradas / 3 saídas (obtido ${cr}/${db})`);
  check(p.openingBalance === 0, `nubank: abertura 0,00 (obtido ${p.openingBalance})`);
  check(p.balanceGranularity === "DAY", "nubank: granularidade DAY");
  check(p.documentTotals?.finalBalance === 50, `nubank: saldo final declarado 50,00 (obtido ${p.documentTotals?.finalBalance})`);
  check(p.items.every((i) => i.directionEvidence === "section_position"), "nubank: direção 100% posicional (seção entradas/saídas)");
  const rep = reconcile(p.items.map((i) => ({ amount: i.amount, type: i.type, balanceAfter: i.balanceAfter, sortKey: `${i.date}T00:00`, balanceAffecting: i.balanceAffecting })), "DAY", { openingBalance: p.openingBalance, checkpoints: p.checkpoints });
  check(rep.conflict === 0, `nubank: reconciliação DAY sem conflito (conflitos ${rep.conflict})`);
  check(rep.pass === 2 && rep.overall === "PASS", `nubank: 2 dias reconciliam PASS (obtido ${rep.pass})`);
  // Identidade documental: abertura + entradas − saídas = saldo final.
  const net = p.items.reduce((s, i) => s + (i.type === "income" ? cents(i.amount) : -cents(i.amount)), 0);
  check(cents(p.openingBalance ?? 0) + net === cents(50), "nubank: abertura + Σ = saldo final (ao centavo)");
}

// ---------------- BANCO INTER (inter_account_v1) — fixture sintética sanitizada ----------------
// Saldo POR TRANSAÇÃO (cadeia). Prova: detect + cadeia de saldo fecha 1 a 1 e o
// saldo final = "Saldo total" declarado.
{
  const txt = fx("inter/real-layout.txt");
  check(detectLayout(txt)?.id === "inter_account_v1", `inter: detectLayout = inter_account_v1 (obtido ${detectLayout(txt)?.id})`);
  const p = parseInter(txt);
  check(p.status === "OK", "inter: status OK");
  check(p.items.length === 5, `inter: 5 lançamentos (obtido ${p.items.length})`);
  const cr = p.items.filter((i) => i.type === "income").length, db = p.items.filter((i) => i.type === "expense").length;
  check(cr === 2 && db === 3, `inter: 2 entradas / 3 saídas (obtido ${cr}/${db})`);
  check(p.openingBalance === 10, `inter: abertura derivada 10,00 (obtido ${p.openingBalance})`);
  check(p.balanceGranularity === "TRANSACTION", "inter: granularidade TRANSACTION");
  check(p.documentTotals?.finalBalance === 65, `inter: saldo total declarado 65,00 (obtido ${p.documentTotals?.finalBalance})`);
  check(p.items.every((i) => i.directionEvidence === "signed_amount"), "inter: direção 100% pelo sinal (−R$ = saída)");
  const chain = chainCloses(p);
  check(chain.breaks === 0, `inter: cadeia de saldo fecha 1 a 1 (quebras ${chain.breaks}${chain.first ? " @ " + chain.first : ""})`);
  check(p.items[p.items.length - 1].balanceAfter === 65, "inter: saldo do último lançamento = 65,00 (= Saldo total)");
}

if (failed) { console.error(`\n${failed} teste(s) de parser FALHARAM ❌`); process.exit(1); }
console.log("\nPARSERS TEXT-FIRST: TODOS OS GOLDENS PASSARAM ✅");
