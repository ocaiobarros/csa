import { useState, useMemo } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { fmtBRL } from "@/hooks/usePeriodData";
import { cn } from "@/lib/utils";
import { categoryMeta, withAlpha } from "@/lib/categories";

interface CategoryRow {
  category: string;
  paid: number;
  toPay: number;
}

interface Props {
  data: CategoryRow[];
}

// Fallback (categorias sem cor própria) — alinhado à paleta da marca.
const PALETTE = [
  "hsl(109, 50%, 45%)",  /* verde folha */
  "hsl(32, 100%, 50%)",  /* laranja */
  "hsl(184, 78%, 42%)",  /* turquesa */
  "hsl(45, 100%, 58%)",  /* dourado */
  "hsl(189, 100%, 24%)", /* azul-petróleo */
  "hsl(26, 57%, 46%)",   /* marrom capivara */
  "hsl(142, 60%, 38%)",
  "hsl(0, 80%, 60%)",
  "hsl(265, 60%, 55%)",
  "hsl(220, 15%, 50%)",
];

type View = "paid" | "toPay";

export function ExpenseDonut({ data }: Props) {
  const [view, setView] = useState<View>("paid");

  const rows = useMemo(() => {
    const mapped = data
      .map((r) => ({ name: r.category, value: view === "paid" ? r.paid : r.toPay, color: categoryMeta(r.category).color }))
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value);
    return mapped;
  }, [data, view]);

  const total = rows.reduce((s, r) => s + r.value, 0);

  return (
    <div className="surface p-5">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-display text-base font-semibold text-foreground">Despesas</h3>
        <div className="inline-flex rounded-lg border border-border/70 bg-muted/40 p-1">
          {(["paid", "toPay"] as View[]).map((k) => (
            <button
              key={k}
              onClick={() => setView(k)}
              className={cn(
                "rounded-md px-3 py-1 text-xs font-medium transition-all duration-200 ease-smooth",
                view === k
                  ? "bg-card text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {k === "paid" ? "Pagos" : "A Pagar"}
            </button>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="flex h-[280px] items-center justify-center text-sm text-muted-foreground">
          Sem despesas {view === "paid" ? "pagas" : "previstas"} no período
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 items-center">
          <div className="relative h-[260px]">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Tooltip
                  contentStyle={{
                    backgroundColor: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: "0.75rem",
                    fontSize: "12px",
                    boxShadow: "0 8px 24px -8px hsl(195 45% 12% / 0.25)",
                  }}
                  formatter={(v: number) => fmtBRL(v)}
                />
                <Pie
                  data={rows}
                  dataKey="value"
                  nameKey="name"
                  innerRadius={70}
                  outerRadius={105}
                  paddingAngle={2}
                  stroke="hsl(var(--card))"
                  strokeWidth={2}
                >
                  {rows.map((r, i) => (
                    <Cell key={i} fill={r.color || PALETTE[i % PALETTE.length]} />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="font-display text-xl font-bold tabular-nums text-foreground">{fmtBRL(total)}</span>
              <span className="text-xs text-muted-foreground">
                Total {view === "paid" ? "Pago" : "Previsto"}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground mb-2">Detalhes por Categoria</p>
            {rows.slice(0, 6).map((r) => {
              const pct = total > 0 ? (r.value / total) * 100 : 0;
              const { icon: Icon, color } = categoryMeta(r.name);
              return (
                <div key={r.name} className="flex items-center justify-between gap-3 text-sm">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="flex h-6 w-6 items-center justify-center rounded-md flex-shrink-0"
                      style={{ backgroundColor: withAlpha(color, 0.15), color }}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <span className="truncate text-foreground">{r.name}</span>
                  </div>
                  <div className="text-right">
                    <div className="font-semibold tabular-nums text-foreground">{fmtBRL(r.value)}</div>
                    <div className="text-xs tabular-nums text-muted-foreground">{pct.toFixed(1)}%</div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}