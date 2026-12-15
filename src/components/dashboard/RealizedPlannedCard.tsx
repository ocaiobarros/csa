import { fmtBRL } from "@/hooks/usePeriodData";
import { cn } from "@/lib/utils";

interface Props {
  title: "Entradas" | "Saídas";
  realized: number;
  planned: number;
}

export function RealizedPlannedCard({ title, realized, planned }: Props) {
  const isIncome = title === "Entradas";
  const valueColor = isIncome ? "text-success" : "text-destructive";
  const badgeBg = isIncome ? "bg-success/10 text-success" : "bg-destructive/10 text-destructive";
  const badgeLabel = isIncome ? "Receitas" : "Despesas";

  return (
    <div className="surface surface-hover p-5">
      <div className="flex items-center justify-between">
        <h3 className="font-display text-base font-semibold text-foreground">{title}</h3>
        <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-semibold", badgeBg)}>{badgeLabel}</span>
      </div>
      <div className="mt-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">Realizado</span>
          <span className={cn("font-display text-lg font-bold tabular-nums", valueColor)}>{fmtBRL(realized)}</span>
        </div>
        <div className="border-t border-border/60" />
        <div className="flex items-center justify-between">
          <span className="text-sm text-muted-foreground">
            Previsto ({isIncome ? "A Receber" : "A Pagar"})
          </span>
          <span className="font-display text-base font-semibold tabular-nums text-foreground">{fmtBRL(planned)}</span>
        </div>
      </div>
    </div>
  );
}