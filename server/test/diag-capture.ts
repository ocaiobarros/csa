// Captura UMA extração Vision crua (determinística após salva) para análise offline.
// Salva os itens exatamente como o worker os veria (via routeExtraction). NÃO escreve
// no ledger. Uso: npx tsx test/diag-capture.ts <arquivo.pdf> <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { routeExtraction } from "../src/ai/extractRouter";
import { CATEGORY_NAMES } from "../src/whatsapp/parser";

(async () => {
  const path = process.argv[2]; const out = process.argv[3];
  const bytes = readFileSync(path);
  const r = await routeExtraction(bytes, "application/pdf", CATEGORY_NAMES, { allowVision: true });
  const dump = {
    file: path, layoutId: r.layoutId, path: r.path, status: r.status,
    openingBalance: r.openingBalance, granularity: r.granularity,
    items: r.items.map((it, k) => ({ seq: k, date: it.date ?? null, time: it.time ?? null,
      amount: it.amount, type: it.type, balance_after: it.balance_after ?? null,
      balance_affecting: it.balance_affecting, description: it.description ?? "" })),
  };
  writeFileSync(out, JSON.stringify(dump));
  console.log(`CAPTURED ${dump.items.length} items → ${out} (opening=${r.openingBalance})`);
  process.exit(0);
})().catch((e) => { console.error("CAP_ERR", (e as Error).message); process.exit(1); });
