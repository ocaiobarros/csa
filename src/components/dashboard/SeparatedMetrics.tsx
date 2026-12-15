// Fase 3/4 — métricas SEPARADAS do dashboard (dados do servidor, /api/dashboard) com
// HIERARQUIA visual: o saldo real domina; consumo/receita/transferências são blocos
// semanticamente distintos; pendências pedem AÇÃO. Nenhuma soma no cliente.
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { useNavigate } from "react-router-dom";
import { Wallet, TrendingDown, TrendingUp, ArrowLeftRight, AlertCircle, ArrowRight } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { DashboardData } from "@/lib/api";
import { cn } from "@/lib/utils";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export function SeparatedMetrics({ data, loading }: { data?: DashboardData; loading: boolean }) {
  const navigate = useNavigate();
  if (loading || !data) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
      </div>
    );
  }
  const cov = data.cobertura;
  return (
    <div className="space-y-3">
      {/* HERO — saldo bancário real em evidência (não se confunde com consumo). */}
      <div className="surface relative overflow-hidden p-5 sm:p-6">
        <div aria-hidden className="pointer-events-none absolute -right-10 -top-10 h-40 w-40 rounded-full bg-primary/[0.06] blur-2xl" />
        <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/15">
            <Wallet className="h-4 w-4" />
          </span>
          Saldo em conta
        </div>
        <p className="mt-2.5 font-display text-[2.25rem] font-bold leading-none tracking-tight tabular-nums text-foreground sm:text-[2.75rem]">
          {brl(data.saldo_conta)}
        </p>
        <p className="mt-2 text-xs text-muted-foreground">Saldo real da conta — inclui transferências entre suas contas.</p>
      </div>

      {/* NÍVEL 1 — FLUXO DE CAIXA REAL (bruto): todo crédito × todo débito do período. */}
      <div className="space-y-2">
        <p className="px-0.5 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Fluxo de Caixa Real · período</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <SemanticBlock icon={TrendingUp} tone="income" label="Entradas brutas"
            value={brl(data.fluxo_caixa.entradas_brutas)} hint={`${data.fluxo_caixa.entradas_count} crédito(s) · inclui transferências`} />
          <SemanticBlock icon={TrendingDown} tone="expense" label="Saídas brutas"
            value={brl(data.fluxo_caixa.saidas_brutas)} hint={`${data.fluxo_caixa.saidas_count} débito(s) · inclui transferências`} />
          <SemanticBlock icon={Wallet} tone={data.fluxo_caixa.variacao >= 0 ? "income" : "expense"} label="Variação do período"
            value={`${data.fluxo_caixa.variacao >= 0 ? "+" : ""}${brl(data.fluxo_caixa.variacao)}`} hint="entradas − saídas" />
        </div>
        <p className="rounded-lg border border-border/70 bg-muted/40 px-3 py-1.5 text-center text-[11px] text-muted-foreground tabular-nums [overflow-wrap:anywhere]">
          saldo inicial {brl(data.fluxo_caixa.saldo_inicial)} + entradas {brl(data.fluxo_caixa.entradas_brutas)} − saídas {brl(data.fluxo_caixa.saidas_brutas)} = <span className="font-semibold text-foreground">{brl(data.fluxo_caixa.saldo_final)}</span>
        </p>
      </div>

      {/* NÍVEL 2 — VISÃO GERENCIAL: receita/consumo reais + transferências separadas. */}
      <div className="space-y-2">
        <p className="px-0.5 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Visão Gerencial · o que é renda e gasto de verdade</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <SemanticBlock icon={TrendingDown} tone="expense" label="Consumo real"
            value={brl(data.consumo.total)} hint={`${data.consumo.count} gasto(s) · exclui transferências`} />
          <SemanticBlock icon={TrendingUp} tone="income" label="Receita real"
            value={brl(data.receita.total)} hint={`${data.receita.count} entrada(s) · exclui transferências`} />
          <SemanticBlock icon={ArrowLeftRight} tone="transfer" label="Transferências"
            value={brl(data.transferencias.total)} hint={`recebe ${brl(data.transferencias.recebidas.total)} · envia ${brl(data.transferencias.enviadas.total)}`} />
        </div>
      </div>

      {/* Pendências — bloco de AÇÃO (nunca escondidas). */}
      {data.pendencias.count > 0 && (
        <div className="flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-4 sm:flex-row sm:items-center">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
            <AlertCircle className="h-5 w-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
              {data.pendencias.count} lançamento(s) em revisão · <span className="tabular-nums">{brl(data.pendencias.total)}</span>
            </p>
            <p className="text-xs text-amber-700/80 dark:text-amber-400/70">
              {data.pendencias.pct}% do período ainda sem categoria confirmada — contam no saldo, mas não no consumo/receita.
            </p>
          </div>
          <Button size="sm" onClick={() => navigate("/revisao")}
            className="shrink-0 bg-amber-700 text-white hover:bg-amber-800 dark:bg-amber-500 dark:text-amber-950 dark:hover:bg-amber-400">
            Revisar agora <ArrowRight className="ml-1 h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {/* Cobertura de classificação — honesta. */}
      <div className="flex items-center gap-3 px-0.5 text-xs text-muted-foreground">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary transition-all duration-500 ease-smooth" style={{ width: `${cov.classificado_pct}%` }} />
        </div>
        <span className="shrink-0 tabular-nums">
          {cov.classificado_pct}% classificado ({cov.classificado}/{cov.total})
          {cov.pendente > 0 ? ` · ${cov.pendente} pendente(s)` : ""}
        </span>
      </div>
    </div>
  );
}

const TONES = {
  expense: { text: "text-destructive", chip: "bg-destructive/10 text-destructive ring-destructive/15", bar: "bg-destructive" },
  income: { text: "text-success", chip: "bg-success/10 text-success ring-success/15", bar: "bg-success" },
  transfer: { text: "text-brand-turquoise", chip: "bg-brand-turquoise/10 text-brand-turquoise ring-brand-turquoise/15", bar: "bg-brand-turquoise" },
} as const;

function SemanticBlock({ icon: Icon, tone, label, value, hint }: {
  icon: LucideIcon; tone: keyof typeof TONES; label: string; value: string; hint: string;
}) {
  const t = TONES[tone];
  return (
    <div className="surface surface-hover relative overflow-hidden p-4">
      <span className={cn("absolute inset-y-0 left-0 w-1", t.bar)} />
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-muted-foreground">{label}</p>
        <span className={cn("flex h-8 w-8 items-center justify-center rounded-lg ring-1", t.chip)}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p className={cn("mt-2 font-display text-xl font-bold tracking-tight tabular-nums", t.text)}>{value}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
