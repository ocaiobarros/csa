// Parser text-first DETERMINÍSTICO do "Extrato de Conta Corrente" do Banco do Brasil (PDF).
// Colunas: Dia (DD/MM/YYYY) | Lote | Documento | Histórico (multi-linha) | Valor com
// sinal explícito (+)/(-). Regras (fonte da verdade = o próprio documento):
//  - (+) = ENTRADA, (-) = SAÍDA. O sinal impresso tem PRECEDÊNCIA absoluta (§38).
//    Nunca inferimos direção; linha sem sinal não vira lançamento.
//  - Saldos ("Saldo Anterior" com data = abertura; "Saldo do dia" e "SALDO" final =
//    checkpoints) NUNCA viram transação (§41). O SINAL do saldo é respeitado
//    (cheque especial → saldo negativo).
//  - Histórico é multi-linha: a linha-TIPO precede a âncora; o detalhe
//    "DD/MM HH:MM CONTRAPARTE" pode vir na âncora ou nas linhas seguintes.
//  - Hora da OPERAÇÃO (HH:MM válida 00–23) é preservada só quando o dia da operação
//    == dia do lançamento; a data da coluna Dia é sempre a autoridade (§40).
//  - A tabela termina em "Informações Adicionais": CET/IOF/limite NÃO são
//    lançamentos (§51).
// FAIL-CLOSED: o SALDO final entra como checkpoint (a equação global reconcilia no
// gate de produção) e, sem NENHUM checkpoint, a extração é tratada como vazia
// (não commita sem prova de saldo).
// Trabalha em CENTAVOS internamente; expõe reais na fronteira (ParsedStatement).
import { ParsedStatement, ParsedItem, brlToCents, centsToBRL, type Direction } from "./types";

const RE_ANCHOR = /^\s*(\d{2}\/\d{2}\/\d{4})\s+(.*?)\s+([\d.]+,\d{2})\s*\(([+-])\)\s*$/;
const RE_SALDO_DIA = /^\s*Saldo do dia\s+([\d.]+,\d{2})\s*\(([+-])\)\s*$/i;
const RE_SALDO_FINAL_NODATE = /^\s*SALDO\s+([\d.]+,\d{2})\s*\(([+-])\)\s*$/i;
const RE_OP_TIME = /(\d{2}\/\d{2})\s+((?:[01]\d|2[0-3]):[0-5]\d)\b/; // hora válida 00:00–23:59
const RE_HEADER = /^(Extrato de Conta Corrente|Cliente\b|Per[íi]odo:|Lan[çc]amentos|Dia\s+Lote\s+Documento)/i;
const RE_SALDO_ANY = /^saldo\b/i;        // rótulo de saldo NO INÍCIO do histórico (não "saldo" no meio de um detalhe)
const RE_SALDO_ANTERIOR = /^saldo anterior/i;

const isoDate = (br: string): string => {
  const [d, m, y] = br.split("/");
  return `${y}-${m}-${d}`;
};
const dayOf = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`; // YYYY-MM-DD → DD/MM
const signedCents = (amountStr: string, sign: string) => brlToCents(amountStr) * (sign === "-" ? -1 : 1);

interface Tx {
  date: string;
  sign: "+" | "-";
  cents: number; // magnitude positiva; direção vem do sinal
  doc: string | null;
  type: string;
  detailParts: string[];
}

export function parseBancoDoBrasil(text: string): ParsedStatement {
  const allLines = text.split(/\r?\n/);

  // Recorta a seção de lançamentos: da 1ª "Lançamentos" até "Informações Adicionais".
  let start = 0;
  for (let i = 0; i < allLines.length; i++) {
    if (/^\s*Lan[çc]amentos\s*$/i.test(allLines[i])) { start = i + 1; break; }
  }
  let end = allLines.length;
  for (let i = start; i < allLines.length; i++) {
    if (/^\s*Informa[çc][õo]es Adicionais/i.test(allLines[i])) { end = i; break; }
  }
  const lines = allLines.slice(start, end);

  const items: ParsedItem[] = [];
  const checkpoints: { key: string; balance: number }[] = [];
  let openingCents: number | null = null;
  let finalCents: number | null = null;
  let creditCents = 0;
  let debitCents = 0;

  let lastDate = "";
  let pendingType = "";
  let cur: Tx | null = null;

  const pushCheckpoint = (key: string, cents: number) => {
    if (key) checkpoints.push({ key, balance: centsToBRL(cents) });
  };

  const nextNonEmptyIsAnchor = (from: number): boolean => {
    for (let j = from; j < lines.length; j++) {
      const t = lines[j];
      if (!t.trim()) continue;
      if (RE_HEADER.test(t.trim())) continue; // pula cabeçalho repetido (quebra de página)
      return RE_ANCHOR.test(t);
    }
    return false;
  };

  const flush = () => {
    if (!cur) return;
    const detail = cur.detailParts.join(" ").replace(/\s+/g, " ").trim();
    const description = [cur.type, detail].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    const type: Direction = cur.sign === "+" ? "income" : "expense";
    // Hora da operação: só quando o dia da operação == dia do lançamento (não cruza datetime).
    let time: string | null = null;
    const m = detail.match(RE_OP_TIME);
    if (m && m[1] === dayOf(cur.date)) time = m[2];
    if (cur.sign === "+") creditCents += cur.cents; else debitCents += cur.cents;
    items.push({
      date: cur.date,
      time,
      amount: centsToBRL(cur.cents),
      type,
      description: description || "(sem histórico)",
      docNumber: cur.doc,
      balanceAfter: null, // saldo só por DIA (checkpoints), não por linha
      directionEvidence: "signed_paren", // vocabulário estável (sinal (+)/(-) do BB)
      balanceAffecting: true,
    });
    cur = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (RE_HEADER.test(trimmed)) continue;

    // "Saldo do dia" / "SALDO" SEM data (linha indentada com valor).
    const saldoDia = line.match(RE_SALDO_DIA);
    if (saldoDia) { flush(); pushCheckpoint(lastDate, signedCents(saldoDia[1], saldoDia[2])); continue; }
    const saldoFinalND = line.match(RE_SALDO_FINAL_NODATE);
    if (saldoFinalND) { flush(); finalCents = signedCents(saldoFinalND[1], saldoFinalND[2]); pushCheckpoint(lastDate, finalCents); continue; }

    const anchor = line.match(RE_ANCHOR);
    if (anchor) {
      const [, dateBr, middle, amountStr, sign] = anchor;
      const iso = isoDate(dateBr);
      // Linha de SALDO com data (Saldo Anterior/SALDO/Saldo do dia com data): NUNCA transação.
      if (RE_SALDO_ANY.test(middle.trim())) {
        flush();
        const c = signedCents(amountStr, sign);
        if (RE_SALDO_ANTERIOR.test(middle)) {
          openingCents = c; // abertura (base da reconciliação)
        } else {
          if (/^\s*saldo\s*$/i.test(middle)) finalCents = c; // "SALDO" final
          pushCheckpoint(iso, c); // "Saldo do dia" com data ou SALDO final → checkpoint
        }
        lastDate = iso;
        continue;
      }
      // Transação: middle = "<lote> <doc> [detalhe inline]". Direção = sinal (precedência).
      flush();
      const cols = middle.trim().split(/\s{2,}/).filter(Boolean);
      let seenLote = false;
      let doc: string | null = null;
      const rest: string[] = [];
      for (const c of cols) {
        if (!seenLote && /^\d+$/.test(c)) { seenLote = true; continue; }   // lote (descartado no modelo atual)
        if (doc === null && /^\d+$/.test(c)) { doc = c; continue; }        // documento
        rest.push(c);
      }
      cur = { date: iso, sign: sign as "+" | "-", cents: brlToCents(amountStr), doc, type: pendingType, detailParts: rest };
      pendingType = "";
      lastDate = iso;
      continue;
    }

    // Linha de texto indentada (sem data/valor): TIPO da próxima transação (lookahead
    // encontra âncora) ou CONTINUAÇÃO da atual. Linhas "parecidas com lançamento" que
    // não casaram (ex.: sem sinal) não viram transação — fail-closed (a matemática do
    // saldo detecta a omissão).
    if (nextNonEmptyIsAnchor(i + 1)) {
      flush();
      pendingType = trimmed;
    } else if (cur) {
      cur.detailParts.push(trimmed);
    }
  }
  flush();

  // FAIL-CLOSED: exige EVIDÊNCIA MÍNIMA de saldo — abertura (base da reconciliação)
  // E ao menos um checkpoint. Sem abertura, o reconciliador DAY marca o 1º intervalo
  // como NOT_AVAILABLE (não CONFLICT) e commitaria sem prova. Sem isso → extração
  // vazia (o gate bloqueia; vai para revisão).
  const noBalanceEvidence = items.length > 0 && (openingCents == null || checkpoints.length === 0);

  return {
    layoutId: "banco_do_brasil_extrato_v1",
    items: noBalanceEvidence ? [] : items,
    openingBalance: openingCents == null ? null : centsToBRL(openingCents),
    timePrecision: "minute",
    balanceGranularity: "DAY",
    documentTotals: {
      credit: centsToBRL(creditCents),
      debit: centsToBRL(debitCents),
      finalBalance: finalCents == null ? undefined : centsToBRL(finalCents),
    },
    checkpoints,
    status: !noBalanceEvidence && items.length > 0 ? "OK" : "EXTRACTION_EMPTY",
  };
}
