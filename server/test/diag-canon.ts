// Roda o CANONICALIZER sobre uma captura Vision real (offline) e mostra antes/depois.
import { readFileSync } from "node:fs";
import { canonicalizeStatement } from "../src/ai/canonicalize";
import type { StatementItem } from "../src/ai/client";

const j = JSON.parse(readFileSync(process.argv[2], "utf8"));
const items: StatementItem[] = j.items.map((it: { amount: number; type: "income" | "expense"; balance_after: number | null; date: string | null; time: string | null; description: string }) => ({
  type: it.type, amount: it.amount, category: "Outros", description: it.description ?? "",
  date: it.date, time: it.time, direction_evidence: "dc_suffix", balance_after: it.balance_after,
}));
const r = canonicalizeStatement(items, j.openingBalance);
console.log(JSON.stringify({
  file: (process.argv[2].split("/").pop()),
  detected: items.length, orientation: r.orientation, opening_in: j.openingBalance,
  reconciliation: r.reconciliation,
  resolution: r.resolution,
  checkpoints: r.checkpoints.map((c) => ({ type: c.type, value: c.valueCents / 100, state: c.state })),
}));
