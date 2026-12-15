import { ArrowDownRight, ArrowUpRight, TrendingUp, Utensils, Home, Car } from "lucide-react";

/**
 * Mockup fiel (CSS puro, sem screenshot) do PAINEL do CSA-Infra+ Money para a home.
 * Prova visual de que existe um app real por trás do WhatsApp — saldo, gráfico
 * de fluxo, consumo por categoria e lançamentos recentes. Dados ILUSTRATIVOS
 * (rótulo "Demonstração"). Usa tokens de marca; responsivo; respeita reduced-motion
 * pela regra global. Não carrega dados reais nem rede.
 */
const BARS = [
  { in: 62, out: 38 },
  { in: 48, out: 54 },
  { in: 80, out: 42 },
  { in: 40, out: 66 },
  { in: 72, out: 45 },
  { in: 58, out: 70 },
  { in: 90, out: 40 },
];

const CATS = [
  { icon: Utensils, name: "Alimentação", value: "R$ 1.240", pct: 74, tone: "bg-brand-orange" },
  { icon: Home, name: "Moradia", value: "R$ 1.850", pct: 58, tone: "bg-brand-petrol" },
  { icon: Car, name: "Transporte", value: "R$ 620", pct: 34, tone: "bg-brand-turquoise" },
];

const TX = [
  { name: "Supermercado Pague Menos", cat: "Alimentação", value: "− R$ 87,90", up: false },
  { name: "Salário", cat: "Receita", value: "+ R$ 4.200,00", up: true },
  { name: "Farmácia São João", cat: "Saúde", value: "− R$ 42,30", up: false },
];

export function PanelMockup({ className = "" }: { className?: string }) {
  return (
    <div className={`relative ${className}`} aria-hidden>
      {/* brilho de marca por trás */}
      <div className="pointer-events-none absolute -inset-6 -z-10 rounded-[2rem] bg-gradient-to-br from-primary/12 via-brand-turquoise/10 to-secondary/10 blur-2xl" />

      <div className="overflow-hidden rounded-2xl border border-border/70 bg-card shadow-xl">
        {/* barra de janela */}
        <div className="flex items-center gap-2 border-b border-border/60 bg-muted/40 px-4 py-2.5">
          <span className="h-2.5 w-2.5 rounded-full bg-destructive/60" />
          <span className="h-2.5 w-2.5 rounded-full bg-gold/70" />
          <span className="h-2.5 w-2.5 rounded-full bg-success/60" />
          <span className="ml-2 text-xs font-medium text-muted-foreground">CSA-Infra+ Money · Painel</span>
          <span className="ml-auto rounded-full border border-border/60 bg-card px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            Demonstração
          </span>
        </div>

        <div className="grid gap-4 p-4 sm:p-5">
          {/* topo: saldo + gráfico */}
          <div className="grid gap-4 sm:grid-cols-[1.1fr_1fr]">
            <div className="rounded-xl border border-border/60 bg-background/60 p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Saldo do período</p>
              <p className="mt-1 font-display text-3xl font-bold tracking-tight text-foreground tabular-nums">R$ 4.820<span className="text-xl text-muted-foreground">,00</span></p>
              <div className="mt-2 inline-flex items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-xs font-semibold text-success">
                <TrendingUp className="h-3.5 w-3.5" /> +12,4% no mês
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-lg bg-success/5 px-2.5 py-1.5">
                  <p className="text-muted-foreground">Entradas</p>
                  <p className="font-semibold text-success tabular-nums">R$ 7.410</p>
                </div>
                <div className="rounded-lg bg-destructive/5 px-2.5 py-1.5">
                  <p className="text-muted-foreground">Saídas</p>
                  <p className="font-semibold text-destructive tabular-nums">R$ 2.590</p>
                </div>
              </div>
            </div>

            {/* mini gráfico de barras entradas × saídas */}
            <div className="rounded-xl border border-border/60 bg-background/60 p-4">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Fluxo</p>
                <div className="flex items-center gap-3 text-[10px] text-muted-foreground">
                  <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-primary" /> Entra</span>
                  <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-sm bg-muted-foreground/40" /> Sai</span>
                </div>
              </div>
              <div className="mt-3 flex h-24 items-end gap-2">
                {BARS.map((b, i) => (
                  <div key={i} className="flex flex-1 items-end justify-center gap-0.5">
                    <span className="w-1.5 rounded-t-sm bg-primary sm:w-2" style={{ height: `${b.in}%` }} />
                    <span className="w-1.5 rounded-t-sm bg-muted-foreground/30 sm:w-2" style={{ height: `${b.out}%` }} />
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* consumo por categoria */}
          <div className="rounded-xl border border-border/60 bg-background/60 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Consumo por categoria</p>
            <div className="mt-3 space-y-2.5">
              {CATS.map((c) => (
                <div key={c.name} className="flex items-center gap-3">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <c.icon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-foreground">{c.name}</span>
                      <span className="font-semibold text-muted-foreground tabular-nums">{c.value}</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                      <span className={`block h-full rounded-full ${c.tone}`} style={{ width: `${c.pct}%` }} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* lançamentos recentes */}
          <div className="rounded-xl border border-border/60 bg-background/60 p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Lançamentos recentes</p>
            <div className="mt-2 divide-y divide-border/50">
              {TX.map((t) => (
                <div key={t.name} className="flex items-center gap-3 py-2">
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${t.up ? "bg-success/10 text-success" : "bg-destructive/10 text-destructive"}`}>
                    {t.up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium text-foreground">{t.name}</p>
                    <p className="text-[10px] text-muted-foreground">{t.cat}</p>
                  </div>
                  <span className={`text-xs font-semibold tabular-nums ${t.up ? "text-success" : "text-foreground"}`}>{t.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
