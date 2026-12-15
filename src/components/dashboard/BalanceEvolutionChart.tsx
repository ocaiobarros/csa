import { useState } from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { fmtBRL, type DayPoint } from "@/hooks/usePeriodData";
import { cn } from "@/lib/utils";

interface Props {
  series: DayPoint[];
}

type View = "realized" | "projected";

export function BalanceEvolutionChart({ series }: Props) {
  const [view, setView] = useState<View>("realized");

  return (
    <div className="surface p-5">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-display text-base font-semibold text-foreground">
          Evolução do Saldo no Período
        </h3>
        <div className="inline-flex rounded-lg border border-border/70 bg-muted/40 p-1">
          {(["realized", "projected"] as View[]).map((k) => (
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
              {k === "realized" ? "Realizado" : "Projetado"}
            </button>
          ))}
        </div>
      </div>
      <div className="h-[300px] lg:h-[340px]">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={series} margin={{ top: 5, right: 10, left: -10, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
            <XAxis
              dataKey="label"
              tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
              tickLine={false}
              axisLine={{ stroke: "hsl(var(--border))" }}
            />
            <YAxis
              tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v) =>
                Math.abs(v) >= 1000 ? `R$${(v / 1000).toFixed(0)}k` : `R$${v}`
              }
            />
            <Tooltip
              cursor={{ stroke: "hsl(var(--border))", strokeWidth: 1 }}
              contentStyle={{
                backgroundColor: "hsl(var(--card))",
                border: "1px solid hsl(var(--border))",
                borderRadius: "0.75rem",
                fontSize: "12px",
                boxShadow: "0 8px 24px -8px hsl(195 45% 12% / 0.25)",
              }}
              formatter={(v: number) => fmtBRL(v)}
            />
            <Legend wrapperStyle={{ fontSize: "12px" }} />
            <Line
              type="monotone"
              dataKey="incomeRealized"
              name="Receitas Dia"
              stroke="hsl(var(--success))"
              strokeWidth={2}
              dot={false}
            />
            <Line
              type="monotone"
              dataKey="expenseRealized"
              name="Despesas Dia"
              stroke="hsl(var(--destructive))"
              strokeWidth={2}
              dot={false}
            />
            <Line
              type="monotone"
              dataKey={view === "realized" ? "balanceRealized" : "balanceProjected"}
              name={view === "realized" ? "Saldo Realizado" : "Saldo Projetado"}
              stroke="hsl(var(--primary))"
              strokeWidth={3}
              strokeDasharray={view === "projected" ? "6 4" : "0"}
              dot={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}