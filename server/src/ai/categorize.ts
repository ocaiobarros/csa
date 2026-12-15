// CLASSIFICAÇÃO DETERMINÍSTICA de lançamentos (Fase 1). Regras > adivinhação; a IA NÃO
// decide categoria/classe. Devolve categoria + confiança + fonte + CLASSE DE MOVIMENTO.
// Travas:
//   • merchant/keyword específico com evidência suficiente → alta confiança → auto (§1);
//   • PIX de pessoa física (sem merchant, sem ser conta própria) → "PIX / Transferência",
//     needs_review — nunca confirma como gasto/receita (§2);
//   • movement_class distingue expense | income | transfer | needs_review (§3);
//   • transfer SÓ automático com evidência FORTE de conta própria (nome do titular nos
//     dois lados do PIX). Sem prova → needs_review (§5);
//   • sem match → needs_review (Outros nunca é descarte silencioso).
import { normalize } from "../whatsapp/normalize";
import { CATEGORY_KEYWORDS } from "./categoryRules";

export type CategorySource = "auto_rule" | "user_rule" | "manual" | "legacy_import";
export type CategoryStatus = "legacy" | "auto" | "needs_review" | "confirmed";
export type MovementClass = "expense" | "income" | "transfer" | "needs_review" | "legacy";

export interface Classification {
  category: string;
  normalized: string;
  confidence: number;             // 0..1
  source: CategorySource;
  status: CategoryStatus;
  movementClass: MovementClass;
  matchedRule: string | null;     // auditoria: o que casou
}

export interface UserRule {
  pattern: string;              // normalizado (contains)
  category: string;
  movementClass: MovementClass;
}
export interface ClassifyOptions {
  /** Nome COMPLETO do titular — usado p/ detectar PIX/transferência para conta própria. */
  ownerName?: string | null;
  /** Regras do usuário (precedência sobre as globais). Aprendidas na UI de revisão. */
  userRules?: UserRule[];
}

// Casamento por categoria. Keys CURTAS (< 5 letras, ex.: "bar", "gas", "uber",
// "99") exigem PALAVRA INTEIRA — evita falso-positivo (bar≠barbearia). Keys longas
// (≥ 5 letras, ex.: "conven", "restaur", "atacad", "farmac") casam por PREFIXO de
// palavra (stem) — assim abreviações reais dos extratos entram ("CONVEN" →
// conveniência → Alimentação; "ATACADAO 031" → Compras/Alimentação), reduzindo o
// que sobra para revisão manual. Distintivas o bastante para ser seguro.
const STEM_MIN = 5;
const SPECIFIC = CATEGORY_KEYWORDS
  .filter((c) => !(c.name === "PIX" && c.keys.length === 1 && c.keys[0] === "pix"))
  .map((c) => {
    const isShort = (k: string) => k.replace(/\s+/g, "").length < STEM_MIN;
    const shortKeys = c.keys.filter(isShort).map(esc);
    const stemKeys = c.keys.filter((k) => !isShort(k)).map(esc);
    const parts: string[] = [];
    if (shortKeys.length) parts.push(`(?:${shortKeys.join("|")})(?![a-z0-9])`); // palavra inteira
    if (stemKeys.length) parts.push(`(?:${stemKeys.join("|")})`);               // prefixo (stem)
    return { name: c.name, re: new RegExp(`(?:^|[^a-z0-9])(?:${parts.join("|")})`, "i") };
  });

function esc(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

const HAS_PIX = /(?:^|[^a-z])pix(?![a-z])/i;

// Processadores de pagamento / gateways comuns no BR — quando o favorecido é um
// intermediário, o gasto real é desconhecido (pode ser qualquer coisa) → revisão
// com motivo específico, não "pessoa".
const PAYMENT_PROCESSOR = /globalpower|ebanx|kirvano|cloud\s*payments|pagame|braza\s*bank|rendimentopay|ms\s*cap|prime\s*performance|bytedance|shpp|nic\.?\s*br|client\s*co|dock|zoop|pagseguro|mercadopago|pagar\s*me|stone|cielo|getnet|adyen/i;

/** §3 Motivo de um PIX/lançamento estar em revisão — legível para o usuário. */
export type ReviewReason = "payment_processor" | "person_no_context" | "unknown_merchant" | "no_evidence" | null;
export function reviewReason(description: string): ReviewReason {
  const norm = normalize(description || "");
  if (!norm) return "no_evidence";
  if (PAYMENT_PROCESSOR.test(norm)) return "payment_processor";
  if (HAS_PIX.test(norm)) return "person_no_context";  // PIX sem merchant conhecido = pessoa/sem contexto
  return "unknown_merchant";                             // texto presente mas nenhuma regra casou
}

/** Evidência FORTE de conta própria: o nome do titular (2 primeiros tokens ≥3 letras)
 *  aparece na descrição — ex.: "PIX ENVIADO Caio Barros Figuei..." para o titular
 *  "Caio Barros Figueiredo". Robusto a truncamento do OCR (usa prefixos de token). */
function isOwnAccountTransfer(normDesc: string, ownerName?: string | null): boolean {
  if (!ownerName) return false;
  const tokens = normalize(ownerName).split(/\s+/).filter((t) => t.length >= 3);
  if (tokens.length < 2) return false;
  const first2 = tokens.slice(0, 2);
  // exige os 2 primeiros tokens do nome presentes como prefixo de palavra (anti-falso-positivo)
  return first2.every((tok) => new RegExp(`(?:^|[^a-z0-9])${esc(tok)}`, "i").test(normDesc));
}

/**
 * Classifica um lançamento. Determinístico e puro.
 */
export function classify(description: string, type: "income" | "expense", opts: ClassifyOptions = {}): Classification {
  const norm = normalize(description || "");

  // -1) REGRA DO USUÁRIO (precedência máxima — é escolha humana explícita).
  for (const r of opts.userRules ?? []) {
    if (r.pattern && norm.includes(r.pattern)) {
      return { category: r.category, normalized: norm, confidence: 1.0, source: "user_rule", status: "confirmed", movementClass: r.movementClass, matchedRule: `user:${r.pattern}` };
    }
  }

  // 0) TRANSFERÊNCIA entre contas próprias (evidência forte: nome do titular).
  if (isOwnAccountTransfer(norm, opts.ownerName)) {
    return { category: "Transferência", normalized: norm, confidence: 0.95, source: "auto_rule", status: "auto", movementClass: "transfer", matchedRule: "own_account_name" };
  }

  // 1) merchant/keyword ESPECÍFICO → alta confiança, aplica como consumo/receita real.
  for (const m of SPECIFIC) {
    if (m.re.test(norm)) {
      return { category: m.name, normalized: norm, confidence: 0.9, source: "auto_rule", status: "auto", movementClass: type, matchedRule: m.name };
    }
  }

  // 2) só "PIX" a pessoa/genérico (sem merchant, sem ser conta própria) → revisão.
  if (HAS_PIX.test(norm)) {
    return { category: "PIX / Transferência", normalized: norm, confidence: 0.5, source: "auto_rule", status: "needs_review", movementClass: "needs_review", matchedRule: "pix_generic" };
  }

  // 3) nada casou → revisão (Outros só rótulo provisório, nunca descarte silencioso).
  return { category: "Outros", normalized: norm, confidence: 0.0, source: "auto_rule", status: "needs_review", movementClass: "needs_review", matchedRule: null };
}
