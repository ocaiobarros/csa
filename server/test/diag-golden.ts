// §31 golden replay: canonicaliza uma captura e compara o CANONICAL (date, amount, dir)
// contra o golden certificado do doc correspondente. Prova que as correções são CORRETAS
// (não "corrigir pra bater"). Uso: tsx test/diag-golden.ts <capture.json> <doc_N.pdf>
import { readFileSync } from "node:fs";
import { canonicalizeStatement } from "../src/ai/canonicalize";
import type { StatementItem } from "../src/ai/client";

const cap = JSON.parse(readFileSync(process.argv[2], "utf8"));
const goldenDoc = process.argv[3];
const items: StatementItem[] = cap.items.map((it: { amount: number; type: "income" | "expense"; balance_after: number | null; date: string | null; time: string | null }) => ({
  type: it.type, amount: it.amount, category: "Outros", description: "", date: it.date, time: it.time, direction_evidence: "dc_suffix", balance_after: it.balance_after,
}));
const r = canonicalizeStatement(items, cap.openingBalance);

const vmap: Record<string, string> = { income: "C", expense: "D" };
const canon = new Map<string, number>();
for (const nd of r.nodes) { const k = `${nd.date}|${nd.amountCents}|${vmap[nd.canonicalDirection]}`; canon.set(k, (canon.get(k) ?? 0) + 1); }
const gold = new Map<string, number>();
for (const ln of readFileSync("test/fixtures/caixa/golden.tsv", "utf8").split("\n")) {
  const p = ln.split("\t"); if (p[0] !== goldenDoc) continue;
  const k = `${p[1]}|${p[3]}|${p[4]}`; gold.set(k, (gold.get(k) ?? 0) + 1);
}
let onlyCanon = 0, onlyGold = 0;
for (const [k, c] of canon) { const g = gold.get(k) ?? 0; if (c > g) onlyCanon += c - g; }
for (const [k, g] of gold) { const c = canon.get(k) ?? 0; if (g > c) onlyGold += g - c; }
console.log(JSON.stringify({
  file: process.argv[2].split("/").pop(), goldenDoc,
  canonical_count: r.nodes.length, golden_count: [...gold.values()].reduce((a, b) => a + b, 0),
  reconciliation: r.reconciliation.overall,
  direction_corrections: r.resolution.canonicalDirectionCorrections,
  reconstructed: r.resolution.reconstructedBalances,
  GOLDEN_MISMATCHES: onlyCanon + onlyGold,        // 0 = canonical bate 100% com golden (date+amount+dir)
}));
