// Fonte única da verdade para datas "locais" do produto (Campo Grande/MS).
// Campo Grande é UTC-4 fixo (não observa horário de verão desde 2019), então
// um offset fixo é correto e determinístico.
//
// REGRA: gravação e consulta de transações usam a MESMA noção de "hoje local".
// Assim "gastei hoje" e "quanto gastei hoje?" nunca divergem por causa do
// fuso do servidor/banco (que costuma ser UTC).

import { config } from "../config";

const TZ = config.tzOffsetHours;

// "Agora" deslocado para o horário local (para extrair componentes de data via UTC).
export function localNow(): Date {
  return new Date(Date.now() + TZ * 3600 * 1000);
}

// Data local de hoje em YYYY-MM-DD.
export function localTodayISO(): string {
  return localNow().toISOString().slice(0, 10);
}

// Data local de ontem em YYYY-MM-DD.
export function localYesterdayISO(): string {
  const n = localNow();
  n.setUTCDate(n.getUTCDate() - 1);
  return n.toISOString().slice(0, 10);
}

// Limites do mês local (primeiro/último dia) + nome do mês em pt-BR.
export function monthBoundsLocal(): { firstISO: string; lastISO: string; monthName: string } {
  const n = localNow();
  const first = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1));
  const last = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 0));
  return {
    firstISO: first.toISOString().slice(0, 10),
    lastISO: last.toISOString().slice(0, 10),
    monthName: first.toLocaleDateString("pt-BR", { month: "long", timeZone: "UTC" }),
  };
}

// Janela UTC [início, fim) correspondente ao "dia de hoje" local.
export function todayWindowUTC(): { startISO: string; endISO: string } {
  const local = localNow();
  const startUTC = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), -TZ, 0, 0));
  const endUTC = new Date(startUTC.getTime() + 24 * 3600 * 1000);
  return { startISO: startUTC.toISOString(), endISO: endUTC.toISOString() };
}

// Converte um horário local (h,m) do dia de `dueLocalDate` para o timezone.
export function tzOffsetHours(): number {
  return TZ;
}
