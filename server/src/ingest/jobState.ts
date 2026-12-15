// State machine do import_job — PURA, sem I/O (testável isoladamente).
// Estado autoritativo vive no Postgres (import_jobs); aqui só as REGRAS: quais
// transições são válidas e como classificar um erro para decidir retry vs terminal.

export const IMPORT_STATES = [
  "RECEIVED",     // request chegou
  "STORED",       // documento persistido (bytes + linha documents)
  "QUEUED",       // enfileirado, aguardando worker
  "EXTRACTING",   // worker: extração de texto/visão
  "PARSING",      // worker: parser determinístico
  "VALIDATING",   // worker: validação estrutural
  "RECONCILING",  // worker: reconciliação por saldo
  "COMMITTING",   // worker: gravando no ledger (via gate)
  "COMPLETED",    // terminal: lançamentos gravados
  "REVIEW_REQUIRED", // terminal: fail-closed (unknown/uncertified/empty/mismatch)
  "FAILED",       // terminal: erro determinístico ou esgotou retries
] as const;

export type ImportState = (typeof IMPORT_STATES)[number];

export const TERMINAL_STATES: readonly ImportState[] = ["COMPLETED", "REVIEW_REQUIRED", "FAILED"];

// Transições válidas. Um estado terminal NUNCA volta para processamento (§5).
// Requeue (erro transitório) volta o job para QUEUED antes de reprocessar.
export const TRANSITIONS: Record<ImportState, readonly ImportState[]> = {
  RECEIVED: ["STORED", "FAILED"],
  STORED: ["QUEUED", "FAILED"],
  QUEUED: ["EXTRACTING", "FAILED"],
  EXTRACTING: ["PARSING", "QUEUED", "REVIEW_REQUIRED", "FAILED"],
  PARSING: ["VALIDATING", "QUEUED", "REVIEW_REQUIRED", "FAILED"],
  VALIDATING: ["RECONCILING", "QUEUED", "REVIEW_REQUIRED", "FAILED"],
  RECONCILING: ["COMMITTING", "QUEUED", "REVIEW_REQUIRED", "FAILED"],
  COMMITTING: ["COMPLETED", "QUEUED", "REVIEW_REQUIRED", "FAILED"],
  COMPLETED: [],
  REVIEW_REQUIRED: [],
  FAILED: [],
};

export function isTerminal(s: ImportState): boolean {
  return TERMINAL_STATES.includes(s);
}

export function canTransition(from: ImportState, to: ImportState): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

// ---------- Classificação de erro para política de retry (§32) ----------
export type RetryClass =
  | "TRANSIENT"      // temporário → retry com backoff (DB caiu, timeout de rede/IA)
  | "DETERMINISTIC"  // erro estável → FAILED (PDF inválido, corrupção)
  | "REVIEW";        // fail-closed → REVIEW_REQUIRED (unknown/uncertified/empty/mismatch)

/** Códigos de negócio que já indicam revisão (não são "erro", são fail-closed). */
export const REVIEW_CODES = new Set(["UNKNOWN_LAYOUT", "UNCERTIFIED_LAYOUT", "EXTRACTION_EMPTY", "STRUCTURAL_MISMATCH"]);

/** Classifica um erro/código em uma política de retry. Conservador: o que não for
 *  claramente transitório e não for REVIEW conhecido vira DETERMINISTIC (não fica
 *  em retry eterno). */
export function classifyError(err: unknown): RetryClass {
  const code = (err as { code?: string })?.code;
  if (code && REVIEW_CODES.has(code)) return "REVIEW";
  const msg = ((err as Error)?.message || String(err) || "").toLowerCase();
  // Transitórios típicos: conexão/So recusada, timeout, indisponibilidade momentânea.
  if (/econnrefused|etimedout|econnreset|timeout|too many connections|connection terminated|server closed|deadlock|could not serialize|503|429|temporarily|unavailable|socket hang up/.test(msg))
    return "TRANSIENT";
  if (code && ["ECONNREFUSED", "ETIMEDOUT", "ECONNRESET", "EPIPE", "57P01", "40001", "40P01", "08006", "08003"].includes(code))
    return "TRANSIENT";
  return "DETERMINISTIC";
}

/** Estado terminal correspondente a uma classe de falha esgotada/definitiva. */
export function terminalFor(cls: RetryClass): ImportState {
  return cls === "REVIEW" ? "REVIEW_REQUIRED" : "FAILED";
}

/** Backoff (segundos) por tentativa — limitado, nunca infinito (§33). */
export function backoffSeconds(attempt: number): number {
  return [2, 5, 15, 60, 300][Math.min(Math.max(attempt, 0), 4)];
}
