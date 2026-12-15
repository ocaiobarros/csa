// Cotação do dólar (USD/BRL) via AwesomeAPI — pública, sem chave, focada em BRL.
// Dado FACTUAL vindo da fonte; nunca é inventado. Em falha, retorna null e a
// mensagem do dia sai sem a linha do dólar.

import { logger } from "../logger";

export interface UsdRate {
  bid: number; // cotação atual (R$)
  pctChange: number; // variação % no dia
}

export async function fetchUsdBrl(): Promise<UsdRate | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch("https://economia.awesomeapi.com.br/last/USD-BRL", {
      signal: ctrl.signal,
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { USDBRL?: { bid?: string; pctChange?: string } };
    const bid = Number(json.USDBRL?.bid);
    const pctChange = Number(json.USDBRL?.pctChange);
    if (!Number.isFinite(bid) || bid <= 0) return null;
    return { bid, pctChange: Number.isFinite(pctChange) ? pctChange : 0 };
  } catch (err) {
    logger.warn({ err }, "FX: falha ao buscar USD/BRL");
    return null;
  } finally {
    clearTimeout(timer);
  }
}
