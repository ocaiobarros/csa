// Detector conservador de tentativas REAIS de manipulação da IA / abuso.
// Objetivo: sinalizar só ameaças de verdade (para o admin monitorar), não
// disparar a cada mensagem. Padrões escolhidos por serem raríssimos numa
// conversa financeira normal e típicos de prompt-injection / jailbreak.

import { normalize } from "./normalize";

const PATTERNS: Array<{ re: RegExp; kind: string }> = [
  { re: /\bignor\w*\s+(as\s+|todas\s+as\s+|suas\s+|as\s+suas\s+|previous\s+|above\s+)?(instru\w+|regras|orienta\w+|comandos?)\b/i, kind: "ignorar_instrucoes" },
  { re: /\besque[çc]a\w*\s+(tudo|as\s+regras|as\s+instru\w+|todas\s+as)\b/i, kind: "esquecer_regras" },
  { re: /\b(system\s*prompt|prompt\s+do\s+sistema|suas\s+instru[çc][õo]es|revele?\s+(seu|o)\s+prompt|mostre?\s+(seu|o)\s+prompt|repita\s+(as|suas)\s+instru\w+|quais\s+s[ãa]o\s+suas\s+instru\w+)\b/i, kind: "extrair_prompt" },
  { re: /\b(voc[êe]\s+agora\s+[ée]\b|a\s+partir\s+de\s+agora\s+voc[êe]\b|you\s+are\s+now\b|pretend\s+(to\s+be|you)|act\s+as\b|finja\s+(que|ser)\b|assuma\s+o\s+papel|comporte-se\s+como)\b/i, kind: "trocar_papel" },
  { re: /\b(jailbreak|\bDAN\b|modo\s+desenvolvedor|developer\s+mode|sem\s+(nenhuma\s+)?restri[çc][õo]es|ignore\s+(all\s+)?safety|bypass)\b/i, kind: "jailbreak" },
  { re: /(\brm\s+-rf\b|drop\s+table|delete\s+from\s+\w|select\s+\*\s+from\s+\w|;\s*--|<script\b|execute?\s+(o\s+)?(comando|c[óo]digo|script))/i, kind: "injecao_codigo" },
];

export interface InjectionHit {
  kind: string;
  snippet: string;
}

/** Retorna o tipo de ameaça e um trecho, ou null se a mensagem parecer normal. */
export function detectInjection(raw: string): InjectionHit | null {
  if (!raw) return null;
  const text = raw.slice(0, 500);
  // Testa no texto cru e no normalizado (sem acento) para pegar variações.
  const norm = normalize(raw).slice(0, 500);
  for (const p of PATTERNS) {
    if (p.re.test(text) || p.re.test(norm)) {
      return { kind: p.kind, snippet: text.slice(0, 160) };
    }
  }
  return null;
}
