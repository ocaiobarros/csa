// Analisador OFFLINE (sem Vision) de uma captura diag-capture.json. Replica o
// pipeline do write-path: correctDirectionsFromBalance (ordem de origem) → reconcile
// TRANSACTION (reordena cronológico). Mostra a cadeia cronológica correta, o PRIMEIRO
// conflito com a matemática certa, análise de balance_after e classificação da causa.
import { readFileSync } from "node:fs";
import { correctDirectionsFromBalance, reconcile, type DirCorrectable, type ReconItem } from "../src/ai/reconciliation";

const C = (v: number) => Math.round(v * 100);
const j = JSON.parse(readFileSync(process.argv[2], "utf8"));
const items = j.items as { seq: number; date: string | null; time: string | null; amount: number; type: "income" | "expense"; balance_after: number | null; balance_affecting?: boolean; description: string }[];
const opening: number | null = j.openingBalance;
const N = items.length;

// 1) direção como no write-path (ORDEM DE ORIGEM)
const dir: DirCorrectable[] = items.map((it) => ({ type: it.type, amount: it.amount, balanceAfter: it.balance_after, sourceDirectionRaw: it.type }));
const dres = correctDirectionsFromBalance(dir, opening);

// 2) reconcile TRANSACTION (reordena cronológico), com a direção já corrigida
const sortKey = (it: typeof items[0]) => `${it.date ?? "1970-01-01"}T${it.time ?? "00:00:00"}`;
const reconItems: ReconItem[] = items.map((it, k) => ({ amount: it.amount, type: dir[k].type, balanceAfter: it.balance_after, sortKey: sortKey(it), balanceAffecting: it.balance_affecting }));
const rec = reconcile(reconItems, "TRANSACTION", { openingBalance: opening });

// 3) reproduz a MESMA ordem cronológica do reconcileByBalance p/ extrair a matemática
const order = items.map((_, i) => i).sort((a, b) => sortKey(items[a]) < sortKey(items[b]) ? -1 : sortKey(items[a]) > sortKey(items[b]) ? 1 : a - b);
let prev = opening;
const chrono: { seq: number; date: string | null; amount: number; dir: string; prev: number | null; bal: number | null; delta: number | null; needBal: number | null; needAmt: number | null; ok: boolean | null; desc: string }[] = [];
for (const idx of order) {
  const it = items[idx]; const bal = it.balance_after; const d = dir[idx].type;
  const signed = d === "income" ? it.amount : -it.amount;
  let ok: boolean | null = null, delta: number | null = null, needBal: number | null = null, needAmt: number | null = null;
  if (bal != null && prev != null) {
    delta = (C(bal) - C(prev)) / 100;
    ok = C(prev + signed) === C(bal);
    needBal = (C(prev) + C(signed)) / 100;         // saldo que fecharia a cadeia
    needAmt = Math.abs(delta);                       // amount que fecharia a cadeia
  }
  chrono.push({ seq: it.seq, date: it.date, amount: it.amount, dir: d, prev, bal, delta, needBal, needAmt, ok, desc: it.description.slice(0, 28) });
  if (bal != null) prev = bal;
}

// 4) estrutura da ordem de origem: ascendente/descendente por data?
const dates = items.map((it) => it.date).filter(Boolean) as string[];
let asc = 0, desc = 0;
for (let k = 1; k < dates.length; k++) { if (dates[k] > dates[k - 1]) asc++; else if (dates[k] < dates[k - 1]) desc++; }
const arrOrder = asc > desc ? "ASC" : desc > asc ? "DESC" : "MIXED";

// 5) balance_after presente/válido(cadeia cronológica)/inválido/ausente
const present = items.filter((it) => it.balance_after != null).length;
const chronoConf = chrono.filter((c) => c.ok === false);
const firstConf = chronoConf[0] ?? null;

// classificação heurística do 1º conflito
function classify(c: typeof chrono[0] | null): string {
  if (!c || c.delta == null) return "—";
  const deltaAbs = Math.abs(c.delta);
  if (C(deltaAbs) === C(c.amount)) return "H: direção D/C (|Δ|==amount, sinal errado)";
  // Δ pequeno/limpo mas amount grande, ou vice-versa
  if (C(deltaAbs) !== C(c.amount)) {
    // se o Δ é um número 'redondo' distante do amount, provável saldo mal lido
    return "A/B: |Δ| != amount → amount OU balance_after mal lido pela Vision";
  }
  return "K";
}

console.log(JSON.stringify({
  label: j.file.split("/").pop(), detected: N, opening_balance: opening, array_order_by_date: arrOrder,
  first3_arr: items.slice(0, 3).map((it) => ({ seq: it.seq, date: it.date, bal: it.balance_after })),
  last3_arr: items.slice(-3).map((it) => ({ seq: it.seq, date: it.date, bal: it.balance_after })),
  balance_after: { present, missing: N - present },
  direction_array_order: { corrected: dres.corrected, invalid: dres.invalid, chainPass: dres.chainPass },
  reconcile_chrono: { pass: rec.pass, conflict: rec.conflict, overall: rec.overall },
  chrono_conflicts: chronoConf.length,
  first_conflict_chrono: firstConf ? {
    seq: firstConf.seq, date: firstConf.date, desc: firstConf.desc, amount: firstConf.amount, direction: firstConf.dir,
    previous_balance: firstConf.prev, balance_after: firstConf.bal, calculated_delta: firstConf.delta,
    balance_needed_to_close: firstConf.needBal, amount_needed_to_close: firstConf.needAmt,
    class: classify(firstConf),
  } : null,
  all_conflicts_chrono: chronoConf.map((c) => ({ seq: c.seq, date: c.date, amount: c.amount, delta: c.delta, needAmt: c.needAmt, needBal: c.needBal, desc: c.desc })),
}, null, 2));
