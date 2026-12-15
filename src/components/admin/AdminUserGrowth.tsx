import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { api, type GrowthPoint } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { UserPlus } from "lucide-react";

const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
function monthLabel(ym: string): string {
  const [y, m] = ym.split("-");
  return `${MESES[Number(m) - 1] ?? "?"}/${y.slice(2)}`;
}

const chartConfig = { count: { label: "Novos usuários", color: "hsl(var(--primary))" } } satisfies ChartConfig;

export function AdminUserGrowth() {
  const { data, isLoading } = useQuery({ queryKey: ["admin-user-growth"], queryFn: () => api.adminUserGrowth(12) });
  const trend: GrowthPoint[] = data?.trend ?? [];
  const hasData = trend.some((d) => d.count > 0);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <UserPlus className="h-4 w-4 text-primary" />
          Novos usuários por mês
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-56 w-full rounded-lg" />
        ) : !hasData ? (
          <p className="flex h-56 items-center justify-center text-sm text-muted-foreground">Sem cadastros no período.</p>
        ) : (
          <ChartContainer config={chartConfig} className="h-56 w-full">
            <BarChart data={trend} margin={{ left: 4, right: 4, top: 8 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="month" tickFormatter={monthLabel} tickLine={false} axisLine={false} tickMargin={8} />
              <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={32} />
              <ChartTooltip
                cursor={false}
                content={<ChartTooltipContent hideIndicator labelFormatter={(_v, p) => monthLabel((p?.[0]?.payload as GrowthPoint)?.month ?? "")} />}
              />
              <Bar dataKey="count" fill="var(--color-count)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  );
}
