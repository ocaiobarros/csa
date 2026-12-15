// Captura Vision com RETRY para empties transitórios (§21 na prática de captura).
import { readFileSync, writeFileSync } from "node:fs";
import { routeExtraction } from "../src/ai/extractRouter";
import { CATEGORY_NAMES } from "../src/whatsapp/parser";

(async () => {
  const path = process.argv[2], out = process.argv[3], maxTries = Number(process.argv[4] ?? 4);
  const bytes = readFileSync(path);
  for (let t = 1; t <= maxTries; t++) {
    const r = await routeExtraction(bytes, "application/pdf", CATEGORY_NAMES, { allowVision: true });
    if (r.items.length > 0) {
      writeFileSync(out, JSON.stringify({ file: path, openingBalance: r.openingBalance, granularity: r.granularity,
        items: r.items.map((it, k) => ({ seq: k, date: it.date ?? null, time: it.time ?? null, amount: it.amount, type: it.type, balance_after: it.balance_after ?? null, description: it.description ?? "" })) }));
      console.log(`CAPTURED ${r.items.length} (try ${t}) → ${out} opening=${r.openingBalance}`); return;
    }
    console.log(`  empty try ${t}/${maxTries}`);
  }
  console.log(`STILL_EMPTY após ${maxTries} tentativas → ${out} (não escrito)`);
})().catch((e) => { console.error("ERR", (e as Error).message); process.exit(1); });
