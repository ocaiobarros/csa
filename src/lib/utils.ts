import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Interpreta uma data do backend como data LOCAL, sem susto de fuso.
 * "YYYY-MM-DD" com `new Date()` seria lido em UTC, e um gasto do dia 1º cairia
 * no mês anterior no fuso -04. Aqui "YYYY-MM-DD" vira meia-noite local; um ISO
 * completo (com hora) passa direto.
 */
export function parseLocalDate(s: string | null | undefined): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

/** Formata uma data do backend como "17 jul" (ou "—" se inválida). */
export function fmtDayMonth(s: string | null | undefined): string {
  const d = parseLocalDate(s);
  return d ? d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }) : "—";
}

/**
 * Hora de um carimbo de tempo (created_at) como "14:30". Fixa no fuso do produto
 * (Campo Grande, UTC-4) — é o mesmo fuso em que o backend calcula "hoje" e os
 * relatórios, então a hora exibida nunca destoa dessa lógica, esteja o navegador
 * onde estiver. Devolve "" se inválido.
 */
export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d.getTime())
    ? ""
    : d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Campo_Grande" });
}
