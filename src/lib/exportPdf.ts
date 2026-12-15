import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { Transaction } from "@/lib/api";

const brl = (v: number) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
function fmtDate(iso?: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("T")[0].split("-");
  return `${d}/${m}/${y}`;
}

/**
 * Gera um extrato em PDF das transações do cliente (portabilidade básica).
 * Client-side com jspdf/autotable — o mesmo que o admin já usa nos aniversariantes.
 */
export function exportTransactionsPdf(transactions: Transaction[], name?: string | null): void {
  const doc = new jsPDF();
  doc.setFontSize(16);
  doc.text("CSA-Infra+ Money", 14, 18);
  doc.setFontSize(12);
  doc.setTextColor(90);
  doc.text(`Extrato${name ? ` — ${name}` : ""}`, 14, 26);
  doc.text(`${transactions.length} lançamento(s) · gerado em ${new Date().toLocaleDateString("pt-BR")}`, 14, 32);

  const sorted = [...transactions].sort((a, b) => (b.transaction_date || "").localeCompare(a.transaction_date || ""));
  let income = 0, expense = 0;
  for (const t of sorted) {
    if (t.status && t.status !== "realized") continue;
    if (t.type === "income") income += t.amount; else expense += t.amount;
  }

  autoTable(doc, {
    startY: 40,
    head: [["Data", "Tipo", "Categoria", "Descrição", "Valor", "Situação"]],
    body: sorted.map((t) => [
      fmtDate(t.transaction_date || t.due_date),
      t.type === "income" ? "Receita" : "Despesa",
      t.category,
      t.description || "—",
      brl(t.amount),
      t.status === "planned" ? "Previsto" : "Realizado",
    ]),
    styles: { fontSize: 9, cellPadding: 2 },
    headStyles: { fillColor: [79, 174, 58] },
    alternateRowStyles: { fillColor: [245, 248, 242] },
  });

  const y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
  doc.setFontSize(11);
  doc.setTextColor(30);
  doc.text(`Receitas (realizadas): ${brl(income)}`, 14, y);
  doc.text(`Despesas (realizadas): ${brl(expense)}`, 14, y + 7);
  doc.text(`Saldo: ${brl(income - expense)}`, 14, y + 14);

  doc.save("extrato-csa-infra.pdf");
}
