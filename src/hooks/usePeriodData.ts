import { useMemo } from "react";
import {
  startOfMonth,
  endOfMonth,
  startOfWeek,
  endOfWeek,
  startOfDay,
  endOfDay,
  eachDayOfInterval,
  format,
  isWithinInterval,
  parseISO,
  subMonths,
  addMonths,
} from "date-fns";
import { ptBR } from "date-fns/locale";
import type { Transaction } from "@/hooks/useTransactions";

export type PeriodMode = "day" | "week" | "month";

export interface DayPoint {
  date: string; // ISO short
  label: string;
  incomeRealized: number;
  expenseRealized: number;
  incomePlanned: number;
  expensePlanned: number;
  balanceRealized: number; // cumulative
  balanceProjected: number; // cumulative incl planned
}

export interface PeriodAggregate {
  start: Date;
  end: Date;
  label: string;
  rangeLabel: string;
  prevStart: Date;
  prevEnd: Date;
  // Realized totals
  incomeRealized: number;
  expenseRealized: number;
  result: number;
  resultPrev: number;
  // Planned totals (a receber / a pagar)
  incomePlanned: number;
  expensePlanned: number;
  // Series
  series: DayPoint[];
  // Categories (expenses)
  expensesByCategory: { category: string; paid: number; toPay: number }[];
}

export function getPeriodRange(mode: PeriodMode, anchor: Date) {
  if (mode === "day") return { start: startOfDay(anchor), end: endOfDay(anchor) };
  if (mode === "week")
    return {
      start: startOfWeek(anchor, { weekStartsOn: 1 }),
      end: endOfWeek(anchor, { weekStartsOn: 1 }),
    };
  return { start: startOfMonth(anchor), end: endOfMonth(anchor) };
}

export function shiftAnchor(mode: PeriodMode, anchor: Date, dir: 1 | -1) {
  if (mode === "day") {
    const d = new Date(anchor);
    d.setDate(d.getDate() + dir);
    return d;
  }
  if (mode === "week") {
    const d = new Date(anchor);
    d.setDate(d.getDate() + dir * 7);
    return d;
  }
  return dir > 0 ? addMonths(anchor, 1) : subMonths(anchor, 1);
}

export function usePeriodData(
  transactions: Transaction[],
  mode: PeriodMode,
  anchor: Date
): PeriodAggregate {
  return useMemo(() => {
    const { start, end } = getPeriodRange(mode, anchor);
    const periodMs = end.getTime() - start.getTime();
    const prevEnd = new Date(start.getTime() - 1);
    const prevStart = new Date(prevEnd.getTime() - periodMs);

    const inRange = (iso: string, s: Date, e: Date) => {
      const d = parseISO(iso);
      return isWithinInterval(d, { start: s, end: e });
    };

    let incomeRealized = 0;
    let expenseRealized = 0;
    let incomePlanned = 0;
    let expensePlanned = 0;
    let resultPrev = 0;

    const catMap = new Map<string, { paid: number; toPay: number }>();

    transactions.forEach((t) => {
      const isPlanned = t.status === "planned";
      const dateRef = isPlanned && t.due_date ? t.due_date : t.transaction_date;
      const amt = Number(t.amount);

      if (inRange(dateRef, start, end)) {
        if (isPlanned) {
          if (t.type === "income") incomePlanned += amt;
          else expensePlanned += amt;
        } else {
          if (t.type === "income") incomeRealized += amt;
          else expenseRealized += amt;
        }
        if (t.type === "expense") {
          const c = catMap.get(t.category) ?? { paid: 0, toPay: 0 };
          if (isPlanned) c.toPay += amt;
          else c.paid += amt;
          catMap.set(t.category, c);
        }
      } else if (!isPlanned && inRange(dateRef, prevStart, prevEnd)) {
        if (t.type === "income") resultPrev += amt;
        else resultPrev -= amt;
      }
    });

    // Daily series
    const days = eachDayOfInterval({ start, end });
    let cumReal = 0;
    let cumProj = 0;
    const series: DayPoint[] = days.map((d) => {
      const key = format(d, "yyyy-MM-dd");
      const dayTx = transactions.filter((t) => {
        const ref = t.status === "planned" && t.due_date ? t.due_date : t.transaction_date;
        return ref === key;
      });
      let iR = 0,
        eR = 0,
        iP = 0,
        eP = 0;
      dayTx.forEach((t) => {
        const a = Number(t.amount);
        if (t.status === "planned") {
          if (t.type === "income") iP += a;
          else eP += a;
        } else {
          if (t.type === "income") iR += a;
          else eR += a;
        }
      });
      cumReal += iR - eR;
      cumProj += iR - eR + iP - eP;
      return {
        date: key,
        label: format(d, mode === "month" ? "dd MMM" : "dd/MM", { locale: ptBR }),
        incomeRealized: iR,
        expenseRealized: eR,
        incomePlanned: iP,
        expensePlanned: eP,
        balanceRealized: cumReal,
        balanceProjected: cumProj,
      };
    });

    const result = incomeRealized - expenseRealized;

    const expensesByCategory = Array.from(catMap.entries())
      .map(([category, v]) => ({ category, paid: v.paid, toPay: v.toPay }))
      .sort((a, b) => b.paid + b.toPay - (a.paid + a.toPay));

    const label =
      mode === "month"
        ? format(start, "MMMM", { locale: ptBR })
        : mode === "week"
        ? `Semana ${format(start, "dd/MM", { locale: ptBR })}`
        : format(start, "dd 'de' MMMM", { locale: ptBR });

    const rangeLabel = `${format(start, "dd/MM/yyyy", { locale: ptBR })} até ${format(
      end,
      "dd/MM/yyyy",
      { locale: ptBR }
    )}`;

    return {
      start,
      end,
      label: label.charAt(0).toUpperCase() + label.slice(1),
      rangeLabel,
      prevStart,
      prevEnd,
      incomeRealized,
      expenseRealized,
      result,
      resultPrev,
      incomePlanned,
      expensePlanned,
      series,
      expensesByCategory,
    };
  }, [transactions, mode, anchor]);
}

export const fmtBRL = (v: number) =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });