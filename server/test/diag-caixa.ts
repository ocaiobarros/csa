// DIAGNÓSTICO DRY-RUN do incidente #3 (CAIXA batch). Replica EXATAMENTE o pipeline
// do worker (routeExtraction Vision → correctDirectionsFromBalance → reconcile
// TRANSACTION) SEM escrever no ledger. Emite JSON estruturado por documento:
// detecção, análise de balance_after, direção crua vs canônica, reconciliação e o
// PRIMEIRO conflito com a matemática. Uso:
//   set -a; source /etc/csa-infra/server.env; set +a
//   npx tsx test/diag-caixa.ts <arquivo.pdf> "<label>"
import { readFileSync } from "node:fs";
import { routeExtraction } from "../src/ai/extractRouter";
import { CATEGORY_NAMES } from "../src/whatsapp/parser";
import { correctDirectionsFromBalance, reconcile, type DirCorrectable, type ReconItem } from "../src/ai/reconciliation";

const cents = (v: number) => Math.round(v * 100);

(async () => {
  const path = process.argv[2];
  const label = process.argv[3] ?? path;
  const bytes = readFileSync(path);
  const routed = await routeExtraction(bytes, "application/pdf", CATEGORY_NAMES, { allowVision: true });
  const items = routed.items;
  const opening = routed.openingBalance;
  const N = items.length;

  // --- direção: replica o write-path (correctDirectionsFromBalance em ORDEM DE ORIGEM) ---
  const dir: DirCorrectable[] = items.map((it) => ({ type: it.type, amount: it.amount, balanceAfter: it.balance_after ?? null, sourceDirectionRaw: it.type }));
  const dres = correctDirectionsFromBalance(dir, opening ?? null);

  // --- reconcile TRANSACTION (mesma chamada do registerStatementItems) ---
  const today = "1970-01-01";
  const reconItems: ReconItem[] = items.map((it, k) => ({ amount: it.amount, type: dir[k].type, balanceAfter: it.balance_after ?? null, sortKey: `${it.date ?? today}T${it.time ?? "00:00:00"}`, balanceAffecting: it.balance_affecting }));
  const rec = reconcile(reconItems, "TRANSACTION", { openingBalance: opening ?? null });

  // --- balance_after: presente / válido / inválido / ausente (em ORDEM DE ORIGEM) ---
  let present = 0, missing = 0, validChain = 0, invalidChain = 0;
  let prev = opening ?? null;
  const perLine: { seq: number; amount: number; raw: string; canon: string; prev: number | null; bal: number | null; delta: number | null; expected: number; diff: number | null; ev: string | null; chainOk: boolean | null }[] = [];
  for (let k = 0; k < N; k++) {
    const it = items[k];
    const bal = it.balance_after ?? null;
    if (bal == null) missing++; else present++;
    let delta: number | null = null, chainOk: boolean | null = null, diff: number | null = null;
    if (bal != null && prev != null) {
      delta = (cents(bal) - cents(prev)) / 100;
      chainOk = Math.abs(cents(delta)) === cents(it.amount);
      diff = (Math.abs(cents(delta)) - cents(it.amount)) / 100;
      if (chainOk) validChain++; else invalidChain++;
    }
    perLine.push({ seq: k, amount: it.amount, raw: dir[k].sourceDirectionRaw ?? it.type, canon: dir[k].type,
      prev, bal, delta, expected: it.amount, diff, ev: (dir[k].directionEvidence ?? null), chainOk });
    if (bal != null) prev = bal;
  }

  // --- PRIMEIRO conflito segundo o reconcile (ordem cronológica) ---
  const firstConflictIdx = rec.perItem.findIndex((s) => s === "CONFLICT");
  const fc = firstConflictIdx >= 0 ? perLine[firstConflictIdx] : null;
  const fcItem = firstConflictIdx >= 0 ? items[firstConflictIdx] : null;

  const out = {
    label, file: path,
    detected: N,
    opening_balance: opening,
    balance_after: { present, missing, valid_chain: validChain, invalid_chain: invalidChain },
    direction: { corrected: dres.corrected, invalid: dres.invalid, chainChecked: dres.chainChecked, chainPass: dres.chainPass, conflicts_raw_vs_canon: dres.conflicts.length },
    reconciliation: { pass: rec.pass, conflict: rec.conflict, not_available: rec.notAvailable, overall: rec.overall },
    first_conflict: fc ? {
      source_sequence: fc.seq,
      datetime: `${fcItem?.date ?? "?"}T${fcItem?.time ?? "??"}`,
      description: (fcItem?.description ?? "").slice(0, 50),
      amount: fc.amount,
      source_direction_raw: fc.raw,
      canonical_direction: fc.canon,
      previous_balance: fc.prev,
      balance_after: fc.bal,
      calculated_delta: fc.delta,
      expected_amount: fc.expected,
      difference: fc.diff,
      direction_evidence: fc.ev,
    } : null,
  };
  console.log("DIAG_JSON " + JSON.stringify(out));
  process.exit(0);
})().catch((e) => { console.error("DIAG_ERR", (e as Error).message); process.exit(1); });
