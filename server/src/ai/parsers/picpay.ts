// Parser determinístico do extrato PicPay (PDF textual, -layout).
//
// Fatos estruturais (validados contra documento real, 5 páginas):
//  - Agrupado por dia. Cabeçalho do dia: "DD de MÊS [de] AAAA … Saldo ao final do
//    dia: R$ X" → X é checkpoint de saldo do dia (granularidade DAY).
//  - Cada transação: "HH:MM  <Tipo>  <Origem/Destino>  <Forma>  ±R$ valor".
//    DIREÇÃO vem do SINAL explícito: −R$ = débito, +R$ = crédito (− é U+2212).
//  - HÁ hora por lançamento → time_precision = minute; occurred_at = data + hora.
//    (nunca usar created_at/imported_at/hora de emissão como hora financeira.)

import { ParsedStatement, ParsedItem, brlToCents, centsToBRL } from "./types";

const MESES: Record<string, string> = {
  janeiro: "01", fevereiro: "02", março: "03", marco: "03", abril: "04", maio: "05", junho: "06",
  julho: "07", agosto: "08", setembro: "09", outubro: "10", novembro: "11", dezembro: "12",
};
const DAY_HEADER = /(\d{1,2})\s+de\s+([a-zç]+)\s+(?:de\s+)?(\d{4})/i;
const DAY_BALANCE = /Saldo ao final do dia:\s*([−-]?)\s*R\$\s*(\d[\d.]*,\d{2})/i;
const TXN = /^\s*(\d{2}):(\d{2})\s+(.*?)\s*([−+\-])\s*R\$\s*(\d[\d.]*,\d{2})\s*$/;

export function parsePicpay(fullText: string): ParsedStatement {
  const lines = fullText.split("\n");
  const items: ParsedItem[] = [];
  // Map por dia: um dia dividido por quebra de página repete o cabeçalho → dedupe.
  const checkpointMap = new Map<string, number>();
  let currentDate: string | null = null;
  let openingBalance: number | null = null;

  // Saldo final do período (fecha o extrato inteiro) — corroboração STATEMENT.
  const fp = fullText.match(/Saldo final do per[íi]odo[\s\S]{0,80}?R\$\s*([−-]?)\s*(\d[\d.]*,\d{2})/i);
  const finalPeriodBalance = fp ? centsToBRL((/[−-]/.test(fp[1]) ? -1 : 1) * brlToCents(fp[2])) : null;

  for (const raw of lines) {
    const line = raw.replace(/\f/g, ""); // form-feed de quebra de página

    // Cabeçalho de dia (define a data corrente e o checkpoint do dia).
    const dh = line.match(DAY_HEADER);
    if (dh && MESES[dh[2].toLowerCase()]) {
      currentDate = `${dh[3]}-${MESES[dh[2].toLowerCase()]}-${dh[1].padStart(2, "0")}`;
      const db = line.match(DAY_BALANCE);
      if (db) {
        const bal = (/[−-]/.test(db[1]) ? -1 : 1) * brlToCents(db[2]);
        checkpointMap.set(currentDate, centsToBRL(bal));
      }
      continue;
    }

    // Linha de transação.
    const tm = line.match(TXN);
    if (tm && currentDate) {
      const [, hh, mm, descRaw, sign, val] = tm;
      const isDebit = sign === "−" || sign === "-";
      // "Com cartão" = pago pelo cartão vinculado → não move o saldo da carteira.
      const balanceAffecting = !/Com\s+cart[ãa]o/i.test(descRaw);
      items.push({
        date: currentDate,
        time: `${hh}:${mm}`,
        amount: centsToBRL(brlToCents(val)),
        type: isDebit ? "expense" : "income",
        description: descRaw.replace(/\s{2,}/g, " ").trim() || "Lançamento PicPay",
        docNumber: null,
        balanceAfter: null, // saldo é por DIA (checkpoint), não por lançamento
        directionEvidence: "signed_amount",
        balanceAffecting,
      });
    }
  }

  const checkpoints = [...checkpointMap.entries()].map(([key, balance]) => ({ key, balance }));
  return {
    layoutId: "picpay_account_v1",
    items,
    openingBalance,
    timePrecision: "minute",
    balanceGranularity: "DAY",
    checkpoints,
    documentTotals: finalPeriodBalance != null ? { finalBalance: finalPeriodBalance } : undefined,
    status: items.length ? "OK" : "EXTRACTION_EMPTY",
  };
}
