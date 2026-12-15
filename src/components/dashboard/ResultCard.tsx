import { Area, AreaChart, ResponsiveContainer, Tooltip } from "recharts";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { fmtBRL, type DayPoint } from "@/hooks/usePeriodData";
import { cn } from "@/lib/utils";

interface Props {
  result: number;
  resultPrev: number;
  rangeLabel: string;
  series: DayPoint[];
}

export function ResultCard({ result, resultPrev, rangeLabel, series }: Props) {
  const positive = result >= 0;
  const variation =
    resultPrev === 0
      ? result === 0
        ? 0
        : 100
      : ((result - resultPrev) / Math.abs(resultPrev)) * 100;

  return (
    <div className="surface surface-hover p-5">
      <div className="flex items-start justify-between">
        <p className="eyebrow">Resultado do Período</p>
        <div
          className={cn(
            "flex items-center gap-1 text-xs font-medium",
            variation >= 0 ? "text-success" : "text-destructive"
          )}
        >
          {variation >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
          {variation > 999 ? "+999%" : `${variation >= 0 ? "+" : ""}${variation.toFixed(1)}%`}
        </div>
      </div>
      <p
        className={cn(
          "mt-2 font-display text-3xl font-bold tabular-nums",
          positive ? "text-foreground" : "text-destructive"
        )}
      >
        {fmtBRL(result)}
      </p>
      <p className="text-xs text-muted-foreground mt-1">{rangeLabel}</p>
      <div className="h-16 mt-3 -mx-2">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={series}>
            <defs>
              <linearGradient id="resultGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.4} />
                <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} />
              </linearGradient>
            </defs>
            <Tooltip
              cursor={false}
              contentStyle={{
                backgroundColor: "hsl(var(--card))",
                border: "1px solid hsl(var(--border))",
                borderRadius: "0.5rem",
                fontSize: "12px",
              }}
              formatter={(v: number) => fmtBRL(v)}
              labelFormatter={(l) => l}
            />
            <Area
              type="monotone"
              dataKey="balanceRealized"
              stroke="hsl(var(--primary))"
              strokeWidth={2}
              fill="url(#resultGrad)"
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}