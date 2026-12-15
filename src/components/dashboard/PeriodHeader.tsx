import { ChevronLeft, ChevronRight, CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { PeriodMode } from "@/hooks/usePeriodData";

interface Props {
  label: string;
  rangeLabel: string;
  mode: PeriodMode;
  onModeChange: (m: PeriodMode) => void;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
}

export function PeriodHeader({ label, rangeLabel, mode, onModeChange, onPrev, onNext, onToday }: Props) {
  const modes: { key: PeriodMode; label: string }[] = [
    { key: "week", label: "Semana" },
    { key: "month", label: "Mês" },
  ];
  return (
    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon" onClick={onPrev} aria-label="Período anterior">
          <ChevronLeft className="h-5 w-5" />
        </Button>
        <h2 className="font-display text-2xl font-bold capitalize text-foreground min-w-[8ch] text-center">
          {label}
        </h2>
        <Button variant="ghost" size="icon" onClick={onNext} aria-label="Próximo período">
          <ChevronRight className="h-5 w-5" />
        </Button>
      </div>
      <div className="flex items-center gap-2">
        <div className="inline-flex rounded-lg border border-border/70 bg-card p-1 shadow-xs">
          {modes.map((m) => (
            <button
              key={m.key}
              onClick={() => onModeChange(m.key)}
              className={cn(
                "rounded-md px-3 py-1 text-sm font-medium transition-all duration-200 ease-smooth",
                mode === m.key
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              {m.label}
            </button>
          ))}
          <button
            onClick={onToday}
            className="rounded-md px-3 py-1 text-sm font-medium text-muted-foreground transition-colors duration-200 hover:bg-muted hover:text-foreground"
          >
            Hoje
          </button>
        </div>
        <div className="hidden md:inline-flex items-center gap-2 rounded-lg border border-border/70 bg-card px-3 py-1.5 text-sm text-muted-foreground shadow-xs">
          <CalendarDays className="h-4 w-4" />
          {rangeLabel}
        </div>
      </div>
    </div>
  );
}