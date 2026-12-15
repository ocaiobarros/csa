// Regressão PURA da WAVE 2 (sem DB): state machine de import_jobs, classificação de
// retry, backoff limitado e o registry de métricas. Roda em `npm test`.
import {
  IMPORT_STATES, TERMINAL_STATES, canTransition, isTerminal, classifyError,
  terminalFor, backoffSeconds, TRANSITIONS,
} from "../src/ingest/jobState";
import { metrics } from "../src/lib/metrics";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

// ---- State machine: transições válidas/ inválidas ----
check(canTransition("QUEUED", "EXTRACTING"), "sm: QUEUED→EXTRACTING válido");
check(canTransition("COMMITTING", "COMPLETED"), "sm: COMMITTING→COMPLETED válido");
check(canTransition("EXTRACTING", "REVIEW_REQUIRED"), "sm: EXTRACTING→REVIEW_REQUIRED válido (fail-closed)");
check(canTransition("EXTRACTING", "QUEUED"), "sm: EXTRACTING→QUEUED válido (requeue transitório)");
check(!canTransition("QUEUED", "COMPLETED"), "sm: QUEUED→COMPLETED INVÁLIDO (pula etapas)");
check(!canTransition("RECEIVED", "EXTRACTING"), "sm: RECEIVED→EXTRACTING inválido");

// ---- Estados terminais nunca voltam a processar (§5) ----
for (const t of TERMINAL_STATES) {
  check(isTerminal(t), `sm: ${t} é terminal`);
  check(TRANSITIONS[t].length === 0, `sm: ${t} não tem transição de saída (terminal absoluto)`);
}
check(IMPORT_STATES.length === 11, `sm: 11 estados definidos (obtido ${IMPORT_STATES.length})`);

// ---- Classificação de erro (§32) ----
check(classifyError({ code: "ECONNREFUSED" }) === "TRANSIENT", "retry: ECONNREFUSED → TRANSIENT");
check(classifyError(new Error("Connection terminated unexpectedly")) === "TRANSIENT", "retry: conexão perdida → TRANSIENT");
check(classifyError(new Error("deadlock detected")) === "TRANSIENT", "retry: deadlock → TRANSIENT");
check(classifyError({ code: "UNKNOWN_LAYOUT" }) === "REVIEW", "retry: UNKNOWN_LAYOUT → REVIEW");
check(classifyError({ code: "UNCERTIFIED_LAYOUT" }) === "REVIEW", "retry: UNCERTIFIED_LAYOUT → REVIEW");
check(classifyError({ code: "EXTRACTION_EMPTY" }) === "REVIEW", "retry: EXTRACTION_EMPTY → REVIEW");
check(classifyError(new Error("invalid PDF structure")) === "DETERMINISTIC", "retry: erro estável → DETERMINISTIC");
check(terminalFor("REVIEW") === "REVIEW_REQUIRED", "retry: REVIEW → REVIEW_REQUIRED");
check(terminalFor("DETERMINISTIC") === "FAILED", "retry: DETERMINISTIC → FAILED");
check(terminalFor("TRANSIENT") === "FAILED", "retry: TRANSIENT esgotado → FAILED");

// ---- Backoff limitado, monotônico, nunca infinito (§33) ----
const bo = [0, 1, 2, 3, 4, 5, 99].map(backoffSeconds);
check(bo.every((s) => s >= 2 && s <= 300), "backoff: dentro de [2s, 300s]");
check(backoffSeconds(99) === 300, "backoff: satura em 300s (nunca cresce infinito)");
check(bo[0] <= bo[1] && bo[1] <= bo[2] && bo[2] <= bo[3], "backoff: monotônico");

// ---- Métricas: histograma p50/p95/p99 + labels de baixa cardinalidade (§42) ----
for (let i = 1; i <= 100; i++) metrics.observe("t_test_ms", i, { class: "FAST" });
const snap = metrics.snapshot() as { histograms: Record<string, { p50: number; p95: number; p99: number; count: number }> };
const h = snap.histograms["t_test_ms{class=FAST}"];
check(!!h && h.count === 100, "métricas: histograma registrou 100 amostras");
check(h.p50 >= 45 && h.p50 <= 55, `métricas: p50 ~50 (obtido ${h?.p50})`);
check(h.p95 >= 90 && h.p99 >= 95, `métricas: p95/p99 altos (obtido ${h?.p95}/${h?.p99})`);
// Label proibido (user_id) é descartado — não vira cardinalidade.
metrics.counter("t_forbidden", 1, { user_id: "abc-123", class: "FAST" });
const snap2 = metrics.snapshot() as { counters: Record<string, number> };
check(Object.keys(snap2.counters).some((k) => k.includes("t_forbidden") && !k.includes("user_id")), "métricas: label proibido (user_id) descartado");

if (failed) { console.error(`\n${failed} teste(s) WAVE2 FALHARAM ❌`); process.exit(1); }
console.log("\nWAVE 2 (state machine + retry + métricas): TODOS PASSARAM ✅");
