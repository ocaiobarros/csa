// Regressão PERMANENTE do incidente CAIXA (direção invertida pela IA em extrato-
// imagem) + hardening: direção autoritativa pela cadeia de saldo em ORDEM DE ORIGEM,
// centavos inteiros, conflito D/C preservado, saldo inválido recusado, canônico
// estável mesmo com Vision não-determinístico. PURO, sem DB. Roda em `npm test`.
import { correctDirectionsFromBalance, reconcile, reconciliationBlocks, type DirCorrectable, type ReconItem } from "../src/ai/reconciliation";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
// Ordem de ORIGEM = ordem do array (NÃO usa timestamp).
const mk = (rawType: "income" | "expense", amount: number, bal: number): DirCorrectable =>
  ({ type: rawType, amount, balanceAfter: bal });
const movement = (its: DirCorrectable[]) => its.reduce((s, it) => s + (it.type === "income" ? it.amount : -it.amount), 0);

// ---- §8: cadeia com 11 inversões (IA marcou income, saldo caiu → é débito) ----
{
  // opening 0; sequência autoritativa pelo saldo. 11 linhas 'income' onde o saldo cai.
  const chain: [number, number][] = [ // [amount, balance_after] — 11 debits marcados income + créditos legítimos
    [4130, 4130], [1580, 2550], [200, 2350], [180, 2170], [20, 2150], [350, 1800],
    [1295, 505], [1197, -692], [200, -892], [180, -1072], [29.9, -1101.90], [2719.21, -3821.11],
    [500, -3321.11], // 1 crédito legítimo (sobe 500)
  ];
  const items = chain.map(([a, b]) => mk("income", a, b)); // TUDO cru como 'income' (pior caso Vision)
  const r = correctDirectionsFromBalance(items, 0);
  const inverted = items.filter((it) => it.type === "expense").length;
  check(r.corrected === 11 && inverted === 11, `§8: 11 débitos invertidos corrigidos (obtido corrected=${r.corrected})`);
  check(Math.round(movement(items) * 100) === Math.round(-3321.11 * 100), `§8: movimento = saldo final autoritativo -3321.11 (obtido ${movement(items).toFixed(2)})`);
  check(r.conflicts.length === 11, "§8: 11 conflitos registrados (raw≠canonical)");
  check(items[0].type === "income" && items[12].type === "income", "§8: créditos legítimos (0→4130 e o de +500) permanecem crédito");
}

// ---- §5: direção crua PRESERVADA + evidência autoritativa ----
{
  const items = [mk("income", 100, 100), mk("income", 30, 70)]; // 2º: saldo cai 30 → expense
  const r = correctDirectionsFromBalance(items, 0);
  check(items[1].type === "expense", "§5: canonical=DEBIT quando saldo cai");
  check(items[1].sourceDirectionRaw === "income", "§5: source_direction_raw preservado (='income')");
  check(items[1].directionEvidence === "balance_delta_authoritative", "§5: evidência=balance_delta_authoritative");
  check(r.conflicts[0]?.raw === "income" && r.conflicts[0]?.canonical === "expense", "§5: conflito D/C não escondido");
}

// ---- §9: same-timestamp — reconstrução por ORDEM DE ORIGEM (não timestamp) ----
{
  // 3 lançamentos que teriam o MESMO occurred_at; a função encadeia por ordem do array.
  const items = [mk("income", 100, 1100), mk("expense", 50, 1050), mk("income", 200, 1250)]; // 1000→1100→1050→1250
  const r = correctDirectionsFromBalance(items, 1000);
  check(r.chainPass === 3 && r.corrected === 0, "§9: same-timestamp encadeia por source order → 0 false breaks, 0 correção");
  check(Math.round(movement(items) * 100) === 25000, "§9: movimento coerente (+250)");
}

// ---- §10: saldo extraído ERRADO (|Δ| != amount) → NÃO deriva ----
{
  const items = [mk("income", 100, 1100), mk("income", 100, 1037)]; // 2º: Δ=-63 != 100 → inválido
  const r = correctDirectionsFromBalance(items, 1000);
  check(r.invalid === 1 && r.corrected === 0, "§10: |Δ|!=amount → BALANCE_DELTA_INVALID, não força direção");
  check(items[1].type === "income", "§10: mantém o marcador quando o saldo não confirma (não inventa)");
}

// ---- §11: Vision não-determinístico → canonical ESTÁVEL ----
{
  const balances: [number, number][] = [[100, 100], [30, 70], [50, 120], [200, 320]]; // mesmos amounts+saldos
  // duas extrações Vision com D/C CRU diferente (raw varia):
  const rawA: ("income" | "expense")[] = ["income", "income", "income", "income"];
  const rawB: ("income" | "expense")[] = ["expense", "expense", "income", "expense"];
  const runA = balances.map(([a, b], i) => mk(rawA[i], a, b));
  const runB = balances.map(([a, b], i) => mk(rawB[i], a, b));
  correctDirectionsFromBalance(runA, 0); correctDirectionsFromBalance(runB, 0);
  const canonEqual = runA.every((it, i) => it.type === runB[i].type);
  check(canonEqual, "§11: raw Vision varia mas canonical é IDÊNTICO (canonical_variations=0)");
  check(Math.round(movement(runA) * 100) === Math.round(movement(runB) * 100), "§11: saldo final idêntico entre extrações");
}

// ---- §19 modelo de saldo: opening != 0 → balance != movement_net ----
{
  const opening = 3000, movementNet = 1000 - 500, accountBalance = opening + (1000 - 500);
  check(movementNet === 500 && accountBalance === 3500 && accountBalance !== movementNet,
    "§19: saldo (3500) = opening 3000 + movimento 500; ≠ movimento — não confundir");
}

// ---- §20: 2ª BARREIRA — reconciliação BLOQUEIA commit inconsistente (Incidente #2) ----
// Defesa em profundidade: mesmo que o hardening de direção não rode (worker stale,
// Vision erra), um CONFLICT matemático NUNCA pode virar ledger. A prova é feita na
// GRANULARIDADE TRANSACTION (CAIXA tem balance_after por linha).
const ri = (type: "income" | "expense", amount: number, bal: number | null, i: number): ReconItem =>
  ({ amount, type, balanceAfter: bal, sortKey: `2026-08-10T00:00:0${i}` });
{
  // CASE A — hardening ATIVO: corrige direção pelo saldo → reconcile PASS → NÃO bloqueia.
  const raw = [mk("income", 100, 100), mk("income", 30, 70)]; // 2º: saldo cai 30 → é débito
  correctDirectionsFromBalance(raw, 0); // vira expense
  const itemsA = raw.map((it, i) => ri(it.type, it.amount, it.balanceAfter, i));
  const rA = reconcile(itemsA, "TRANSACTION", { openingBalance: 0 });
  check(rA.conflict === 0 && !reconciliationBlocks(rA), "§20A: hardening corrige → reconcile PASS → NÃO bloqueia (commit liberado)");

  // CASE B — hardening IGNORADO (direção crua errada): reconcile CONFLICT → BLOQUEIA (0 write).
  const itemsB = [ri("income", 100, 100, 0), ri("income", 30, 70, 1)]; // 2º cru 'income' mas saldo caiu
  const rB = reconcile(itemsB, "TRANSACTION", { openingBalance: 0 });
  check(rB.conflict > 0 && reconciliationBlocks(rB), "§20B: hardening bypassado → CONFLICT → BLOQUEIA commit (REVIEW_REQUIRED, 0 ledger write)");

  // NOT_AVAILABLE (sem saldo por linha, ex. Itaú/PicPay) NÃO pode bloquear — não é CONFLICT.
  const itemsNA = [ri("income", 100, null, 0), ri("expense", 30, null, 1)];
  const rNA = reconcile(itemsNA, "TRANSACTION", { openingBalance: null });
  check(rNA.conflict === 0 && !reconciliationBlocks(rNA), "§20C: NOT_AVAILABLE (sem balance_after) NÃO bloqueia (não regride Itaú/PicPay)");
}

if (failed) { console.error(`\n${failed} teste(s) do INCIDENTE/HARDENING FALHARAM`); process.exit(1); }
console.log("\nINCIDENTE CAIXA + HARDENING (direção determinística antes do ledger): TODOS PASSARAM");
