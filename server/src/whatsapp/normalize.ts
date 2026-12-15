// Normalização de texto vindo do WhatsApp (idêntico ao comportamento original).

/**
 * Marcas de tempo a remover de um título ("reunião amanhã às 14h" → "reunião").
 * Vive aqui, e não no parser, porque tanto o parser de compromissos quanto o de
 * tarefas precisam dela — e o parser é quem tasks.ts importa (evita ciclo).
 *
 * Usa lookaround em vez de \b: "ã"/"à" não são caracteres de palavra em regex
 * JS, então \bamanhã\b não casa e sobrava "amanhã às" no título. "depois de
 * amanhã" vem antes de "amanhã": a alternância casa a primeira que bater.
 */
export const TIME_WORDS =
  /(?<=^|\s)(depois de amanh[ãa]|amanh[ãa]|hoje|domingo|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|dia\s+\d{1,2}(?:\/\d{1,2})?|[àa]s\s+\d{1,2}(?:[:h]\d{0,2})?|\d{1,2}\s*[:h]\s*\d{2}|\d{1,2}\s*h\b)(?=\s|$|[,.!?])/gi;

export function normalize(input: string): string {
  if (!input) return "";
  let t = input.toLowerCase().trim();
  // Remove acentos (NFD + remoção de marcas diacríticas U+0300–U+036F).
  t = t.normalize("NFD").replace(/[̀-ͯ]/g, "");
  // Remove emojis e símbolos pictográficos comuns.
  t = t.replace(
    /[\u{1F300}-\u{1FAFF}\u{1F600}-\u{1F64F}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}]/gu,
    " ",
  );
  t = t.replace(/\s+/g, " ").trim();
  return t;
}

// Função monetária CANÔNICA (pt-BR). Fonte única — corrige TM-002 e unifica a
// semântica antes divergente entre normalize/budgets/corrections/installments.
// Regras:
//   - vírgula presente      => vírgula é decimal; pontos são separador de milhar.
//   - só ponto(s):
//       * mais de 1 ponto        => todos milhar  (1.234.567 -> 1234567)
//       * 1 ponto, 3 díg. após   => milhar         (1.500 / 10.000 -> 1500 / 10000)
//       * 1 ponto, 1-2 díg. após => decimal        (1.50 / 10.00 -> 1.50 / 10.00)
//   - "N mil"/"Nk" => N*1000.
export function parseAmount(raw: string): number | null {
  const milMatch = raw.match(/(\d+(?:[.,]\d+)?)\s*(mil|k)\b/i);
  if (milMatch) {
    const base = Number(milMatch[1].replace(",", "."));
    if (!isNaN(base)) return base * 1000;
  }
  const m = raw.match(/(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/);
  if (!m) return null;
  let s = m[1];
  if (s.includes(",")) {
    // Vírgula = decimal; qualquer ponto é milhar.
    s = s.replace(/\./g, "").replace(",", ".");
  } else if (s.includes(".")) {
    const parts = s.split(".");
    const lastLen = parts[parts.length - 1].length;
    if (parts.length > 2 || lastLen === 3) {
      s = s.replace(/\./g, ""); // separador de milhar (1.500 / 10.000 / 1.234.567)
    }
    // caso contrário: decimal com 1-2 casas (1.50 / 10.00) — mantém como está.
  }
  const n = Number(s);
  return isNaN(n) || n <= 0 ? null : n;
}
