// GATE DE CERTIFICAÇÃO no caminho de escrita financeira. Puro e sem I/O — a
// decisão de gravar (ou não) no ledger passa OBRIGATORIAMENTE por aqui.
//
// Regra absoluta (WAVE 1 §21–§25): só grava lançamento no ledger quando o layout
// foi CERTIFICADO contra documento real. Layout desconhecido, não-certificado ou
// extração vazia → ZERO gravações → revisão manual. Fail-closed por construção.

import { LayoutId, isCertifiedForProduction } from "./adapters";

export type GateReason = "UNKNOWN_LAYOUT" | "UNCERTIFIED_LAYOUT" | "EXTRACTION_EMPTY";
export type GateDecision = { allow: true } | { allow: false; reason: GateReason };

/**
 * Decide se um lote extraído pode ser gravado no ledger.
 *  - layoutId null (não reconhecido)        → UNKNOWN_LAYOUT (0 writes)
 *  - layout reconhecido mas não certificado → UNCERTIFIED_LAYOUT (0 writes)
 *  - certificado porém 0 lançamentos        → EXTRACTION_EMPTY (0 writes)
 *  - certificado e ≥1 lançamento            → allow
 */
export function ledgerWriteGate(layoutId: LayoutId | null, itemCount: number): GateDecision {
  if (!layoutId || layoutId === "unknown_layout") return { allow: false, reason: "UNKNOWN_LAYOUT" };
  if (!isCertifiedForProduction(layoutId)) return { allow: false, reason: "UNCERTIFIED_LAYOUT" };
  if (itemCount <= 0) return { allow: false, reason: "EXTRACTION_EMPTY" };
  return { allow: true };
}
