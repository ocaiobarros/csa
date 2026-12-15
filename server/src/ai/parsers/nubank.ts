// Parser determinístico do extrato Nubank (Nu Pagamentos, PDF textual, -layout).
//
// Fatos estruturais (validados contra documento real, 3 páginas):
//  - Cabeçalho do extrato: "Saldo inicial X", "Total de entradas +X",
//    "Total de saídas -X", "Saldo final do período X" (antes de "Movimentações").
//  - Corpo agrupado por DIA: "DD MMM AAAA" (ex. "10 AGO 2026"). Dentro do dia:
//    "Total de entradas + X" abre a seção de ENTRADAS; "Total de saídas - Y" abre
//    a seção de SAÍDAS. A DIREÇÃO do lançamento é POSICIONAL (em qual seção do dia
//    ele está), nunca adivinhada pela descrição — robusto e determinístico.
//  - Cada lançamento: "<tipo>  <origem/destino>  <valor>" numa linha; o valor é o
//    último número da linha. Detalhes (CNPJ/agência) vêm em linhas seguintes SEM
//    valor — ignoradas (a 1ª linha já traz tipo + favorecido, suficiente).
//  - Sem saldo por linha. Reconciliação DAY: checkpoints = saldo acumulado por dia,
//    DERIVADO dos "Total de entradas/saídas" DECLARADOS pelo banco — valida item a
//    item contra os totais diários oficiais. Prova extra: opening + Σ = saldo final.

import { ParsedStatement, ParsedItem, brlToCents, centsToBRL } from "./types";

const MESES: Record<string, string> = {
  JAN: "01", FEV: "02", MAR: "03", ABR: "04", MAI: "05", JUN: "06",
  JUL: "07", AGO: "08", SET: "09", OUT: "10", NOV: "11", DEZ: "12",
};
const DAY_HEADER = /^\s*(\d{1,2})\s+([A-Za-zÇç]{3})\s+(\d{4})\b/;
const MONEY = /(\d[\d.]*,\d{2})/g;
const MONEY_END = /(\d[\d.]*,\d{2})\s*$/;

/** Último valor monetário da linha, em centavos (ou null). */
function trailingCents(line: string): number | null {
  const m = line.match(MONEY_END);
  return m ? brlToCents(m[1]) : null;
}

export function parseNubank(fullText: string): ParsedStatement {
  const lines = fullText.split("\n");

  // ---- Cabeçalho: separa o topo (antes de "Movimentações") e extrai âncoras. ----
  const movIdx = lines.findIndex((l) => /^\s*Movimenta[çc][õo]es\s*$/i.test(l));
  const headerText = (movIdx >= 0 ? lines.slice(0, movIdx) : lines).join("\n");
  const grab = (re: RegExp): number | null => {
    const m = headerText.match(re);
    return m ? brlToCents(m[1]) : null;
  };
  const openingC = grab(/Saldo inicial\s+([+-]?\s*\d[\d.]*,\d{2})/i);
  const totInC = grab(/Total de entradas\s+([+-]?\s*\d[\d.]*,\d{2})/i);
  const totOutC = grab(/Total de sa[íi]das\s+([+-]?\s*\d[\d.]*,\d{2})/i);
  const finalC = grab(/Saldo final do per[íi]odo\s+([+-]?\s*\d[\d.]*,\d{2})/i);

  const items: ParsedItem[] = [];
  const body = movIdx >= 0 ? lines.slice(movIdx + 1) : lines;
  let currentDate: string | null = null;
  let mode: "income" | "expense" | null = null;
  // Total diário DECLARADO por dia (para os checkpoints acumulados).
  const dayIn = new Map<string, number>();
  const dayOut = new Map<string, number>();
  const dayOrder: string[] = [];

  const setMode = (line: string): boolean => {
    if (/Total de entradas/i.test(line)) {
      mode = "income";
      if (currentDate) { const c = trailingCents(line) ?? 0; dayIn.set(currentDate, Math.abs(c)); }
      return true;
    }
    if (/Total de sa[íi]das/i.test(line)) {
      mode = "expense";
      if (currentDate) { const c = trailingCents(line) ?? 0; dayOut.set(currentDate, Math.abs(c)); }
      return true;
    }
    return false;
  };

  for (const raw of body) {
    const line = raw.replace(/\f/g, "").replace(/\s{2,}/g, " ").trim();
    if (!line) continue;

    // Cabeçalho de dia: define a data; o RESTO da linha pode conter "Total de ...".
    const dh = line.match(DAY_HEADER);
    if (dh && MESES[dh[2].toUpperCase()]) {
      currentDate = `${dh[3]}-${MESES[dh[2].toUpperCase()]}-${dh[1].padStart(2, "0")}`;
      if (!dayOrder.includes(currentDate)) dayOrder.push(currentDate);
      mode = null;
      const rest = line.slice(dh[0].length);
      setMode(rest);
      continue;
    }

    // Linha de total do dia (abre seção entradas/saídas + registra o total).
    if (setMode(line)) continue;

    // Lançamento: precisa de valor no fim, seção definida e não ser ruído.
    const cents = trailingCents(line);
    if (cents == null || mode == null || !currentDate) continue;
    // Ruído de página/rodapé que porventura tenha número no fim (defensivo).
    if (/^(Saldo|Rendimento|VALORES EM|Extrato gerado|Nu (Financeira|Pagamentos)|CNPJ|CPF|Ag[êe]ncia|Conta)\b/i.test(line)) continue;

    const description = line.replace(MONEY_END, "").replace(/\s{2,}/g, " ").trim();
    items.push({
      date: currentDate,
      time: null,
      amount: centsToBRL(Math.abs(cents)),
      type: mode,
      description: description || (mode === "income" ? "Entrada Nubank" : "Saída Nubank"),
      docNumber: null,
      balanceAfter: null, // saldo é por DIA (checkpoint), não por lançamento
      directionEvidence: "section_position",
    });
  }

  // ---- Checkpoints DAY: saldo acumulado por dia, dos TOTAIS diários declarados. ----
  const checkpoints: { key: string; balance: number }[] = [];
  let running = openingC ?? 0;
  for (const d of [...dayOrder].sort()) {
    running += (dayIn.get(d) ?? 0) - (dayOut.get(d) ?? 0);
    checkpoints.push({ key: d, balance: centsToBRL(running) });
  }

  const documentTotals = {
    credit: totInC != null ? centsToBRL(Math.abs(totInC)) : undefined,
    debit: totOutC != null ? centsToBRL(Math.abs(totOutC)) : undefined,
    finalBalance: finalC != null ? centsToBRL(finalC) : undefined,
  };

  return {
    layoutId: "nubank_account_v1",
    items,
    openingBalance: openingC != null ? centsToBRL(openingC) : null,
    timePrecision: "date",
    balanceGranularity: "DAY",
    checkpoints,
    documentTotals,
    status: items.length ? "OK" : "EXTRACTION_EMPTY",
  };
}
