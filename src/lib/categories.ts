// Mapa central de categorias no frontend: ícone + cor por categoria.
// Os NOMES batem com o parser do bot (server/whatsapp/parser.ts) e com o seed
// do banco (migration 005). Uma categoria desconhecida cai no fallback.

import { createElement, type ComponentType } from "react";
import {
  Utensils, Car, Home, HeartPulse, GraduationCap, Gamepad2, ShoppingBag,
  Repeat, PawPrint, Scissors, Receipt, Wallet, Briefcase, TrendingUp,
  Tag, RotateCcw, CircleDollarSign,
} from "lucide-react";

// Ícone estilizado pro PIX (losango em "cata-vento" de 4 pontas) — genérico, não
// reproduz a marca registrada do Banco Central. Herda a cor via currentColor.
const PixIcon: ComponentType<{ className?: string }> = ({ className }) =>
  createElement(
    "svg",
    { viewBox: "0 0 24 24", fill: "currentColor", className, "aria-hidden": true },
    createElement("path", { d: "M12 3l3 3-3 3-3-3z" }),
    createElement("path", { d: "M21 12l-3 3-3-3 3-3z" }),
    createElement("path", { d: "M12 21l-3-3 3-3 3 3z" }),
    createElement("path", { d: "M3 12l3-3 3 3-3 3z" }),
  );

export interface CategoryMeta {
  icon: ComponentType<{ className?: string }>;
  /** cor base em HEX, igual à do seed no banco */
  color: string;
}

const MAP: Record<string, CategoryMeta> = {
  // Despesas
  "Alimentação": { icon: Utensils, color: "#f97316" },
  "Transporte": { icon: Car, color: "#3b82f6" },
  "Moradia": { icon: Home, color: "#8b5cf6" },
  "Saúde": { icon: HeartPulse, color: "#ef4444" },
  "Educação": { icon: GraduationCap, color: "#14b8a6" },
  "Lazer": { icon: Gamepad2, color: "#ec4899" },
  "Compras": { icon: ShoppingBag, color: "#eab308" },
  "Assinaturas": { icon: Repeat, color: "#6366f1" },
  "Pet": { icon: PawPrint, color: "#f59e0b" },
  "Beleza": { icon: Scissors, color: "#d946ef" },
  "Contas": { icon: Receipt, color: "#0ea5e9" },
  // Receitas
  "Salário": { icon: Wallet, color: "#22c55e" },
  "Freelance": { icon: Briefcase, color: "#84cc16" },
  "Investimentos": { icon: TrendingUp, color: "#10b981" },
  "Vendas": { icon: Tag, color: "#06b6d4" },
  "Reembolso": { icon: RotateCcw, color: "#a3e635" },
  "PIX": { icon: PixIcon, color: "#32BCAD" },
};

const FALLBACK: CategoryMeta = { icon: CircleDollarSign, color: "#64748b" };

export function categoryMeta(name: string | null | undefined): CategoryMeta {
  return (name && MAP[name]) || FALLBACK;
}

// Listas para os selects de nova transação, na ordem de exibição.
export const EXPENSE_CATEGORIES = [
  "Alimentação", "Transporte", "Moradia", "Saúde", "Educação", "Lazer",
  "Compras", "Assinaturas", "Pet", "Beleza", "Contas", "Outros",
];
export const INCOME_CATEGORIES = [
  "PIX", "Salário", "Freelance", "Investimentos", "Vendas", "Reembolso", "Outros",
];

/** Converte um HEX em rgba com alpha — para fundos suaves do ícone. */
export function withAlpha(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
