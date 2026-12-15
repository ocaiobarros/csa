// Parser determinístico do extrato Banco Inter (PDF textual, -layout).
//
// Fatos estruturais (validados contra documento real, 6 páginas):
//  - Cabeçalho: "Instituição: Banco Inter", "Período: ...", "Saldo total R$ X".
//  - Agrupado por DIA: "DD de MÊS de AAAA Saldo do dia: R$ X" (X = saldo do dia).
//  - Cada lançamento numa ÚNICA linha:
//      <tipo>: "<descrição>"   <Valor ±R$ v>   <Saldo por transação ±R$ b>
//    Há DOIS valores monetários: o VALOR (com sinal → direção; −R$ = saída) e o
//    SALDO por transação (saldo após o lançamento). Direção vem do SINAL, nunca da
//    descrição. Ordem cronológica ASC → reconciliação TRANSACTION (cadeia de saldo).

import { ParsedStatement, ParsedItem, brlToCents, centsToBRL } from "./types";

const MESES: Record<string, string> = {
  janeiro: "01", fevereiro: "02", março: "03", marco: "03", abril: "04", maio: "05", junho: "06",
  julho: "07", agosto: "08", setembro: "09", outubro: "10", novembro: "11", dezembro: "12",
};
const DAY_HEADER = /^\s*(\d{1,2})\s+de\s+([a-zç]+)\s+de\s+(\d{4})\b/i;
// valor monetário com sinal opcional: "-R$ 50,00", "R$ 30,00" ("−" pode ser U+2212)
const SIGNED_MONEY = /([−-])?\s*R\$\s*(\d[\d.]*,\d{2})/g;

interface Tok { sign: number; cents: number; index: number; }
function signedTokens(line: string): Tok[] {
  const out: Tok[] = [];
  let m: RegExpExecArray | null;
  SIGNED_MONEY.lastIndex = 0;
  while ((m = SIGNED_MONEY.exec(line))) {
    out.push({ sign: m[1] ? -1 : 1, cents: brlToCents(m[2]), index: m.index });
  }
  return out;
}

export function parseInter(fullText: string): ParsedStatement {
  const lines = fullText.split("\n");
  const items: ParsedItem[] = [];
  let currentDate: string | null = null;

  // Saldo total (fecha o extrato) — prova STATEMENT independente.
  const st = fullText.match(/Saldo total[\s\S]{0,90}?R\$\s*([−-]?\s*\d[\d.]*,\d{2})/i);
  const finalBalance = st ? centsToBRL(brlToCents(st[1])) : null;

  for (const raw of lines) {
    const line = raw.replace(/\f/g, "");
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Cabeçalho de dia (define a data). "Saldo do dia: R$ X" tem 1 só valor.
    const dh = trimmed.match(DAY_HEADER);
    if (dh && MESES[dh[2].toLowerCase()]) {
      currentDate = `${dh[3]}-${MESES[dh[2].toLowerCase()]}-${dh[1].padStart(2, "0")}`;
      continue;
    }

    // Lançamento: precisa de ≥2 valores (VALOR + SALDO). Toma os DOIS últimos.
    const toks = signedTokens(line);
    if (toks.length < 2 || !currentDate) continue;
    const valorTok = toks[toks.length - 2];
    const saldoTok = toks[toks.length - 1];

    const description = line
      .slice(0, valorTok.index)
      .replace(/["“”]/g, "")
      .replace(/:\s*$/, "")
      .replace(/\s{2,}/g, " ")
      .trim();

    items.push({
      date: currentDate,
      time: null,
      amount: centsToBRL(Math.abs(valorTok.cents)),
      type: valorTok.sign < 0 ? "expense" : "income",
      description: description || "Lançamento Inter",
      docNumber: null,
      balanceAfter: centsToBRL(saldoTok.sign * Math.abs(saldoTok.cents)),
      directionEvidence: "signed_amount",
    });
  }

  // Abertura = saldo do 1º lançamento − seu valor sinalizado (a cadeia parte daí).
  let openingBalance: number | null = null;
  if (items.length > 0 && items[0].balanceAfter != null) {
    const first = items[0];
    const deltaC = Math.round(first.amount * 100) * (first.type === "income" ? 1 : -1);
    openingBalance = centsToBRL(Math.round(first.balanceAfter! * 100) - deltaC);
  }

  return {
    layoutId: "inter_account_v1",
    items,
    openingBalance,
    timePrecision: "date",
    balanceGranularity: "TRANSACTION",
    documentTotals: finalBalance != null ? { finalBalance } : undefined,
    status: items.length ? "OK" : "EXTRACTION_EMPTY",
  };
}
