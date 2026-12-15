import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { api, type RevenuePoint } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { TrendingUp } from "lucide-react";

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
function monthLabel(ym: string): string {
  const [y, m] = ym.split("-");
  return `${MESES[Number(m) - 1] ?? "?"}/${y.slice(2)}`;
}
const brl = (v: number) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const compact = (v: number) => (v >= 1000 ? `${(v / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}k` : String(Math.round(v)));

// Série única (receita) → sem legenda; cor de marca via --primary (tema-aware).
const chartConfig = { revenue: { label: "Receita", color: "hsl(var(--primary))" } } satisfies ChartConfig;

export function AdminRevenueChart() {
  const [months, setMonths] = useState(12);
  const { data, isLoading } = useQuery({
    queryKey: ["admin-revenue-trend", months],
    queryFn: () => api.adminRevenueTrend(months),
  });

  const trend: RevenuePoint[] = data?.trend ?? [];
  const hasData = trend.some((d) => d.revenue > 0);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-primary" />
            Receita por mês
          </span>
          <div className="flex gap-1">
            {[6, 12].map((n) => (
              <Button key={n} size="sm" variant={months === n ? "default" : "outline"} className="h-7 px-2.5 text-xs" onClick={() => setMonths(n)}>
                {n}m
              </Button>
            ))}
          </div>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-64 w-full rounded-lg" />
        ) : !hasData ? (
          <div className="flex h-64 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
            <TrendingUp className="h-8 w-8 opacity-40" />
            <p className="text-sm">Ainda não há pagamentos aprovados para exibir.</p>
          </div>
        ) : (
          <ChartContainer config={chartConfig} className="h-64 w-full">
            <BarChart data={trend} margin={{ left: 4, right: 4, top: 8 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="month" tickFormatter={monthLabel} tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis tickFormatter={(v) => `R$ ${compact(Number(v))}`} tickLine={false} axisLine={false} width={56} />
              <ChartTooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    hideIndicator
                    labelFormatter={(_v, payload) => {
                      const p = payload?.[0]?.payload as RevenuePoint | undefined;
                      return p ? `${monthLabel(p.month)} · ${p.count} pagamento(s)` : "";
                    }}
                    formatter={(value) => <span className="font-mono font-medium tabular-nums text-foreground">{brl(Number(value))}</span>}
                  />
                }
              />
              <Bar dataKey="revenue" fill="var(--color-revenue)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
