// Relatório mensal como IMAGEM (PNG) para enviar no WhatsApp: um gráfico de
// barras dos gastos por categoria + totais. O bot só mandava texto; isso é o
// diferencial visual. SVG montado à mão e rasterizado com sharp (sem headless).

import sharp from "sharp";
import { query, one } from "../db";
import { periodTotals } from "../lib/financeSummary";
import { monthBoundsLocal } from "../lib/time";

const BRAND = "#4FAE3A";
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface ReportData {
  monthName: string;
  income: number;
  expense: number;
  saldo: number;
  cats: Array<[string, number]>;
  hasExpense: boolean;
}

async function reportData(userId: string): Promise<ReportData> {
  const { firstISO, lastISO, monthName } = monthBoundsLocal();
  // TM-010: usa a classe efetiva (MCLASS) — transferências e needs_review não
  // entram em receita/consumo; mesma regra do painel.
  const t = await periodTotals(userId, firstISO, lastISO);
  const cats = t.byCategoryExpense.slice(0, 7).map((c) => [c.category, c.total] as [string, number]);
  return { monthName, income: t.receita, expense: t.consumo, saldo: t.receita - t.consumo, cats, hasExpense: t.consumo > 0 };
}

function renderSvg(d: ReportData, firstName: string | null): string {
  const W = 720;
  const rowH = 62;
  const headerH = 96;
  const totalH = 74;
  const barsH = d.cats.length * rowH + 16;
  const footerH = 70;
  const H = headerH + totalH + barsH + footerH + 24;
  const max = Math.max(...d.cats.map(([, v]) => v), 1);
  const capTitle = firstName ? `Resumo de ${d.monthName} · ${esc(firstName)}` : `Resumo de ${d.monthName}`;

  const bars = d.cats.map(([cat, val], i) => {
    const y = headerH + totalH + 8 + i * rowH;
    const trackX = 30, trackW = W - 60, barW = Math.max(6, Math.round((val / max) * trackW));
    return `
      <text x="30" y="${y + 18}" font-size="20" fill="#1f2937" font-family="Arial, sans-serif">${esc(cat)}</text>
      <text x="${W - 30}" y="${y + 18}" font-size="20" fill="#111827" font-weight="bold" text-anchor="end" font-family="Arial, sans-serif">${brl(val)}</text>
      <rect x="${trackX}" y="${y + 30}" width="${trackW}" height="16" rx="8" fill="#e5e7eb"/>
      <rect x="${trackX}" y="${y + 30}" width="${barW}" height="16" rx="8" fill="${BRAND}"/>`;
  }).join("");

  const saldoColor = d.saldo >= 0 ? BRAND : "#dc2626";
  const footerY = headerH + totalH + barsH + 8;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <rect width="${W}" height="${H}" fill="#ffffff"/>
    <rect x="0" y="0" width="${W}" height="${headerH}" fill="${BRAND}"/>
    <text x="30" y="42" font-size="26" fill="#ffffff" font-weight="bold" font-family="Arial, sans-serif">CSA-Infra+ Money</text>
    <text x="30" y="74" font-size="20" fill="#eaf7e5" font-family="Arial, sans-serif">${capTitle}</text>

    <text x="30" y="${headerH + 34}" font-size="18" fill="#6b7280" font-family="Arial, sans-serif">Total gasto no mês</text>
    <text x="30" y="${headerH + 64}" font-size="34" fill="#111827" font-weight="bold" font-family="Arial, sans-serif">${brl(d.expense)}</text>

    ${bars}

    <line x1="30" y1="${footerY}" x2="${W - 30}" y2="${footerY}" stroke="#e5e7eb" stroke-width="1"/>
    <text x="30" y="${footerY + 36}" font-size="19" fill="#374151" font-family="Arial, sans-serif">Recebido: <tspan font-weight="bold">${brl(d.income)}</tspan></text>
    <text x="${W - 30}" y="${footerY + 36}" font-size="19" fill="${saldoColor}" font-weight="bold" text-anchor="end" font-family="Arial, sans-serif">Saldo: ${brl(d.saldo)}</text>
  </svg>`;
}

// Gera o PNG do resumo do mês. Retorna null se não houver gasto (aí o chamador
// cai no resumo em texto).
export async function generateMonthlyReportPng(userId: string): Promise<{ png: Buffer; caption: string } | null> {
  const d = await reportData(userId);
  if (!d.hasExpense) return null;
  const prof = await one<{ full_name: string | null }>("SELECT full_name FROM public.profiles WHERE id = $1", [userId]);
  const firstName = prof?.full_name?.trim().split(/\s+/)[0] ?? null;
  const png = await sharp(Buffer.from(renderSvg(d, firstName))).png().toBuffer();
  const caption = `📊 Seu resumo de ${d.monthName}: gastou ${brl(d.expense)}${d.income > 0 ? `, recebeu ${brl(d.income)}` : ""}. 🧉`;
  return { png, caption };
}
