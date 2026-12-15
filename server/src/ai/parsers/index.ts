// Dispatcher dos parsers determinísticos text-first, por layout detectado.
// Só entram aqui layouts com parser textual real. CAIXA (scan) não tem parser
// textual — segue no caminho Vision.

import { detectLayout } from "../adapters";
import { ParsedStatement } from "./types";
import { parseBradesco } from "./bradesco";
import { parseItau } from "./itau";
import { parsePicpay } from "./picpay";
import { parseCaixaExtratoPeriodoMobile } from "./caixaExtratoPeriodo";
import { parseBancoDoBrasil } from "./bancoDoBrasil";
import { parseNubank } from "./nubank";
import { parseInter } from "./inter";

export type TextParser = (text: string) => ParsedStatement;

export const TEXT_PARSERS: Record<string, TextParser> = {
  caixa_extrato_periodo_mobile: parseCaixaExtratoPeriodoMobile,
  bradesco_mobile_account_v1: parseBradesco,
  itau_account_statement_v1: parseItau,
  picpay_account_v1: parsePicpay,
  banco_do_brasil_extrato_v1: parseBancoDoBrasil,
  nubank_account_v1: parseNubank,
  inter_account_v1: parseInter,
};

/** Detecta layout pelo texto e devolve o parser textual, se houver. */
export function resolveTextParser(text: string): { layoutId: string; parser: TextParser } | null {
  const adapter = detectLayout(text);
  if (!adapter) return null;
  const parser: TextParser | undefined = TEXT_PARSERS[adapter.id];
  if (!parser) return null; // layout sem parser textual (ex.: CAIXA scan) → Vision
  return { layoutId: adapter.id, parser };
}
