// Parser text-first do "Extrato por Período" (app mobile CAIXA) → ParsedStatement.
// Delega o trabalho pesado ao núcleo determinístico em lib/caixaExtrato (testável
// isolado). Aqui só ADAPTAMOS ao contrato do pipeline: itens em reais, direção pelo
// sinal, granularidade DAY com checkpoints por "Saldo do dia" e opening = "Saldo
// Anterior". O write-path reconcilia por DIA (bloqueia commit se algum dia não fechar).
import { ParsedStatement, centsToBRL } from "./types";
import { parseCaixaExtratoPeriodo as parseCore, CAIXA_PROFILE } from "../../lib/caixaExtrato";

export function parseCaixaExtratoPeriodoMobile(text: string): ParsedStatement {
  const ex = parseCore(text);
  const items = ex.lancamentos.map((l) => ({
    date: l.date,
    time: null,
    amount: centsToBRL(l.amountCents),
    type: l.type,
    description: l.descriptionFull,
    docNumber: l.documento,
    balanceAfter: null,                                  // só há saldo por DIA, não por linha
    directionEvidence: `signed_amount:${CAIXA_PROFILE}`, // sinal −/+ do próprio extrato
    balanceAffecting: true,
  }));
  return {
    layoutId: "caixa_extrato_periodo_mobile",
    items,
    openingBalance: ex.openingBalanceCents == null ? null : centsToBRL(ex.openingBalanceCents),
    timePrecision: "date",
    balanceGranularity: "DAY",
    documentTotals: {
      debit: centsToBRL(ex.reconciliation.totalDebitosCents),
      credit: centsToBRL(ex.reconciliation.totalCreditosCents),
      finalBalance: centsToBRL(ex.reconciliation.saldoFinalCents),
    },
    checkpoints: ex.dias.map((d) => ({ key: d.date, balance: centsToBRL(d.saldoDoDiaCents) })),
    status: items.length > 0 ? "OK" : "EXTRACTION_EMPTY",
  };
}
