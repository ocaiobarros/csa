// Regressão PERMANENTE do canonicalizer CAIXA-image (Incidente #3). PURO, sem Vision.
// Invariantes §34 A–F + casos reais (214004 bug de ordem, CREDITO JUROS reconstrução).
import { canonicalizeStatement, type CanonResult } from "../src/ai/canonicalize";
import type { StatementItem } from "../src/ai/client";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

// Constrói um StatementItem mínimo. amount/bal em REAIS. dir cru = type.
const mk = (type: "income" | "expense", amount: number, balance: number | null, date: string, time: string | null): StatementItem =>
  ({ type, amount, category: "Outros", description: "x", date, time, direction_evidence: "dc_suffix", balance_after: balance });

// Cadeia CORRETA (cronológica ASC), opening 1000. Timestamps distintos.
type Row = { dir: "income" | "expense"; amt: number; bal: number; date: string; time: string };
const CORRECT: Row[] = [
  { dir: "income", amt: 500, bal: 1500, date: "2026-03-01", time: "09:00:00" },
  { dir: "expense", amt: 200, bal: 1300, date: "2026-03-01", time: "10:00:00" },
  { dir: "income", amt: 50, bal: 1350, date: "2026-03-02", time: "11:00:00" },
  { dir: "expense", amt: 100, bal: 1250, date: "2026-03-02", time: "12:00:00" },
  { dir: "income", amt: 30, bal: 1280, date: "2026-03-03", time: "13:00:00" },
];
const OPENING = 1000;
const asItems = (rows: Row[]): StatementItem[] => rows.map((r) => mk(r.dir, r.amt, r.bal, r.date, r.time));
// "assinatura" canônica = ordem canônica de (dir, amountCents, balanceCanonicalCents)
const sig = (res: CanonResult) => res.nodes.map((x) => `${x.canonicalDirection}:${x.amountCents}:${x.balanceCanonicalCents}`).join("|");

// ---- §34.A: reversão física NÃO muda o canônico (ASC == DESC == embaralhado) ----
{
  const asc = canonicalizeStatement(asItems(CORRECT), OPENING);
  const desc = canonicalizeStatement(asItems([...CORRECT].reverse()), OPENING);
  const shuffled = canonicalizeStatement(asItems([CORRECT[2], CORRECT[0], CORRECT[4], CORRECT[1], CORRECT[3]]), OPENING);
  check(asc.reconciliation.overall === "PASS", "§34A: cadeia correta reconcilia PASS");
  check(sig(asc) === sig(desc), "§34A: ASC == DESC (CANONICAL_VARIATIONS=0)");
  check(sig(asc) === sig(shuffled), "§34A: ASC == embaralhado (CANONICAL_VARIATIONS=0)");
  check(desc.orientation === "DESC" && asc.orientation === "ASC", "§34A: orientação detectada explicitamente");
}

// ---- §34.B: 1 balance_after isolado errado, reconstruível → canônico inalterado ----
{
  const good = asItems(CORRECT);
  const corrupt = asItems(CORRECT); corrupt[2].balance_after = 9999; // saldo do meio ERRADO (era 1350)
  const rGood = canonicalizeStatement(good, OPENING);
  const rBad = canonicalizeStatement(corrupt, OPENING);
  check(rBad.reconciliation.overall === "PASS", "§34B: saldo isolado errado → ainda PASS (reconstruído)");
  check(rBad.resolution.reconstructedBalances === 1, "§34B: exatamente 1 saldo reconstruído");
  check(sig(rGood) === sig(rBad), "§34B: canônico idêntico ao correto (valor verdadeiro recuperado)");
  const node = rBad.nodes.find((x) => x.amountCents === 5000)!;
  check(node.balanceRawCents === 999900 && node.balanceCanonicalCents === 135000, "§34B: preserva raw (9999) e reconstrói canonical (1350)");
}

// ---- §34.C: 2 saldos ambíguos → NÃO resolve → REVIEW (fail-closed) ----
{
  const corrupt = asItems(CORRECT);
  corrupt[2].balance_after = 9999; corrupt[3].balance_after = 8888; // dois adjacentes errados
  const r = canonicalizeStatement(corrupt, OPENING);
  check(r.reconciliation.overall === "CONFLICT", "§34C: dois saldos ambíguos → CONFLICT (não inventa)");
  check(r.resolution.reconstructedBalances === 0, "§34C: 0 reconstruções (sem solução única)");
}

// ---- §34.D: raw D/C errado + cadeia inequívoca → direção canônica correta → PASS ----
{
  const corrupt = asItems(CORRECT);
  corrupt[1].type = "income"; // era expense (-200); saldo 1300 continua CERTO
  const r = canonicalizeStatement(corrupt, OPENING);
  check(r.reconciliation.overall === "PASS", "§34D: D/C errado + saldo certo → PASS");
  check(r.resolution.canonicalDirectionCorrections === 1, "§34D: 1 direção corrigida pela cadeia");
  const node = r.nodes.find((x) => x.amountCents === 20000)!;
  check(node.canonicalDirection === "expense" && node.directionAuditConflict === true, "§34D: canonical=expense, audit conflict registrado");
  check(node.directionEvidence === "chain_derived_direction", "§34D: evidência = chain_derived_direction");
}

// ---- §34.E: amount errado sem evidência suficiente → REVIEW ----
{
  const corrupt = asItems(CORRECT);
  corrupt[2].amount = 55; // era 50; saldo 1350 não bate com 55 em nenhuma direção
  const r = canonicalizeStatement(corrupt, OPENING);
  check(r.reconciliation.overall === "CONFLICT", "§34E: amount errado → CONFLICT (nunca mexe em amount)");
  check(r.resolution.reconstructedBalances === 0, "§34E: 0 reconstruções");
}

// ---- §34.F: opening (checkpoint) errado isolado + cadeia coerente → suspeito, sem corrupção ----
{
  const good = asItems(CORRECT);
  const rWrongOpen = canonicalizeStatement(good, 0); // opening ERRADO (0 em vez de 1000)
  check(rWrongOpen.reconciliation.overall === "PASS", "§34F: opening errado + cadeia coerente → PASS");
  const cp = rWrongOpen.checkpoints.find((c) => c.type === "OPENING_BALANCE")!;
  check(cp.state === "DERIVED" && cp.valueCents === 100000, "§34F: opening marcado DERIVED e derivado = 1000 (não corrompe cadeia)");
  check(sig(rWrongOpen) === sig(canonicalizeStatement(good, OPENING)), "§34F: canônico idêntico ao com opening correto");
}

// ---- CASO 214004 (bug de ordem): Vision perfeita em doc DESC → 0 correções indevidas ----
{
  // doc DESC (newest first), tudo correto. Antes: correctDirectionsFromBalance em ordem
  // de array invertia direção válida. Agora: 0 correções, PASS.
  const descItems = asItems([...CORRECT].reverse());
  const r = canonicalizeStatement(descItems, OPENING);
  check(r.reconciliation.overall === "PASS", "214004: doc DESC correto → PASS");
  check(r.resolution.canonicalDirectionCorrections === 0, "214004: ZERO alterações indevidas de direção (bug de ordem sanado)");
}

// ---- CASO CREDITO JUROS (§17): saldo isolado minúsculo errado, reconstruível ----
{
  // opening 15460.19; +0.31 juros (Vision leu bal 15460.81 CERTO? não — simula bal errado)
  const rows: Row[] = [
    { dir: "income", amt: 0.31, bal: 15460.50, date: "2026-06-06", time: "03:41:00" }, // saldo certo p/ ancorar
    { dir: "income", amt: 0.23, bal: 999.99, date: "2026-06-06", time: "03:41:34" },    // JUROS: saldo raw ERRADO
    { dir: "income", amt: 0.08, bal: 15460.81, date: "2026-06-06", time: "03:41:35" },  // saldo certo à frente
  ];
  const r = canonicalizeStatement(asItems(rows), 15460.19);
  check(r.reconciliation.overall === "PASS", "JUROS: saldo isolado errado entre vizinhos coerentes → PASS");
  check(r.resolution.reconstructedBalances === 1, "JUROS: 1 saldo reconstruído (0.23 → bal 15460.73)");
  const j = r.nodes.find((x) => x.amountCents === 23)!;
  check(j.balanceCanonicalCents === 1546073 && j.balanceRawCents === 99999, "JUROS: canonical=15460.73, raw preservado=999.99");
}

// ---- §33: canonicalize é PURO/determinístico → serial == concorrente ----
{
  const input = () => asItems([...CORRECT].reverse()); // DESC
  const serial = [canonicalizeStatement(input(), OPENING), canonicalizeStatement(input(), OPENING), canonicalizeStatement(input(), OPENING)];
  check(sig(serial[0]) === sig(serial[1]) && sig(serial[1]) === sig(serial[2]), "§33: 3 execuções seriais idênticas (determinístico)");
  // "concorrente" (intercalado com outros inputs) não altera resultado — sem estado compartilhado
  const other = canonicalizeStatement(asItems(CORRECT), 5000);
  const again = canonicalizeStatement(input(), OPENING);
  check(sig(again) === sig(serial[0]), "§33: intercalar outro doc NÃO contamina (STATUS/CANONICAL variations=0)");
  check(other.reconciliation.overall === "CONFLICT" || other.reconciliation.overall === "PASS", "§33: doc intercalado processado isoladamente");
}

// ---- §18: saldo GROSSEIRAMENTE errado, não isolável (dois elos + vizinho ruim) → REVIEW ----
{
  const corrupt = asItems(CORRECT);
  corrupt[2].balance_after = 999999; corrupt[3].balance_after = 12345; // saldos grosseiros adjacentes
  const r = canonicalizeStatement(corrupt, OPENING);
  check(r.reconciliation.overall === "CONFLICT", "§18: saldo grosseiro não isolável → REVIEW (não força)");
}

if (failed) { console.error(`\n${failed} teste(s) do CANONICALIZER FALHARAM`); process.exit(1); }
console.log("\nCANONICALIZER CAIXA-image (§34 A–F + 214004 + JUROS): TODOS PASSARAM");
