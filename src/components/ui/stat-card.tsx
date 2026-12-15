import type { LucideIcon } from "lucide-react";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";

type Tone = "primary" | "success" | "destructive" | "gold" | "turquoise" | "neutral";

const TONES: Record<Tone, { text: string; chip: string; bar: string }> = {
  primary: { text: "text-primary", chip: "bg-primary/10 text-primary ring-primary/15", bar: "bg-primary" },
  success: { text: "text-success", chip: "bg-success/10 text-success ring-success/15", bar: "bg-success" },
  destructive: { text: "text-destructive", chip: "bg-destructive/10 text-destructive ring-destructive/15", bar: "bg-destructive" },
  gold: { text: "text-accent-foreground", chip: "bg-accent/20 text-accent-foreground ring-accent/30", bar: "bg-accent" },
  turquoise: { text: "text-brand-turquoise", chip: "bg-brand-turquoise/10 text-brand-turquoise ring-brand-turquoise/15", bar: "bg-brand-turquoise" },
  neutral: { text: "text-foreground", chip: "bg-muted text-muted-foreground ring-border", bar: "bg-muted-foreground/40" },
};

interface StatCardProps {
  label: string;
  value: string;
  icon: LucideIcon;
  tone?: Tone;
  /** Texto auxiliar sob o valor (ex.: período, contexto). */
  hint?: string;
  /** Variação percentual — mostra pílula de tendência com seta. */
  trend?: number;
  className?: string;
}

/**
 * StatCard — KPI autoral do produto. Acento superior por tom semântico, chip
 * de ícone, número em dígitos tabulares e pílula de tendência opcional. Hover
 * com leve elevação. Reutilizado em dashboards e listagens.
 */
export function StatCard({ label, value, icon: Icon, tone = "primary", hint, trend, className }: StatCardProps) {
  const t = TONES[tone];
  const up = (trend ?? 0) >= 0;
  return (
    <div
      className={cn(
        "group surface surface-hover relative overflow-hidden p-5",
        className,
      )}
    >
      <span className={cn("absolute inset-x-0 top-0 h-1", t.bar)} />
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute -right-6 -top-6 h-20 w-20 rounded-full opacity-10 blur-2xl transition-opacity duration-300 group-hover:opacity-20",
          t.bar,
        )}
      />
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium text-muted-foreground">{label}</p>
        <span className={cn("flex h-9 w-9 items-center justify-center rounded-lg ring-1", t.chip)}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className={cn("mt-3 font-display text-2xl font-bold tracking-tight tabular-nums", t.text)}>{value}</p>
      <div className="mt-1 flex items-center gap-2">
        {typeof trend === "number" && (
          <span
            className={cn(
              "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-xs font-semibold",
              up ? "bg-success/10 text-success" : "bg-destructive/10 text-destructive",
            )}
          >
            {up ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
            {trend > 999 ? "+999%" : `${up ? "+" : ""}${trend.toFixed(1)}%`}
          </span>
        )}
        {hint && <span className="truncate text-xs text-muted-foreground">{hint}</span>}
      </div>
    </div>
  );
}
