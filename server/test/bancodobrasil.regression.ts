// Regressão do parser Banco do Brasil (text-first determinístico) contra fixture
// SANITIZADA (sem PII), estruturalmente fiel ao extrato real. Golden LINHA-A-LINHA
// (data, centavos, direção, documento, hora) + reconciliação (abertura + créditos −
// débitos = final e cadeia de "Saldo do dia") + casos adversariais (saldo negativo,
// linha sem sinal, ausência de checkpoint → fail-closed).
// O parser foi ADICIONALMENTE validado contra o PDF BB real (40 lançamentos, 13/13
// checkpoints) — ver comentário do adapter em ai/adapters.ts.
import fs from "node:fs";
import path from "node:path";
import { parseBancoDoBrasil } from "../src/ai/parsers/bancoDoBrasil";
import { detectLayout } from "../src/ai/adapters";
import { resolveTextParser } from "../src/ai/parsers";

let fails = 0;
const check = (name: string, cond: boolean, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`);
  if (!cond) fails++;
};
const cents = (v: number) => Math.round(v * 100);

const text = fs.readFileSync(path.join(__dirname, "fixtures/banco_do_brasil/real-layout.txt"), "utf8");

// Detecção (não colide com Itaú/Caixa/Bradesco/PicPay).
check("detectLayout → banco_do_brasil_extrato_v1", detectLayout(text)?.id === "banco_do_brasil_extrato_v1", detectLayout(text)?.id);
check("resolveTextParser → parser BB", resolveTextParser(text)?.layoutId === "banco_do_brasil_extrato_v1");

const r = parseBancoDoBrasil(text);

check("status OK", r.status === "OK");
check("granularidade DAY", r.balanceGranularity === "DAY");

// ---- GOLDEN LINHA-A-LINHA: cada (+)/(-) vira a direção correta; doc/hora conferidos.
// [date, cents(magnitude), direction, docNumber, time, descrição-parcial]
type Row = [string, number, "income" | "expense", string, string | null, RegExp];
const GOLDEN: Row[] = [
  ["2026-07-01", 300000, "income", "206363", null, /Recebimento de Proventos.*EMPRESA EXEMPLO LTDA/],
  ["2026-07-01", 10000, "expense", "132341", "08:59", /Compra com Cartão.*POSTO EXEMPLO/],
  ["2026-07-01", 5000, "expense", "160423", "16:47", /Compra com Cartão.*MERCADO EXEMPLO/],
  ["2026-07-01", 20000, "expense", "70301", "09:22", /Pix - Enviado.*FULANO DE TAL/],
  ["2026-07-02", 50000, "income", "42002254341072", null, /Pix - Recebido.*BELTRANO EXEMPLO/], // op 30/06 ≠ lançamento 02/07 → sem hora
  ["2026-07-02", 1840, "expense", "831871102190602", null, /Tarifa Pacote de Serviços/],
  ["2026-07-02", 20000, "expense", "70601", "11:52", /Pix - Enviado.*SICRANO EXEMPLO SANTOS/],
  ["2026-07-02", 20000, "expense", "70602", "11:52", /Pix - Enviado.*SICRANO EXEMPLO SANTOS/],
  ["2026-07-03", 150000, "expense", "121768507", null, /Pagto cartão crédito.*PLATINUM VISA EXEMPLO/],
  ["2026-07-03", 3160, "expense", "71501", "10:00", /Pagamento de conta.*AGUAS EXEMPLO SA/],
];
check("10 lançamentos (saldos/CET fora)", r.items.length === GOLDEN.length, String(r.items.length));
let rowFails = 0;
for (let i = 0; i < GOLDEN.length; i++) {
  const it = r.items[i]; const [date, mag, dir, doc, time, re] = GOLDEN[i];
  const ok = !!it && it.date === date && cents(it.amount) === mag && it.type === dir &&
    it.docNumber === doc && it.time === time && re.test(it.description) && it.directionEvidence === "signed_paren";
  if (!ok) { rowFails++; console.log(`  ROW ${i} MISMATCH: got`, it && { date: it.date, amount: cents(it.amount), type: it.type, doc: it.docNumber, time: it.time, ev: it.directionEvidence, desc: it.description.slice(0, 40) }); }
}
check("golden linha-a-linha (data/valor/direção/doc/hora/evidência)", rowFails === 0, `${GOLDEN.length - rowFails}/${GOLDEN.length}`);

// ---- Saldos e reconciliação.
check("saldo anterior 1.000,00", cents(r.openingBalance ?? -1) === 100000);
check("saldo final 2.200,00", cents(r.documentTotals?.finalBalance ?? -1) === 220000);
check("total créditos 3.500,00", cents(r.documentTotals?.credit ?? -1) === 350000);
check("total débitos 2.300,00", cents(r.documentTotals?.debit ?? -1) === 230000);
const recon = (r.openingBalance ?? 0) + (r.documentTotals?.credit ?? 0) - (r.documentTotals?.debit ?? 0);
check("reconciliação abertura+créditos−débitos = final", cents(recon) === cents(r.documentTotals?.finalBalance ?? 0), recon.toFixed(2));

// Checkpoints = 3 "Saldo do dia" + 1 "SALDO" final (a equação global entra no gate).
check("4 checkpoints (dias + SALDO final)", (r.checkpoints?.length ?? 0) === 4, String(r.checkpoints?.length));
let dias = 0;
for (const cp of r.checkpoints ?? []) {
  let cum = cents(r.openingBalance ?? 0);
  for (const it of r.items) if (it.date <= cp.key) cum += it.type === "income" ? cents(it.amount) : -cents(it.amount);
  if (cum === cents(cp.balance)) dias++;
}
check("todos os checkpoints reconciliam (4/4)", dias === 4, `${dias}/4`);
check("SALDO final é checkpoint (31/07)", (r.checkpoints ?? []).some((c) => c.key === "2026-07-31" && cents(c.balance) === 220000));

// §49: lançamentos legítimos de MESMO valor não se fundem — cada um mantém seu documento.
const pix200 = r.items.filter((it) => cents(it.amount) === 20000 && /Pix - Enviado/.test(it.description));
const docs200 = new Set(pix200.map((p) => p.docNumber));
check("Pix idênticos (200,00) preservados, documentos distintos", pix200.length >= 2 && docs200.size === pix200.length && docs200.has("70601") && docs200.has("70602"), pix200.map((p) => p.docNumber).join(","));

// Linhas de saldo e CET/IOF/limite NUNCA viram transação.
check("0 linhas de saldo/CET/limite como transação", r.items.filter((it) => /\bsaldo\b|limite|\bIOF\b|\bCET\b|Custo Efetivo/i.test(it.description)).length === 0);

// ---- CASOS ADVERSARIAIS ----
const MINI_HEADER = " Extrato de Conta Corrente\nPeríodo: 01 a 31/07/2026    Agência: 1-1   Conta: 2-2\n  Lançamentos\n  Dia Lote Documento Histórico Valor\n";

// (a) Saldo NEGATIVO (cheque especial): o sinal (-) do saldo é respeitado.
const neg = parseBancoDoBrasil(`${MINI_HEADER}  30/06/2026    Saldo Anterior    100,00 (-)\n                Pix - Recebido\n  01/07/2026 111 222  01/07 10:00 X    50,00 (+)\n                Saldo do dia    50,00 (-)\n  31/07/2026    SALDO    50,00 (-)\n  Informações Adicionais\n`);
check("saldo anterior negativo → abertura −100,00", cents(neg.openingBalance ?? 0) === -10000, String(neg.openingBalance));
check("saldo final negativo → −50,00", cents(neg.documentTotals?.finalBalance ?? 0) === -5000, String(neg.documentTotals?.finalBalance));
check("checkpoint negativo reconcilia (−100 + 50 = −50)", (neg.checkpoints ?? []).some((c) => cents(c.balance) === -5000));

// (b) Linha SEM sinal não vira transação (nunca inferir direção).
const nosign = parseBancoDoBrasil(`${MINI_HEADER}  30/06/2026    Saldo Anterior    100,00 (+)\n                Pix - Enviado\n  01/07/2026 111 222  01/07 10:00 SEM SINAL    50,00\n                Saldo do dia    100,00 (+)\n  31/07/2026    SALDO    100,00 (+)\n  Informações Adicionais\n`);
check("linha sem sinal (+/-) NÃO vira lançamento", nosign.items.length === 0);

// (c) Sem NENHUM checkpoint → fail-closed (extração vazia, gate bloqueia commit).
const nocp = parseBancoDoBrasil(`${MINI_HEADER}                Pix - Enviado\n  01/07/2026 111 222 01/07 10:00 X   50,00 (-)\n  Informações Adicionais\n`);
check("sem checkpoint → EXTRACTION_EMPTY (fail-closed)", nocp.items.length === 0 && nocp.status === "EXTRACTION_EMPTY");

// (d) Sem "Saldo Anterior" (abertura) — mesmo com SALDO final, não há base para o 1º
// intervalo (reconciliador marcaria NOT_AVAILABLE, não CONFLICT) → fail-closed.
const noopen = parseBancoDoBrasil(`${MINI_HEADER}                Pix - Enviado\n  01/07/2026 111 222 01/07 10:00 X   50,00 (-)\n                Saldo do dia    950,00 (-)\n  31/07/2026    SALDO    950,00 (-)\n  Informações Adicionais\n`);
check("sem Saldo Anterior → EXTRACTION_EMPTY (exige abertura)", noopen.items.length === 0 && noopen.status === "EXTRACTION_EMPTY", `items=${noopen.items.length}`);

// (e) "saldo" no MEIO de um histórico de transação NÃO é confundido com checkpoint.
const saldoNoDetalhe = parseBancoDoBrasil(`${MINI_HEADER}  30/06/2026    Saldo Anterior    100,00 (+)\n                Pix - Recebido\n  01/07/2026 111 222  01/07 10:00 TRANSF SALDO CREDOR    50,00 (+)\n                Saldo do dia    150,00 (+)\n  31/07/2026    SALDO    150,00 (+)\n  Informações Adicionais\n`);
check("'saldo' no detalhe da transação não vira checkpoint (1 lançamento)", saldoNoDetalhe.items.length === 1 && /TRANSF SALDO CREDOR/.test(saldoNoDetalhe.items[0].description));

console.log(fails === 0 ? "\nBANCO DO BRASIL regression: TODOS PASSARAM" : `\nBANCO DO BRASIL: ${fails} FALHA(S)`);
process.exit(fails === 0 ? 0 : 1);
