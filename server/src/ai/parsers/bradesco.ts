// Parser determinístico do extrato "Bradesco Celular" (PDF textual, -layout).
//
// Direção é decidida pela COLUNA em que o valor aparece (Crédito vs Débito),
// NUNCA pela descrição. As colunas são localizadas dinamicamente pelas âncoras do
// cabeçalho (borda direita de cada "(R$)"), e cada valor é classificado pela
// âncora mais próxima da sua borda direita — robusto a pequenas variações de página.
//
// Fatos estruturais deste layout (validados contra documento real, 15 páginas):
//  - O extrato pode ter VÁRIAS seções (cada uma com "COD. LANC. 0" + "Total"): a conta
//    corrente principal + "Últimos Lançamentos" (continuação REAL, mesma cadeia de
//    saldo). Todas entram. EXCEÇÃO: lançamentos com data POSTERIOR à data de geração
//    são futuros/agendados (ex.: MORA de cartão/crédito) e NÃO contam no saldo atual.
//  - "COD. LANC. 0" com saldo = saldo de ABERTURA (não é transação).
//  - Cada transação ocupa um bloco: [TIPO acima] + [linha de valor] + [REM:/DES: abaixo].
//  - "Docto." é número do documento — NÃO é hora. Layout sem hora → precision date.
//  - Cada linha de valor traz o saldo → reconciliação TRANSACTION possível.

import { ParsedStatement, ParsedItem, brlToCents, centsToBRL } from "./types";

const DEC = /\d[\d.]*,\d{2}/g;
const DATE = /^(\d{2})\/(\d{2})\/(\d{4})/;

function isoDate(dd: string, mm: string, yyyy: string): string {
  return `${yyyy}-${mm}-${dd}`;
}

// Furniture de página / cabeçalho que nunca é descrição nem transação.
function isNoise(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  return (
    /^Bradesco Celular/i.test(t) ||
    /^Data:\s*\d/i.test(t) ||
    /^Nome:/i.test(t) ||
    /^Extrato de:/i.test(t) ||
    /Folha:\s*\d+\/\d+/i.test(t) ||
    /Hist[óo]rico.*Docto.*Cr[ée]dito.*D[ée]bito.*Saldo/i.test(t) ||
    /^Data\s+Hist[óo]rico/i.test(t)
  );
}

interface Anchors { credit: number; debit: number; saldo: number; historicoEnd: number; }

// Anchors de UMA linha de cabeçalho de colunas (Crédito/Débito/Saldo). Cada SEÇÃO do
// extrato (principal, "Últimos Lançamentos") pode ter o cabeçalho em posições x
// DIFERENTES — por isso os anchors são recalculados por seção no parse (senão os
// valores da 2ª seção caem na coluna errada e somem).
function parseHeaderAnchors(ln: string): Anchors | null {
  if (!/Hist[óo]rico.*Docto.*Cr[ée]dito.*D[ée]bito.*Saldo/i.test(ln)) return null;
  const ends: number[] = [];
  const re = /\(R\$\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(ln))) ends.push(m.index + m[0].length);
  const dm = ln.match(/Docto\.?/i);
  const historicoEnd = dm ? Math.max(0, dm.index! - 1) : 76;
  return ends.length >= 3 ? { credit: ends[0], debit: ends[1], saldo: ends[2], historicoEnd } : null;
}

function findAnchors(lines: string[]): Anchors | null {
  for (const ln of lines) { const a = parseHeaderAnchors(ln); if (a) return a; }
  return null;
}

type Col = "credit" | "debit" | "saldo";
function nearestCol(end: number, a: Anchors): Col {
  const d = { credit: Math.abs(end - a.credit), debit: Math.abs(end - a.debit), saldo: Math.abs(end - a.saldo) };
  if (d.credit <= d.debit && d.credit <= d.saldo) return "credit";
  if (d.debit <= d.saldo) return "debit";
  return "saldo";
}

interface AmountRow {
  idx: number;
  date: string | null;
  docNumber: string | null;
  inline: string;
  movementCents: number | null;
  movementCol: Col | null;
  balanceCents: number | null;
}

function parseAmountRow(line: string, a: Anchors): AmountRow | null {
  const toks: { val: string; end: number; col: Col }[] = [];
  let m: RegExpExecArray | null;
  DEC.lastIndex = 0;
  while ((m = DEC.exec(line))) toks.push({ val: m[0], end: m.index + m[0].length, col: nearestCol(m.index + m[0].length, a) });
  if (toks.length === 0) return null;

  const saldoTok = toks.find((t) => t.col === "saldo") ?? null;
  const movTok = toks.find((t) => t.col === "credit" || t.col === "debit") ?? null;

  const dm = line.match(DATE);
  const date = dm ? isoDate(dm[1], dm[2], dm[3]) : null;

  // Docto: run de dígitos na coluna Docto. (entre histórico e valores) — nunca hora.
  // Preserva zeros à esquerda (é string). Ancorado na coluna, não no "último run".
  let docNumber: string | null = null;
  const doctoRegion = line.slice(a.historicoEnd, Math.max(a.historicoEnd, a.credit - 4));
  const digitRuns = [...doctoRegion.matchAll(/(\d{4,})/g)];
  if (digitRuns.length) docNumber = digitRuns[0][1];

  // Texto inline do histórico (col ~18 até o início da coluna Docto.), sem a data.
  const inline = line.slice(18, a.historicoEnd).trim();

  return {
    idx: -1,
    date,
    docNumber,
    inline,
    movementCents: movTok ? brlToCents(movTok.val) : null,
    movementCol: movTok ? movTok.col : null,
    balanceCents: saldoTok ? brlToCents(saldoTok.val) : null,
  };
}

function hasSaldoValue(line: string, a: Anchors): boolean {
  DEC.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DEC.exec(line))) if (nearestCol(m.index + m[0].length, a) === "saldo") return true;
  return false;
}

/** Descrição-only: linha não-ruído, sem valores decimais. */
function descText(line: string): string | null {
  if (isNoise(line)) return null;
  DEC.lastIndex = 0;
  if (DEC.test(line)) return null;
  const t = line.trim();
  return t || null;
}

export function parseBradesco(fullText: string): ParsedStatement {
  const allLines = fullText.split("\n");

  const initialAnchors = findAnchors(allLines);
  if (!initialAnchors) {
    return { layoutId: "bradesco_mobile_account_v1", items: [], openingBalance: null, timePrecision: "date", balanceGranularity: "TRANSACTION", status: "EXTRACTION_EMPTY" };
  }
  let anchors: Anchors = initialAnchors;

  // Data de GERAÇÃO do extrato ("Data: DD/MM/AAAA - HHhMM"). Lançamentos com data
  // POSTERIOR são futuros/agendados — típico da seção final "Últimos Lançamentos"
  // com MORA de cartão/crédito pessoal — e NÃO entram no saldo ATUAL da conta.
  const gm = fullText.match(/Data:\s*(\d{2})\/(\d{2})\/(\d{4})/);
  const genDate = gm ? `${gm[3]}-${gm[2]}-${gm[1]}` : null;

  const items: ParsedItem[] = [];
  let currentDate: string | null = null;
  let openingBalance: number | null = null;
  // Totais da ÚLTIMA seção REAL (antes de qualquer lançamento futuro) = prova
  // independente do saldo final. A conta pode ter a seção principal + "Últimos
  // Lançamentos" (continuação real, mesma cadeia de saldo): ambas entram.
  let lastRealTotal: { credit?: number; debit?: number; saldo?: number } | undefined;
  let sawFuture = false;

  for (let i = 0; i < allLines.length; i++) {
    const ln = allLines[i];
    // Novo cabeçalho de colunas → nova SEÇÃO: recalcula as posições (Crédito/Débito/
    // Saldo) para esta seção. Sem isso, os valores da 2ª seção caem na coluna errada.
    const hdr = parseHeaderAnchors(ln);
    if (hdr) { anchors = hdr; continue; }
    // "Total" da seção — crédito/débito/saldo declarados (não é transação). Captura
    // enquanto não vimos futuro (a "Total" da seção futura/MORA é descartada).
    if (/^\s*Total\b/i.test(ln)) {
      if (!sawFuture) {
        const nums = [...ln.matchAll(DEC)].map((mm) => ({ end: mm.index! + mm[0].length, cents: brlToCents(mm[0]) }));
        lastRealTotal = {
          credit: nums.find((n) => nearestCol(n.end, anchors) === "credit")?.cents,
          debit: nums.find((n) => nearestCol(n.end, anchors) === "debit")?.cents,
          saldo: nums.find((n) => nearestCol(n.end, anchors) === "saldo")?.cents,
        };
      }
      continue;
    }
    if (isNoise(ln) || !hasSaldoValue(ln, anchors)) continue;
    const row = parseAmountRow(ln, anchors);
    if (!row) continue;
    if (row.date) currentDate = row.date;

    // COD. LANC. 0 → abertura (1ª ocorrência) ou continuação de seção (demais: ignora
    // — é o saldo carregado da seção anterior, não uma transação nem nova abertura).
    if (/COD\.?\s*LANC\.?\s*0\b/i.test(row.inline) || /COD\.?\s*LANC\.?\s*0\b/i.test(ln)) {
      if (openingBalance == null && row.balanceCents != null) openingBalance = centsToBRL(row.balanceCents);
      continue;
    }
    if (row.movementCents == null || row.movementCol === "saldo" || row.movementCol == null) continue;

    // Futuro (data > geração): seção agendada/MORA → não entra no saldo. Marca sawFuture
    // (para descartar a "Total" da seção futura) e pula. Futuro é sempre trailing.
    const d = currentDate ?? row.date;
    if (genDate && d && d > genDate) { sawFuture = true; continue; }

    // Descrição: linha(s) de tipo (acima) + inline + detalhe (abaixo), até linha não-texto.
    const above: string[] = [];
    for (let j = i - 1; j >= 0; j--) { const t = descText(allLines[j]); if (t == null) break; above.unshift(t); }
    const below: string[] = [];
    for (let j = i + 1; j < allLines.length; j++) { const t = descText(allLines[j]); if (t == null) break; below.push(t); }
    const description = [...above, row.inline, ...below]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" — ")
      .replace(/\s{2,}/g, " ")
      .slice(0, 240);

    items.push({
      date: currentDate ?? row.date ?? "",
      time: null,
      amount: centsToBRL(Math.abs(row.movementCents)),
      type: row.movementCol === "credit" ? "income" : "expense",
      description: description || "Lançamento Bradesco",
      docNumber: row.docNumber,
      balanceAfter: row.balanceCents != null ? centsToBRL(row.balanceCents) : null,
      directionEvidence: "credit_debit_column",
    });
  }

  const documentTotals: ParsedStatement["documentTotals"] | undefined = lastRealTotal ? {
    credit: lastRealTotal.credit != null ? centsToBRL(lastRealTotal.credit) : undefined,
    debit: lastRealTotal.debit != null ? centsToBRL(lastRealTotal.debit) : undefined,
    finalBalance: lastRealTotal.saldo != null ? centsToBRL(lastRealTotal.saldo) : undefined,
  } : undefined;

  return {
    layoutId: "bradesco_mobile_account_v1",
    items,
    openingBalance,
    timePrecision: "date",
    balanceGranularity: "TRANSACTION",
    documentTotals,
    status: items.length ? "OK" : "EXTRACTION_EMPTY",
  };
}
