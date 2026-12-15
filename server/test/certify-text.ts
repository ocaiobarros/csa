// DRY-RUN de certificação TEXT-FIRST — não escreve no ledger.
// Roda a cadeia real: PDF → extractPdfText → detectLayout → parser determinístico
// → confere totais contra os TOTAIS DECLARADOS pelo documento + reconciliação.
//
// Uso (na pasta server):
//   npx tsx test/certify-text.ts <arquivo.pdf>
//
// Imprime também os tempos de cada etapa (baseline de performance local da WAVE 1).
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { extractPdfText } from "../src/ai/pdfText";
import { resolveTextParser } from "../src/ai/parsers";
import { reconcile, type ReconItem } from "../src/ai/reconciliation";

const brl = (n: number | undefined | null) =>
  n == null ? "—" : n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cents = (n: number) => Math.round(n * 100);

(async () => {
  const path = process.argv[2];
  if (!path) { console.error("uso: tsx test/certify-text.ts <arquivo.pdf>"); process.exit(2); }
  const bytes = readFileSync(path);

  const t0 = performance.now();
  const txt = await extractPdfText(bytes);
  const tExtract = performance.now() - t0;
  if (!txt) { console.error("FAIL: sem camada de texto (poppler ausente ou PDF-imagem)."); process.exit(1); }
  console.log("=== DRY-RUN TEXT-FIRST (não escreve no ledger) ===");
  console.log("arquivo:            ", path);
  console.log("páginas:            ", txt.pages, `| chars/página: ${txt.charsPerPage.toFixed(0)} | camada confiável: ${txt.reliable}`);

  const t1 = performance.now();
  const resolved = resolveTextParser(txt.text);
  if (!resolved) { console.error("REVIEW_REQUIRED: layout não reconhecido (fail-closed, 0 writes)."); process.exit(1); }
  const parsed = resolved.parser(txt.text);
  const tParse = performance.now() - t1;

  const credits = parsed.items.filter((i) => i.type === "income");
  const debits = parsed.items.filter((i) => i.type === "expense");
  const sumC = credits.reduce((s, i) => s + cents(i.amount), 0);
  const sumD = debits.reduce((s, i) => s + cents(i.amount), 0);

  console.log("layout:             ", parsed.layoutId, `| status: ${parsed.status}`);
  console.log("granularidade saldo:", parsed.balanceGranularity, `| precisão tempo: ${parsed.timePrecision}`);
  console.log("opening_balance:    ", brl(parsed.openingBalance));
  console.log("transações:         ", parsed.items.length, `(créditos ${credits.length} / débitos ${debits.length})`);
  console.log("crédito parser:      R$", brl(sumC / 100));
  console.log("débito  parser:      R$", brl(sumD / 100));

  if (parsed.documentTotals?.credit != null || parsed.documentTotals?.debit != null) {
    const dc = parsed.documentTotals.credit, dd = parsed.documentTotals.debit;
    const diffC = dc != null ? sumC - cents(dc) : null;
    const diffD = dd != null ? sumD - cents(dd) : null;
    console.log("--- CONTRA TOTAIS DECLARADOS PELO DOCUMENTO ---");
    console.log("crédito doc:         R$", brl(dc), diffC != null ? `| diff = R$ ${brl(diffC / 100)}` : "");
    console.log("débito  doc:         R$", brl(dd), diffD != null ? `| diff = R$ ${brl(diffD / 100)}` : "");
    const ok = diffC === 0 && diffD === 0;
    console.log(ok ? "✅ TOTAIS BATEM (diff R$ 0,00 / R$ 0,00)" : "❌ DIVERGE DOS TOTAIS DO DOCUMENTO");
  } else {
    console.log("(documento não declara totais somáveis — validar por reconciliação de saldo)");
  }

  // Reconciliação declarativa pela granularidade do adapter.
  const reconItems: ReconItem[] = parsed.items.map((it) => ({
    amount: it.amount, type: it.type, balanceAfter: it.balanceAfter,
    sortKey: `${it.date}T${it.time ?? "00:00:00"}`, balanceAffecting: it.balanceAffecting,
  }));
  const rep = reconcile(reconItems, parsed.balanceGranularity, { openingBalance: parsed.openingBalance, checkpoints: parsed.checkpoints });
  console.log(`--- RECONCILIAÇÃO ${rep.granularity} ---`);
  console.log(`unidades: PASS=${rep.pass} CONFLICT=${rep.conflict} NOT_AVAILABLE=${rep.notAvailable} | overall=${rep.overall}`);
  const conflicts = rep.units.filter((u) => u.status === "CONFLICT");
  if (conflicts.length) {
    console.log("CONFLITOS:");
    for (const u of conflicts.slice(0, 10)) console.log(`  ${u.key}: esperado Δ${brl(u.expectedDelta)} obtido Δ${brl(u.actualDelta)}`);
  }

  console.log(`\n⏱  extração=${tExtract.toFixed(0)}ms  parse=${tParse.toFixed(0)}ms  total=${(tExtract + tParse).toFixed(0)}ms`);
  console.log(">>> Só vira GOLDEN após conferência independente linha a linha.");
})().catch((e) => { console.error("ERRO:", e); process.exit(1); });
