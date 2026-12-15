// Parser determinístico do extrato Itaú (PDF textual, -layout).
//
// Fatos estruturais (validados contra documento real, 4 páginas):
//  - Cada linha de lançamento: `DD/MM/YYYY <descrição> <valor com sinal>`.
//    Há exatamente UM valor por linha (0 linhas com dois números) → sem ambiguidade
//    de coluna. A DIREÇÃO vem do SINAL do valor: negativo = débito, positivo = crédito.
//  - "SALDO DO DIA" é MARCADOR de saldo do dia (granularidade DAY), NÃO transação.
//    "SALDO ANTERIOR" (quando existe) = saldo de abertura.
//  - Este layout NÃO tem hora por lançamento → time_precision = date; time = null.
//    (o "emitido em: … 17:57:52" é hora de emissão do extrato, jamais da transação.)

import { ParsedStatement, ParsedItem, brlToCents, centsToBRL } from "./types";

const MONEY = /([-−]?)\s*(\d{1,3}(?:\.\d{3})*,\d{2})/g;
const DATE = /^(\d{2})\/(\d{2})\/(\d{4})\b/;

function isBalanceMarker(desc: string): "day" | "opening" | null {
  if (/SALDO\s+DO\s+DIA/i.test(desc)) return "day";
  if (/SALDO\s+ANTERIOR/i.test(desc)) return "opening";
  return null;
}

/** Último valor monetário da linha, com sinal. Retorna centavos com sinal, ou null. */
function lastSignedValue(line: string): number | null {
  MONEY.lastIndex = 0;
  let m: RegExpExecArray | null, last: RegExpExecArray | null = null;
  while ((m = MONEY.exec(line))) last = m;
  if (!last) return null;
  const cents = brlToCents(last[2]);
  return /[-−]/.test(last[1]) ? -cents : cents;
}

export function parseItau(fullText: string): ParsedStatement {
  const lines = fullText.split("\n");
  // Escopo: começa após o cabeçalho de colunas "data … lançamentos … valor … saldo".
  let start = lines.findIndex((l) => /data\s+lan[çc]amentos\s+valor\s*\(r\$\)/i.test(l));
  if (start < 0) start = lines.findIndex((l) => /lan[çc]amentos/i.test(l));

  // Data de EMISSÃO do extrato: o "SALDO DO DIA" nessa data é o saldo atual da
  // conta (snapshot), não um checkpoint do período — pode estar após o fim do
  // período, sem os lançamentos que o explicam. Excluir para não gerar CONFLICT falso.
  let emissionDate: string | null = null;
  const em = fullText.match(/emitido em:\s*(\d{2})\/(\d{2})\/(\d{4})/i);
  if (em) emissionDate = `${em[3]}-${em[2]}-${em[1]}`;

  const items: ParsedItem[] = [];
  const checkpoints: { key: string; balance: number }[] = [];
  let openingBalance: number | null = null;

  for (let i = start + 1; i < lines.length; i++) {
    // pdftotext prefixa a 1ª linha de cada página com form-feed (\f) — remover,
    // senão a data no início da linha não casa e o lançamento é perdido. Itaú é
    // parseado por regex (não por coluna absoluta), então remover \f é seguro.
    const line = lines[i].replace(/\f/g, "");
    const dm = line.match(DATE);
    if (!dm) continue; // linhas de rodapé/aviso não começam com data
    const isoDate = `${dm[3]}-${dm[2]}-${dm[1]}`;
    const afterDate = line.slice(dm[0].length);
    const value = lastSignedValue(line);
    if (value == null) continue;

    // descrição = texto entre a data e o valor
    MONEY.lastIndex = 0;
    let lastMatch: RegExpExecArray | null = null, mm: RegExpExecArray | null;
    while ((mm = MONEY.exec(line))) lastMatch = mm;
    const desc = line.slice(dm[0].length, lastMatch ? lastMatch.index : line.length).trim().replace(/\s{2,}/g, " ");

    const marker = isBalanceMarker(afterDate);
    if (marker === "opening") { openingBalance = centsToBRL(value); continue; }
    if (marker === "day") {
      if (isoDate !== emissionDate) checkpoints.push({ key: isoDate, balance: centsToBRL(value) });
      continue;
    }

    items.push({
      date: isoDate,
      time: null,
      amount: centsToBRL(Math.abs(value)),
      type: value < 0 ? "expense" : "income",
      description: desc || "Lançamento Itaú",
      docNumber: null,
      balanceAfter: null, // saldo é por DIA (checkpoint), não por lançamento
      directionEvidence: "signed_amount",
    });
  }

  return {
    layoutId: "itau_account_statement_v1",
    items,
    openingBalance,
    timePrecision: "date",
    balanceGranularity: "DAY",
    checkpoints,
    status: items.length ? "OK" : "EXTRACTION_EMPTY",
  };
}
