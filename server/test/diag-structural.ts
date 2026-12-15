// Valida o extrator ESTRUTURAL de produção (extractCaixaStructural) end-to-end nos 8
// PDFs reais + canonicalize + comparação com o golden. tsx test/diag-structural.ts <pdf> <doc_N>
import { readFileSync } from "node:fs";
import { extractCaixaStructural } from "../src/ai/caixaImageStructural";
import { canonicalizeStatement } from "../src/ai/canonicalize";

const vmap: Record<string, string> = { income: "C", expense: "D" };
(async () => {
  const pdf = process.argv[2], goldenDoc = process.argv[3];
  const r = await extractCaixaStructural(readFileSync(pdf), "application/pdf");
  if (!r) { console.log(JSON.stringify({ doc: goldenDoc, structural: "NULL" })); return; }
  const canon = canonicalizeStatement(r.items, r.openingBalance);
  const mine = new Map<string, number>();
  for (const nd of canon.nodes) { const k = `${nd.date}|${nd.amountCents}|${vmap[nd.canonicalDirection]}`; mine.set(k, (mine.get(k) ?? 0) + 1); }
  const gold = new Map<string, number>();
  for (const ln of readFileSync("test/fixtures/caixa/golden.tsv", "utf8").split("\n")) {
    const p = ln.split("\t"); if (p[0] !== goldenDoc + ".pdf") continue;
    const k = `${p[1]}|${p[3]}|${p[4]}`; gold.set(k, (gold.get(k) ?? 0) + 1);
  }
  let mm = 0;
  for (const [k, c] of mine) mm += Math.max(0, c - (gold.get(k) ?? 0));
  for (const [k, g] of gold) mm += Math.max(0, g - (mine.get(k) ?? 0));
  console.log(JSON.stringify({
    doc: goldenDoc, pages: r.pages, items: r.items.length, golden: [...gold.values()].reduce((a, b) => a + b, 0),
    opening: r.openingBalance, checkpoints: r.checkpoints.length,
    recon: canon.reconciliation.overall, dirCorr: canon.resolution.canonicalDirectionCorrections,
    reconstructed: canon.resolution.reconstructedBalances, GOLDEN_MISMATCHES: mm,
  }));
})().catch((e) => { console.error("ERR", (e as Error).message); process.exit(1); });
