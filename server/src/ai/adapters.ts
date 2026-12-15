// Registry de layouts bancários + regra DETERMINÍSTICA de direção por layout.
// Puro, sem I/O. NÃO há regra universal: cada layout declara COMO a direção é
// codificada no documento. A IA nunca decide direção quando o marcador existe.
//
// NOTA HONESTA: só o CAIXA foi validado contra documentos reais (golden 446/446).
// PicPay/Itaú usam sinal +/− (cobertos por directionFromMarker); Bradesco usa a
// COLUNA Crédito/Débito — a extração dessa coluna exige o arquivo real (imagem via
// visão OU PDF textual com geometria), então o adapter Bradesco fica pronto mas a
// validação end-to-end depende de um extrato Bradesco de verdade.

import { directionFromMarker } from "./direction";

export type LayoutId =
  | "caixa_account_period_v1"
  | "caixa_extrato_periodo_mobile"
  | "picpay_account_v1"
  | "itau_account_statement_v1"
  | "bradesco_mobile_account_v1"
  | "banco_do_brasil_extrato_v1"
  | "nubank_account_v1"
  | "inter_account_v1"
  | "unknown_layout";

// Como a direção é determinada NAQUELE layout (evidência estrutural):
export type DirectionRule = "dc_suffix" | "signed_amount" | "credit_debit_column";

// Nível de certificação — HARD GATE. Só 'real_golden' (validado contra documento
// REAL, ex.: CAIXA 446/446) pode ser tratado como pronto pra produção. 'unit' =
// só regra de direção testada por exemplo do brief (não prova a cadeia E2E).
export type Certification = "real_golden" | "unit" | "none";

export interface LayoutAdapter {
  id: LayoutId;
  version: string;
  directionRule: DirectionRule;
  /** Precisão temporal que o layout REALMENTE fornece (nunca inventa hora). */
  timePrecision: "second" | "minute" | "date";
  /** Marcadores estruturais do cabeçalho/corpo pra detectar o layout. */
  signature: RegExp[];
  /** Linhas que são checkpoint de saldo (NÃO transação) — pra reconciliação. */
  balanceMarkers: RegExp[];
  /** Nível de certificação (gate de produção). */
  certification: Certification;
}

const CAIXA: LayoutAdapter = {
  id: "caixa_account_period_v1", version: "1.0.0",
  directionRule: "dc_suffix", timePrecision: "second",
  signature: [/extrato por per[íi]odo/i, /hist[óo]rico\/complemento/i, /favorecido/i],
  balanceMarkers: [/^\s*saldo dia\b/i, /^\s*saldo anterior\b/i],
  certification: "real_golden", // CAIXA: golden 446/446 contra documentos reais
};

// App MOBILE da CAIXA — "Extrato por Período" (exportado pelo celular). Distinto do
// extrato web (caixa_account_period_v1, colunas Histórico/Complemento): aqui o dia vem
// por extenso ("14 de Agosto de 2026"), há botão "Ordenar", token de data "14AGO" e
// "Saldo do dia"/"Saldo Anterior". Parser determinístico text-first (sem OCR).
const CAIXA_MOBILE: LayoutAdapter = {
  id: "caixa_extrato_periodo_mobile", version: "1.0.0",
  directionRule: "signed_amount", timePrecision: "date", // sem hora por lançamento
  signature: [
    /extrato por per[íi]odo/i,
    /\bordenar\b/i,
    /\bsaldo anterior\b/i,
    /\d{1,2}\s+de\s+(janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s+de\s+\d{4}/i,
    /\b\d{1,2}(JAN|FEV|MAR|ABR|MAI|JUN|JUL|AGO|SET|OUT|NOV|DEZ)\b/,
  ],
  balanceMarkers: [/^\s*saldo do dia\b/i, /^\s*saldo anterior\b/i],
  // REAL GOLDEN: parser text-first validado contra documento REAL (Comprovante_
  // 20260815_120656.pdf): 7 lançamentos, reconciliação DAY 2/2 dias PASS, saldo
  // anterior 3.130,70 − 522,92 = 2.607,78. Ver test/caixa-extrato-periodo.e2e.ts.
  certification: "real_golden",
};

const PICPAY: LayoutAdapter = {
  id: "picpay_account_v1", version: "1.0.0",
  directionRule: "signed_amount", timePrecision: "minute",
  signature: [/picpay/i, /extrato de conta/i, /forma de pagamento/i, /saldo ao final do dia/i],
  balanceMarkers: [/saldo ao final do dia/i, /saldo final do per[íi]odo/i],
  // REAL GOLDEN: parser text-first validado contra documento real (5 pág, 34
  // transações). Reconciliação DAY 20/20 dias PASS, 0 conflito (transações "Com
  // cartão" são reais mas não movem o saldo). Ver test/textparsers.regression.ts.
  certification: "real_golden",
};

const ITAU: LayoutAdapter = {
  id: "itau_account_statement_v1", version: "1.0.0",
  directionRule: "signed_amount", timePrecision: "date", // este layout NÃO traz hora por lançamento
  signature: [/ita[úu]/i, /lan[çc]amentos/i, /saldo do dia/i, /saldo \(r\$\)/i],
  balanceMarkers: [/^\s*saldo do dia\b/i, /^\s*saldo anterior\b/i, /^\s*saldo\b.*\bfinal\b/i],
  // REAL GOLDEN: parser text-first validado contra documento real (4 pág, 85
  // transações). Reconciliação DAY fecha em 31/31 dias do período (0 conflito);
  // créditos−débitos = saldo final +0,91. Ver test/textparsers.regression.ts.
  certification: "real_golden",
};

const BRADESCO: LayoutAdapter = {
  id: "bradesco_mobile_account_v1", version: "1.0.0",
  directionRule: "credit_debit_column", timePrecision: "date", // Docto. NÃO é hora
  signature: [/bradesco/i, /cr[ée]dito \(r\$\)/i, /d[ée]bito \(r\$\)/i, /docto\.?/i],
  balanceMarkers: [/^\s*saldo\b/i, /^\s*total\b/i, /saldo anterior/i],
  // REAL GOLDEN: parser text-first validado contra documento real (15 pág, 226
  // transações). Crédito 66.563,64 e Débito 68.724,91 = totais declarados (diff
  // R$0,00) e a cadeia de saldo fecha nas 226 linhas. Ver test/textparsers.regression.ts.
  certification: "real_golden",
};

// Banco do Brasil — "Extrato de Conta Corrente" (PDF textual). Colunas
// Dia|Lote|Documento|Histórico|Valor, com sinal explícito (+)/(-). Distinto de
// todos os outros: nenhum tem coluna "Lote" nem valor com sinal entre parênteses.
const BANCO_DO_BRASIL: LayoutAdapter = {
  id: "banco_do_brasil_extrato_v1", version: "1.0.0",
  directionRule: "signed_amount", timePrecision: "minute", // hora da operação (DD/MM HH:MM) quando mesmo-dia
  // Markers BB-ESPECÍFICOS (evita falso-positivo: um extrato genérico com só
  // "Extrato de Conta Corrente"/"Saldo Anterior" NÃO atinge score 2). O cabeçalho
  // de colunas com "Lote" e o valor com sinal entre parênteses são exclusivos do BB.
  signature: [
    /\bdia\b\s+\blote\b\s+\bdocumento\b\s+hist[óo]rico\s+valor/i,   // cabeçalho de colunas (único do BB)
    /[\d.]+,\d{2}\s*\([+-]\)/,                                       // valor com sinal entre parênteses (formato BB)
    /saldo do dia\s+[\d.]+,\d{2}\s*\([+-]\)/i,                       // "Saldo do dia" com valor assinado (BB)
    /ag[êe]ncia:\s*[\d-]+\s+conta:\s*[\d-]+/i,                       // Agência + Conta na mesma linha (cabeçalho BB)
  ],
  balanceMarkers: [/^\s*saldo anterior\b/i, /^\s*saldo do dia\b/i, /^\s*\d{2}\/\d{2}\/\d{4}\s+saldo\b/i],
  // REAL GOLDEN: parser text-first validado contra extrato BB REAL (3 pág, 40
  // lançamentos). Reconciliação DAY 13/13 checkpoints PASS (12 "Saldo do dia" + o
  // SALDO final); abertura 343,82 + créditos 3.872,39 − débitos 3.937,43 = saldo
  // final 278,78 (ao centavo). Fail-closed: exige abertura + ≥1 checkpoint. Ver
  // test/bancodobrasil.regression.ts (fixture sanitizada + casos adversariais).
  certification: "real_golden",
};

// Nubank — "Nu Pagamentos" (PDF textual). Agrupado por dia com "Total de entradas/
// saídas" (a posição define a direção). Marcadores ESTRUTURAIS exclusivos (não usa
// "Banco Inter"/"Compra no débito", que aparecem em DESCRIÇÕES de transferência aqui).
const NUBANK: LayoutAdapter = {
  id: "nubank_account_v1", version: "1.0.0",
  directionRule: "signed_amount", timePrecision: "date",
  // Marcadores EXCLUSIVOS da Nu (detectLayout soma ≥2 sem "obrigatório"): identidade
  // Nu no rodapé + "Rendimento líquido". Assim 2 marcadores JÁ implicam Nubank — os
  // genéricos "Total de entradas/saídas" (que outro banco pode ter) ficam FORA da
  // assinatura (o parser ainda os usa internamente, mas não para detecção).
  signature: [
    /nu pagamentos/i,
    /nu financeira/i,
    /rendimento l[íi]quido/i,
    /nubank/i,
  ],
  balanceMarkers: [/^\s*saldo inicial\b/i, /^\s*saldo final do per[íi]odo\b/i, /total de (entradas|sa[íi]das)/i],
  // REAL GOLDEN: parser text-first validado contra extrato Nubank REAL (3 pág, 12
  // lançamentos). Reconciliação DAY pelos totais diários declarados; abertura 0,00
  // + entradas 3.289,72 − saídas 3.288,30 = saldo final 1,42. Ver textparsers.regression.
  certification: "real_golden",
};

// Banco Inter — "Instituição: Banco Inter" (PDF textual). Saldo POR TRANSAÇÃO
// (cadeia). Marcadores exclusivos: "Saldo por transação" e "Solicitado em:" não
// aparecem em nenhum outro layout (nem quando "Banco Inter" surge numa descrição).
const INTER: LayoutAdapter = {
  id: "inter_account_v1", version: "1.0.0",
  directionRule: "signed_amount", timePrecision: "date",
  // Marcadores EXCLUSIVOS do Inter: coluna "Saldo por transação", "Instituição:
  // Banco Inter" e "Saldo bloqueado" não aparecem em outro layout. "Saldo do dia:"
  // (também no Itaú/BB) sozinho não atinge 2 → sem colisão.
  signature: [
    /saldo por transa[çc][ãa]o/i,
    /institui[çc][ãa]o:\s*banco inter/i,
    /saldo bloqueado/i,
    /saldo do dia:/i,
  ],
  balanceMarkers: [/saldo do dia:/i, /saldo total/i],
  // REAL GOLDEN: parser text-first validado contra extrato Inter REAL (6 pág).
  // Saldo por transação (cadeia TRANSACTION) fecha; saldo total R$ 76,85. Ver
  // test/textparsers.regression.ts.
  certification: "real_golden",
};

// CAIXA_MOBILE antes de CAIXA: em empate de score, o mobile (mais específico) vence.
export const REGISTRY: LayoutAdapter[] = [CAIXA_MOBILE, CAIXA, PICPAY, ITAU, BRADESCO, BANCO_DO_BRASIL, NUBANK, INTER];

/**
 * Detecta o layout pela ASSINATURA estrutural (nº de marcadores que batem).
 * Exige um mínimo de evidência — senão retorna null (unknown → fail-closed).
 * NÃO escolhe "o mais parecido e torce".
 */
export function detectLayout(documentText: string): LayoutAdapter | null {
  let best: { a: LayoutAdapter; score: number } | null = null;
  for (const a of REGISTRY) {
    const score = a.signature.reduce((n, re) => n + (re.test(documentText) ? 1 : 0), 0);
    if (!best || score > best.score) best = { a, score };
  }
  // precisa de pelo menos 2 marcadores estruturais batendo (evita falso-positivo)
  return best && best.score >= 2 ? best.a : null;
}

/** É uma linha de checkpoint de saldo (não vira transação) neste layout? */
export function isBalanceMarker(adapter: LayoutAdapter, line: string): boolean {
  return adapter.balanceMarkers.some((re) => re.test(line));
}

/**
 * Direção determinística conforme a REGRA do layout — a autoridade. Recebe o
 * marcador que o adapter JÁ extraiu (não descobre nada no PDF):
 *  - dc_suffix / signed_amount → 'D'/'-'/'−' = expense, 'C'/'+' = income (directionFromMarker)
 *  - credit_debit_column → 'credit'/'crédito' = income, 'debit'/'débito' = expense
 * Sem marcador reconhecido → cai no fallback (nunca inventa).
 */
export function resolveDirection(
  rule: DirectionRule,
  marker: string | null | undefined,
  fallback: "income" | "expense",
): { type: "income" | "expense"; evidence: string | null } {
  if (rule === "credit_debit_column") {
    const m = (marker ?? "").trim().toLowerCase();
    if (m.startsWith("cred") || m.startsWith("créd")) return { type: "income", evidence: "credit_debit_column" };
    if (m.startsWith("deb") || m.startsWith("déb")) return { type: "expense", evidence: "credit_debit_column" };
    return { type: fallback, evidence: null };
  }
  // dc_suffix e signed_amount usam o mesmo normalizador de marcador literal.
  return directionFromMarker(marker, fallback);
}

// ---------- HARD GATE de produção ----------
/** Adapter só é "pronto" quando validado contra DOCUMENTO REAL (real_golden). */
export function isCertifiedForProduction(id: LayoutId): boolean {
  return REGISTRY.find((a) => a.id === id)?.certification === "real_golden";
}
/** FALSE enquanto qualquer adapter (exceto unknown) não tiver golden real. */
export const MULTIBANK_PRODUCTION_READY = REGISTRY.every((a) => a.certification === "real_golden");
