// Lógica PURA de direção (entrada/saída) — sem dependências (nem config/DB), pra
// ser testável isoladamente. A autoridade é o MARCADOR estrutural do extrato.

/**
 * Direção a partir do MARCADOR estrutural — a autoridade. O sufixo/sinal
 * ('D'/'-' = saída, 'C'/'+' = entrada) SEMPRE vence a interpretação da IA (que
 * inverte débito de PIX pra pessoa em "recebido"). Sem marcador, usa o fallback.
 * Coberta por teste de regressão (casos R$1.197,00 e R$2.587,80).
 */
export function directionFromMarker(
  dc: string | null | undefined,
  fallback: "income" | "expense",
  fallbackEvidence: string | null = null,
): { type: "income" | "expense"; evidence: string | null } {
  const m = (dc ?? "").trim().toUpperCase();
  if (m === "D" || m === "-" || m === "−") return { type: "expense", evidence: m === "D" ? "dc_suffix" : "signed_amount" };
  if (m === "C" || m === "+") return { type: "income", evidence: m === "C" ? "dc_suffix" : "signed_amount" };
  return { type: fallback, evidence: fallbackEvidence };
}
