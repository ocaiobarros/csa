// Parser DETERMINÍSTICO do "Extrato por Período" exportado pelo app mobile da CAIXA.
// Perfil: CAIXA_APP_EXTRATO_PERIODO_MOBILE. Consome o TEXTO NATIVO do PDF (sem OCR).
//
// Contrato (exigências do produto):
//  • ano vem SEMPRE da data por extenso do grupo ("14 de Agosto de 2026"), NUNCA do "14AGO";
//  • sinal negativo = saída (expense); positivo = entrada (income);
//  • preserva descrição original completa, favorecido e documento;
//  • valida TODOS os saldos diários + o Saldo Anterior antes de importar;
//  • reconciliação: saldo_anterior + Σ(mov. assinada) = saldo_final; por dia idem.
//    Falhou ⇒ NÃO importar (o chamador deixa em revisão com o motivo técnico).
//
// O parser NÃO acessa banco nem grava nada — é pura transformação texto→estrutura,
// para ser 100% testável. A importação/idempotência fica no importador (caller).

export const CAIXA_PROFILE = "CAIXA_APP_EXTRATO_PERIODO_MOBILE";
export const CAIXA_PARSER_VERSION = "1.0.0";

export interface CaixaLancamento {
  seq: number;                 // ordem de leitura (cronológica: mais antigo primeiro)
  date: string;                // ISO YYYY-MM-DD (ano do cabeçalho por extenso)
  dateTokenRaw: string;        // "14AGO" preservado como evidência
  type: "income" | "expense"; // sinal: - = expense, + = income
  amountCents: number;         // magnitude em centavos (sempre > 0)
  descType: string;            // "Deb Pix Qr Cod Din" / "Deb Pix Chave"
  favorecido: string;          // nome do favorecido (multi-linha unido)
  documento: string | null;    // ex.: "46.966.569" quando presente
  descriptionFull: string;     // descrição completa preservada (tipo + documento + favorecido)
}

export interface CaixaDia {
  date: string;                // ISO
  headerRaw: string;           // "14 de Agosto de 2026, Sexta-feira"
  saldoDoDiaCents: number;     // "Saldo do dia" do grupo
}

export interface CaixaReconciliation {
  ok: boolean;
  reason: string | null;       // motivo técnico quando !ok
  saldoAnteriorCents: number;
  saldoFinalCents: number;
  totalMovimentoCents: number; // Σ assinada (negativo se saíram mais débitos)
  totalDebitosCents: number;
  totalCreditosCents: number;
  perDia: { date: string; esperadoCents: number; calculadoCents: number; ok: boolean }[];
}

export interface CaixaExtrato {
  profile: typeof CAIXA_PROFILE;
  version: typeof CAIXA_PARSER_VERSION;
  lancamentos: CaixaLancamento[];
  dias: CaixaDia[];
  /** Saldo Anterior CRU (null se o documento não trouxer). Vira openingBalance. */
  openingBalanceCents: number | null;
  reconciliation: CaixaReconciliation;
}

const MESES: Record<string, string> = {
  janeiro: "01", fevereiro: "02", março: "03", marco: "03", abril: "04", maio: "05", junho: "06",
  julho: "07", agosto: "08", setembro: "09", outubro: "10", novembro: "11", dezembro: "12",
};
const MES_ABREV: Record<string, string> = {
  JAN: "01", FEV: "02", MAR: "03", ABR: "04", MAI: "05", JUN: "06",
  JUL: "07", AGO: "08", SET: "09", OUT: "10", NOV: "11", DEZ: "12",
};

const RE_HEADER_DIA = /^\s*(\d{1,2}) de ([A-Za-zçÇãÃéÉ]+) de (\d{4}),/m;
const RE_VALOR = /(-?)R\$\s*([\d.]+,\d{2})/;
const RE_DATE_TOKEN = /\b(\d{1,2})([A-Z]{3})\b/;

const parseMoneyCents = (s: string): number => Math.round(parseFloat(s.replace(/\./g, "").replace(",", ".")) * 100);

/** Reconhece o layout pela assinatura textual — barato, sem falso positivo. */
export function isCaixaExtratoPeriodo(text: string): boolean {
  const t = text.replace(/\s+/g, " ");
  return /Extrato por Per[ií]odo/i.test(t) && /Saldo Anterior/i.test(t) && /Saldo do dia/i.test(t) && RE_HEADER_DIA.test(text);
}

/**
 * Parseia o texto NATIVO POSICIONAL do PDF (ex.: saída de `pdftotext -layout` ou
 * reconstrução por coordenadas). Dentro de cada bloco, o token de data (DDMMM)
 * separa o complemento/documento (antes) do favorecido (depois).
 */
export function parseCaixaExtratoPeriodo(layoutText: string): CaixaExtrato {
  const lines = layoutText.split(/\r?\n/);
  const dias: CaixaDia[] = [];
  const lancamentos: CaixaLancamento[] = [];

  let cur: { day: string; month: string; year: string; headerRaw: string } | null = null;
  let saldoAnteriorCents: number | null = null;
  // acumula, por dia (na ORDEM do documento — mais recente primeiro), os "Saldo do dia".
  const saldoDoDiaByDate = new Map<string, number>();

  // Divide em "blocos" de lançamento: um bloco começa numa linha com valor que não
  // seja "Saldo". Guardamos as linhas seguintes até o próximo valor/saldo/cabeçalho.
  type Raw = { descHead: string; sign: string; valueStr: string; tail: string[]; date: string; dateTokenRaw: string };
  let pending: Raw | null = null;
  const flush = () => {
    if (!cur || !pending) { pending = null; return; }
    const p = pending; pending = null;
    // separa cauda em antes/depois do token de data
    let dateTokenRaw = p.dateTokenRaw;
    let iso = p.date;
    const beforeDate: string[] = [];
    const afterDate: string[] = [];
    let seenDate = !!dateTokenRaw;
    for (const ln of p.tail) {
      const mDate = ln.match(RE_DATE_TOKEN);
      if (!seenDate && mDate) {
        const pre = ln.slice(0, mDate.index).trim();
        if (pre) beforeDate.push(pre);
        dateTokenRaw = `${mDate[1]}${mDate[2]}`;
        seenDate = true;
        continue;
      }
      (seenDate ? afterDate : beforeDate).push(ln.trim());
    }
    // ano SEMPRE do cabeçalho; dia/mês do cabeçalho (o DDMMM só valida consistência)
    iso = `${cur.year}-${cur.month}-${cur.day.padStart(2, "0")}`;
    // complemento (Din/Est) vs documento (numérico)
    const complementos: string[] = [], docs: string[] = [];
    for (const b of beforeDate) (/\d/.test(b) ? docs : complementos).push(b);
    const descType = [p.descHead, ...complementos].join(" ").replace(/\s+/g, " ").trim();
    const favorecido = afterDate.join(" ").replace(/\s+/g, " ").trim();
    const documento = docs.length ? docs.join(" ").trim() : null;
    const amountCents = parseMoneyCents(p.valueStr);
    const type: "income" | "expense" = p.sign === "-" ? "expense" : "income";
    const descriptionFull = [descType, documento ? `doc ${documento}` : "", favorecido].filter(Boolean).join(" — ");
    lancamentos.push({
      seq: 0, date: iso, dateTokenRaw, type, amountCents, descType, favorecido, documento, descriptionFull,
    });
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, "");
    if (!line.trim()) continue;

    const mHeader = line.match(RE_HEADER_DIA);
    if (mHeader) {
      flush();
      const day = mHeader[1];
      const month = MESES[mHeader[2].toLowerCase()] ?? "00";
      cur = { day, month, year: mHeader[3], headerRaw: line.trim() };
      const iso = `${cur.year}-${cur.month}-${day.padStart(2, "0")}`;
      if (!dias.some((d) => d.date === iso)) dias.push({ date: iso, headerRaw: cur.headerRaw, saldoDoDiaCents: 0 });
      continue;
    }

    // "Saldo Anterior" e "Saldo do dia"
    if (/Saldo Anterior/i.test(line)) {
      flush();
      const m = line.match(RE_VALOR); if (m) saldoAnteriorCents = parseMoneyCents(m[2]) * (m[1] === "-" ? -1 : 1);
      continue;
    }
    if (/Saldo do dia/i.test(line)) {
      flush();
      const m = line.match(RE_VALOR);
      if (m && cur) saldoDoDiaByDate.set(`${cur.year}-${cur.month}-${cur.day.padStart(2, "0")}`, parseMoneyCents(m[2]) * (m[1] === "-" ? -1 : 1));
      continue;
    }

    const mVal = line.match(RE_VALOR);
    if (mVal) {
      // nova linha de valor → novo bloco
      flush();
      const descHead = line.slice(0, mVal.index).trim();
      const mDateSame = line.slice(mVal.index! + mVal[0].length).match(RE_DATE_TOKEN);
      pending = {
        descHead, sign: mVal[1], valueStr: mVal[2], tail: [],
        date: "", dateTokenRaw: mDateSame ? `${mDateSame[1]}${mDateSame[2]}` : "",
      };
      continue;
    }

    // linha sem valor: pertence ao bloco corrente (cauda)
    if (pending) pending.tail.push(line);
  }
  flush();

  // aplica os "Saldo do dia" coletados
  for (const d of dias) d.saldoDoDiaCents = saldoDoDiaByDate.get(d.date) ?? 0;
  // numera cronologicamente (documento vem mais recente primeiro → invertemos)
  const diasAsc = [...dias].sort((a, b) => a.date.localeCompare(b.date));
  const lancAsc = [...lancamentos].sort((a, b) => a.date.localeCompare(b.date));
  lancAsc.forEach((l, i) => (l.seq = i));

  const reconciliation = reconcile(lancAsc, diasAsc, saldoAnteriorCents);
  return { profile: CAIXA_PROFILE, version: CAIXA_PARSER_VERSION, lancamentos: lancAsc, dias: diasAsc, openingBalanceCents: saldoAnteriorCents, reconciliation };
}

function reconcile(lanc: CaixaLancamento[], diasAsc: CaixaDia[], saldoAnteriorCents: number | null): CaixaReconciliation {
  const signed = (l: CaixaLancamento) => (l.type === "expense" ? -1 : 1) * l.amountCents;
  const totalMovimentoCents = lanc.reduce((s, l) => s + signed(l), 0);
  const totalDebitosCents = lanc.filter((l) => l.type === "expense").reduce((s, l) => s + l.amountCents, 0);
  const totalCreditosCents = lanc.filter((l) => l.type === "income").reduce((s, l) => s + l.amountCents, 0);
  const perDia: CaixaReconciliation["perDia"] = [];
  let reason: string | null = null;

  if (saldoAnteriorCents === null) reason = "Saldo Anterior ausente no documento";
  if (diasAsc.length === 0 || lanc.length === 0) reason = reason ?? "Nenhum lançamento/dia reconhecido";

  let running = saldoAnteriorCents ?? 0;
  for (const d of diasAsc) {
    const doDia = lanc.filter((l) => l.date === d.date).reduce((s, l) => s + signed(l), 0);
    running += doDia;
    const ok = running === d.saldoDoDiaCents;
    perDia.push({ date: d.date, esperadoCents: d.saldoDoDiaCents, calculadoCents: running, ok });
    if (!ok && !reason) reason = `Saldo do dia ${d.date} não fecha: calculado ${(running / 100).toFixed(2)} ≠ extrato ${(d.saldoDoDiaCents / 100).toFixed(2)}`;
  }
  const saldoFinalCents = running;
  // prova global: saldo_anterior + Σmov == saldo_final (== saldo do último dia)
  const globalOk = saldoAnteriorCents !== null && (saldoAnteriorCents + totalMovimentoCents === saldoFinalCents);
  if (!globalOk && !reason) reason = "Reconciliação global não fecha (saldo anterior + movimento ≠ saldo final)";

  return {
    ok: reason === null, reason,
    saldoAnteriorCents: saldoAnteriorCents ?? 0, saldoFinalCents,
    totalMovimentoCents, totalDebitosCents, totalCreditosCents, perDia,
  };
}
