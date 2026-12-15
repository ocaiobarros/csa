// Regressão PURA (sem DB) do parser CAIXA_APP_EXTRATO_PERIODO_MOBILE contra o PDF
// real. Entra no build-gate: garante que a extração determinística + reconciliação
// não regridam. Prova os números exigidos: 7 lançamentos, total 522,92, anterior
// 3.130,70, final 2.607,78, e o ano vindo do cabeçalho por extenso (não do "14AGO").
import { readFileSync } from "node:fs";
import { extractPdfText } from "../src/ai/pdfText";
import { parseCaixaExtratoPeriodo } from "../src/lib/caixaExtrato";
import { detectLayout } from "../src/ai/adapters";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const cents = (n: number) => Math.round(n * 100);

(async () => {
  const bytes = readFileSync(`${__dirname}/fixtures/caixa_extrato_periodo.pdf`);
  const txt = await extractPdfText(bytes);
  check(txt.reliable, "PDF tem texto NATIVO confiável (sem OCR)");
  check(detectLayout(txt.text)?.id === "caixa_extrato_periodo_mobile", "detectLayout → caixa_extrato_periodo_mobile (não colide com o extrato web)");

  const ex = parseCaixaExtratoPeriodo(txt.text);
  check(ex.lancamentos.length === 7, `7 lançamentos (${ex.lancamentos.length})`);
  check(ex.lancamentos.every((l) => l.type === "expense"), "todos débito (sinal − = saída)");
  check(cents(ex.reconciliation.totalDebitosCents / 100) === cents(522.92), `total débitos 522,92 (${(ex.reconciliation.totalDebitosCents / 100).toFixed(2)})`);
  check(ex.openingBalanceCents === 313070, `saldo anterior 3.130,70 (${ex.openingBalanceCents})`);
  check(ex.reconciliation.saldoFinalCents === 260778, `saldo final 2.607,78 (${ex.reconciliation.saldoFinalCents})`);
  check(ex.reconciliation.ok, `reconciliação fecha (${ex.reconciliation.reason ?? "ok"})`);
  check(ex.reconciliation.perDia.length === 2 && ex.reconciliation.perDia.every((d) => d.ok), "saldos diários (2/2) fecham");
  // ano SEMPRE do cabeçalho por extenso (2026), nunca inferido do "14AGO"
  check(ex.lancamentos.every((l) => l.date.startsWith("2026-08-1")), "datas ISO com ano do cabeçalho (2026-08)");
  check(ex.lancamentos.some((l) => l.documento === "46.966.569"), "documento 46.966.569 extraído");
  check(ex.lancamentos.some((l) => /Uber do Brasil Tecnologia/i.test(l.favorecido)), "favorecido multi-linha unido");
  // prova da reconciliação: 3.130,70 − 522,92 = 2.607,78
  check(313070 - 52292 === 260778, "prova aritmética: 3.130,70 − 522,92 = 2.607,78");

  if (failed) { console.error(`\n${failed} assert(s) da REGRESSÃO CAIXA EXTRATO FALHARAM`); process.exit(1); }
  console.log("\nCAIXA EXTRATO PERÍODO regression: TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
