// ROTEADOR DE EXTRAÇÃO — decide o caminho e devolve o resultado normalizado com a
// IDENTIDADE do layout (essencial para o gate de certificação no write-path).
//
//   PDF com camada de texto confiável  → TEXT PATH (parser determinístico)
//   PDF-imagem / imagem (sem texto)     → VISION PATH (Gemini) — só CAIXA (scan)
//
// Fail-closed: PDF textual de layout NÃO reconhecido → UNKNOWN_LAYOUT (0 writes).
// Foi exatamente o buraco do incidente (Bradesco/Itaú/PicPay indo pra Vision e,
// no caso do Itaú/PicPay, gravando sem certificação).

import type { StatementItem } from "./client";
import { extractStatement } from "./client";
import { extractCaixaStructural } from "./caixaImageStructural";
import { canonicalizeStatement } from "./canonicalize";
import { extractPdfText } from "./pdfText";
import { resolveTextParser } from "./parsers";
import { detectLayout, type LayoutId } from "./adapters";
import { matchCategory } from "../whatsapp/parser";
import type { ParsedStatement, BalanceGranularity } from "./parsers/types";

export interface RoutedExtraction {
  layoutId: LayoutId | null;
  items: StatementItem[];
  openingBalance: number | null;
  /** Saldo FINAL declarado pelo extrato (documentTotals → último checkpoint →
   *  último balance_after). Usado para derivar a abertura da conta de forma que
   *  o saldo do app BATA com o banco em QUALQUER layout (inclusive os sem opening
   *  explícito, como PicPay/Itaú). null = extrato não declara saldo final. */
  finalBalance: number | null;
  granularity: BalanceGranularity;
  checkpoints: { key: string; balance: number }[];
  path: "text" | "vision" | "structural";
  // NEEDS_HEAVY = PDF sem camada de texto confiável e Vision não permitido neste
  // worker (FAST) → reencaminhar para a fila HEAVY.
  status: "OK" | "EXTRACTION_EMPTY" | "UNKNOWN_LAYOUT" | "NEEDS_HEAVY";
}

export interface RouteOptions {
  /** Permite o caminho Vision (HEAVY). FAST worker chama com false. */
  allowVision?: boolean;
}

/** Maior checkpoint por data (o do último dia) — o saldo final quando há âncoras. */
function lastCheckpointBalance(cps?: { key: string; balance: number }[]): number | null {
  if (!cps || cps.length === 0) return null;
  const sorted = [...cps].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return sorted[sorted.length - 1].balance;
}

/** Saldo FINAL declarado: totais do documento → último checkpoint → último saldo
 *  por linha. É a base para derivar a abertura da conta (saldo do app = banco). */
function deriveFinalBalance(p: ParsedStatement): number | null {
  if (p.documentTotals?.finalBalance != null) return p.documentTotals.finalBalance;
  const cp = lastCheckpointBalance(p.checkpoints);
  if (cp != null) return cp;
  for (let i = p.items.length - 1; i >= 0; i--) if (p.items[i].balanceAfter != null) return p.items[i].balanceAfter;
  return null;
}

function toStatementItems(p: ParsedStatement): StatementItem[] {
  return p.items.map((it) => ({
    type: it.type,
    amount: it.amount,
    category: matchCategory(it.description) ?? "Outros",
    description: it.description,
    date: it.date,
    time: it.time,
    direction_evidence: it.directionEvidence,
    balance_after: it.balanceAfter,
    balance_affecting: it.balanceAffecting,
  }));
}

/**
 * Roteia bytes → extração normalizada. NÃO grava nada (o gate/commit é a jusante).
 */
export async function routeExtraction(bytes: Buffer, mime: string, categories: string[], opts: RouteOptions = {}): Promise<RoutedExtraction> {
  const allowVision = opts.allowVision ?? true;
  const clean = (mime || "").split(";")[0].trim().toLowerCase();

  // 1) PDF: tenta camada de texto (determinístico) antes da Visão.
  if (clean === "application/pdf") {
    const txt = await extractPdfText(bytes);
    if (txt && txt.reliable) {
      const layout = detectLayout(txt.text);
      if (!layout) {
        // Texto confiável mas nenhum layout reconhecido → fail-closed.
        return { layoutId: null, items: [], openingBalance: null, finalBalance: null, granularity: "NONE", checkpoints: [], path: "text", status: "UNKNOWN_LAYOUT" };
      }
      const resolved = resolveTextParser(txt.text);
      if (resolved) {
        const parsed = resolved.parser(txt.text);
        return {
          layoutId: parsed.layoutId as LayoutId,
          items: toStatementItems(parsed),
          openingBalance: parsed.openingBalance,
          finalBalance: deriveFinalBalance(parsed),
          granularity: parsed.balanceGranularity,
          checkpoints: parsed.checkpoints ?? [],
          path: "text",
          status: parsed.status === "OK" ? "OK" : "EXTRACTION_EMPTY",
        };
      }
      // Layout reconhecido porém sem parser textual (não deve ocorrer hoje) → Visão.
    }
    // Sem camada de texto confiável → PDF-imagem (scan). Precisa de Visão (HEAVY).
    if (!allowVision) {
      return { layoutId: null, items: [], openingBalance: null, finalBalance: null, granularity: "NONE", checkpoints: [], path: "vision", status: "NEEDS_HEAVY" };
    }
  }

  // FAST worker (allowVision=false) não faz Visão em imagem tampouco → HEAVY.
  if (!allowVision) {
    return { layoutId: null, items: [], openingBalance: null, finalBalance: null, granularity: "NONE", checkpoints: [], path: "vision", status: "NEEDS_HEAVY" };
  }

  // 2) EXTRATO-IMAGEM CAIXA — FALLBACK EM CAMADAS (§11):
  //    (a) ESTRUTURAL determinístico (OCR local + colunas): fonte primária. Provado
  //        contra o golden (446/446 amount+direção, cadeia fecha 8/8). O D/C do VALOR é
  //        POSICIONAL, não adivinhação — elimina a classe de erro do Gemini.
  //    (b) se a estrutura NÃO reconcilia (OCR ruim/documento atípico) → VISION (Gemini).
  //    O write-path canonicaliza+reconcilia de novo de forma autoritativa (gate mantido).
  const structural = await extractCaixaStructural(bytes, mime).catch(() => null);
  if (structural && structural.items.length > 0) {
    const canon = canonicalizeStatement(structural.items, structural.openingBalance);
    if (canon.reconciliation.conflict === 0) {
      return {
        layoutId: "caixa_account_period_v1", items: structural.items,
        openingBalance: structural.openingBalance, finalBalance: lastCheckpointBalance(structural.checkpoints), granularity: "TRANSACTION",
        checkpoints: structural.checkpoints, path: "structural", status: "OK",
      };
    }
    // estrutura tem conflito → tenta Vision como fallback (abaixo).
  }

  const ex = await extractStatement(bytes, mime, categories);
  const visItems = ex?.items ?? [];
  // Se o Vision também vier vazio mas a estrutura tinha itens, usa a estrutura (mesmo
  // com conflito): o canonicalizer/gate decidem PASS/REVIEW com dados reais > nada.
  if (visItems.length === 0 && structural && structural.items.length > 0) {
    return {
      layoutId: "caixa_account_period_v1", items: structural.items,
      openingBalance: structural.openingBalance, finalBalance: lastCheckpointBalance(structural.checkpoints), granularity: "TRANSACTION",
      checkpoints: structural.checkpoints, path: "structural", status: "OK",
    };
  }
  return {
    layoutId: "caixa_account_period_v1", items: visItems,
    openingBalance: ex?.openingBalance ?? null, finalBalance: null, granularity: "TRANSACTION",
    checkpoints: [], path: "vision", status: visItems.length ? "OK" : "EXTRACTION_EMPTY",
  };
}
