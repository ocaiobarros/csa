// Relatórios (paridade MF-013). DOIS NÍVEIS explícitos, todos server-side (/api/dashboard),
// respeitando período + conta em TODAS as séries:
//   1) FLUXO DE CAIXA REAL  — Entradas brutas × Saídas brutas, saldo inicial→final,
//      identidade contábil: saldo_inicial + entradas_brutas - saidas_brutas = saldo_final.
//   2) VISÃO GERENCIAL      — Receita e Consumo reais; transferências e pendências separadas.
// Contrato: NADA em barra/série/card/tooltip sem NOME, VALOR e REGRA. As barras trazem a
// composição completa no tooltip; toda cor é resolvida (sem "barra branca").
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { SubscriptionBanner } from "@/components/dashboard/SubscriptionBanner";
import { StatCard } from "@/components/ui/stat-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { categoryMeta } from "@/lib/categories";
import { api, type DashboardData } from "@/lib/api";
import { useChartColors } from "@/hooks/use-chart-colors";
import { BarChart3, TrendingDown, TrendingUp, ArrowDownLeft, ArrowUpRight, PieChart, Wallet, AlertTriangle, Equal } from "lucide-react";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Legend, CartesianGrid } from "recharts";

type PeriodF = "month" | "prev" | "90d" | "year" | "all";
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brlShort = (v: number) => Math.abs(v) >= 1000 ? `R$${(v / 1000).toFixed(1)}k` : `R$${v.toFixed(0)}`;

function periodRange(p: PeriodF): { from?: string; to?: string } {
  const now = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (p === "month") return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: iso(new Date(now.getFullYear(), now.getMonth() + 1, 0)) };
  if (p === "prev") return { from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: iso(new Date(now.getFullYear(), now.getMonth(), 0)) };
  if (p === "90d") { const f = new Date(now); f.setDate(f.getDate() - 90); return { from: iso(f), to: iso(now) }; }
  if (p === "year") return { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31` };
  return {};
}
const monthLabel = (m: string) => { const [y, mo] = m.split("-").map(Number); return new Date(y, mo - 1, 1).toLocaleDateString("pt-BR", { month: "short", year: "2-digit" }); };

type FluxoRow = DashboardData["fluxo"][number] & { m: string };

// Tooltip que ABRE a composição completa do mês — cada centavo com nome, valor e regra.
function FluxoTooltip({ active, payload, colors }: { active?: boolean; payload?: { payload: FluxoRow }[]; colors: ReturnType<typeof useChartColors> }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  const outCred = Math.max(0, d.entradas_brutas - d.receita - d.transf_receb - d.pend_cred);
  const outDeb = Math.max(0, d.saidas_brutas - d.consumo - d.transf_env - d.pend_deb);
  const Row = ({ label, value, dot }: { label: string; value: number; dot?: string }) => (
    <div className="flex items-center justify-between gap-6 text-xs">
      <span className="flex items-center gap-1.5 text-muted-foreground">
        {dot && <span className="h-2 w-2 rounded-full" style={{ background: dot }} />}{label}
      </span>
      <span className="tabular-nums text-foreground">{brl(value)}</span>
    </div>
  );
  const comp = (rows: { label: string; value: number }[]) => rows.filter((r) => r.value > 0);
  return (
    <div className="min-w-[220px] space-y-2 rounded-xl border border-border bg-card p-3 shadow-lg">
      <p className="text-sm font-semibold text-foreground">{d.m}</p>
      <div className="space-y-1">
        <Row label="Entradas brutas" value={d.entradas_brutas} dot={colors.success} />
        <div className="ml-3 space-y-0.5 border-l border-border pl-2">
          {comp([{ label: "Receita real", value: d.receita }, { label: "Transf. recebida", value: d.transf_receb }, { label: "Pendência (crédito)", value: d.pend_cred }, { label: "Outros a revisar", value: outCred }]).map((r) => <Row key={r.label} label={r.label} value={r.value} />)}
        </div>
      </div>
      <div className="space-y-1">
        <Row label="Saídas brutas" value={d.saidas_brutas} dot={colors.destructive} />
        <div className="ml-3 space-y-0.5 border-l border-border pl-2">
          {comp([{ label: "Consumo real", value: d.consumo }, { label: "Transf. enviada", value: d.transf_env }, { label: "Pendência (débito)", value: d.pend_deb }, { label: "Outros a revisar", value: outDeb }]).map((r) => <Row key={r.label} label={r.label} value={r.value} />)}
        </div>
      </div>
      <div className="border-t border-border pt-1">
        <Row label="Variação do mês" value={d.entradas_brutas - d.saidas_brutas} />
      </div>
    </div>
  );
}

const Reports = () => {
  const { user } = useAuth();
  const colors = useChartColors();
  const [periodF, setPeriodF] = useState<PeriodF>("year");
  const [accountF, setAccountF] = useState("all");
  const { data: accountsData } = useQuery({ queryKey: ["accounts"], queryFn: () => api.listAccounts(), enabled: !!user });
  const range = periodRange(periodF);
  const { data, isLoading } = useQuery({
    queryKey: ["reports", periodF, accountF],
    queryFn: () => api.dashboard(range.from, range.to, accountF === "all" ? undefined : accountF),
    enabled: !!user,
  });

  if (!user) return <Navigate to="/login" replace />;
  const accounts = accountsData?.accounts ?? [];
  const fc = data?.fluxo_caixa;
  const chartData: FluxoRow[] = (data?.fluxo ?? []).map((f) => ({ ...f, m: monthLabel(f.month) }));

  return (
    <AppShell icon={BarChart3} eyebrow="Análise" title="Relatórios"
      subtitle="Dois níveis: Fluxo de Caixa Real (bruto) e Visão Gerencial (receita/consumo). Sempre por período e conta."
      banner={<SubscriptionBanner />}
      actions={
        <div className="flex items-center gap-2">
          <Select value={periodF} onValueChange={(v) => setPeriodF(v as PeriodF)}>
            <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="month">Este mês</SelectItem>
              <SelectItem value="prev">Mês passado</SelectItem>
              <SelectItem value="90d">Últimos 90 dias</SelectItem>
              <SelectItem value="year">Este ano</SelectItem>
              <SelectItem value="all">Todo período</SelectItem>
            </SelectContent>
          </Select>
          {accounts.length > 0 && (
            <Select value={accountF} onValueChange={setAccountF}>
              <SelectTrigger className="w-[140px]"><SelectValue placeholder="Conta" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Toda conta</SelectItem>
                {accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        </div>
      }>

      {isLoading || !data || !fc ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
          <Skeleton className="h-72 rounded-xl" /><Skeleton className="h-72 rounded-xl" />
        </div>
      ) : (
        <div className="space-y-6">
          {/* ── NÍVEL 1 — FLUXO DE CAIXA REAL ─────────────────────────────── */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-primary" />
              <h2 className="font-display text-sm font-bold uppercase tracking-wide text-foreground">Fluxo de Caixa Real</h2>
            </div>
            <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <StatCard label="Saldo inicial" value={brl(fc.saldo_inicial)} icon={Wallet} tone="neutral" hint="antes do período" />
              <StatCard label="Entradas brutas" value={brl(fc.entradas_brutas)} icon={ArrowDownLeft} tone="success" hint={`${fc.entradas_count} crédito(s)`} />
              <StatCard label="Saídas brutas" value={brl(fc.saidas_brutas)} icon={ArrowUpRight} tone="destructive" hint={`${fc.saidas_count} débito(s)`} />
              <StatCard label="Variação" value={`${fc.variacao >= 0 ? "+" : ""}${brl(fc.variacao)}`} icon={Equal} tone={fc.variacao >= 0 ? "success" : "destructive"} hint="entradas − saídas" />
              <StatCard label="Saldo final" value={brl(fc.saldo_final)} icon={Wallet} tone="neutral" hint="fim do período" />
            </div>
            {/* Prova da identidade contábil, visível ao usuário. */}
            <p className="rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-center text-xs text-muted-foreground tabular-nums [overflow-wrap:anywhere]">
              {brl(fc.saldo_inicial)} <span className="text-success">+ {brl(fc.entradas_brutas)}</span> <span className="text-destructive">− {brl(fc.saidas_brutas)}</span> = <span className="font-semibold text-foreground">{brl(fc.saldo_final)}</span>
            </p>

            {/* Gráfico mensal: verde = Entradas brutas, vermelho = Saídas brutas. */}
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Entradas × Saídas por mês</CardTitle></CardHeader>
              <CardContent>
                {chartData.length === 0 ? (
                  <EmptyState icon={BarChart3} title="Sem dados no período" description="Ajuste o período ou a conta." />
                ) : (
                  <div className="h-64 w-full overflow-x-auto">
                    <ResponsiveContainer width="100%" height="100%" minWidth={Math.max(320, chartData.length * 72)}>
                      <BarChart data={chartData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={colors.border} />
                        <XAxis dataKey="m" tick={{ fontSize: 12, fill: colors.muted }} axisLine={false} tickLine={false} />
                        <YAxis tickFormatter={brlShort} tick={{ fontSize: 11, fill: colors.muted }} axisLine={false} tickLine={false} width={52} />
                        <Tooltip cursor={{ fill: colors.muted, opacity: 0.08 }} content={<FluxoTooltip colors={colors} />} />
                        <Legend iconType="circle" wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
                        <Bar dataKey="entradas_brutas" name="Entradas brutas" fill={colors.success} radius={[4, 4, 0, 0]} maxBarSize={48} />
                        <Bar dataKey="saidas_brutas" name="Saídas brutas" fill={colors.destructive} radius={[4, 4, 0, 0]} maxBarSize={48} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
                <p className="mt-2 text-center text-[11px] text-muted-foreground">Passe o mouse numa barra para ver a composição (receita, transferência, pendência).</p>
              </CardContent>
            </Card>
          </section>

          {/* ── NÍVEL 2 — VISÃO FINANCEIRA GERENCIAL ──────────────────────── */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <PieChart className="h-4 w-4 text-primary" />
              <h2 className="font-display text-sm font-bold uppercase tracking-wide text-foreground">Visão Financeira Gerencial</h2>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Receita real" value={brl(data.receita.total)} icon={TrendingUp} tone="success" hint={`${data.receita.count} · renda real`} />
              <StatCard label="Consumo real" value={brl(data.consumo.total)} icon={TrendingDown} tone="destructive" hint={`${data.consumo.count} · gasto real`} />
              <StatCard label="Transferências" value={`${brl(data.transferencias.recebidas.total)} / ${brl(data.transferencias.enviadas.total)}`} icon={ArrowDownLeft} tone="turquoise" hint="recebidas / enviadas" />
              <StatCard label="Pendentes de revisão" value={`${brl(data.pendencias.credito.total)} / ${brl(data.pendencias.debito.total)}`} icon={AlertTriangle} tone="gold" hint="crédito / débito" />
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="flex items-center gap-2 text-base"><PieChart className="h-4 w-4 text-primary" />Consumo por categoria <span className="text-xs font-normal text-muted-foreground">(só gasto real)</span></CardTitle></CardHeader>
                <CardContent>
                  {data.consumo.by_category.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">Sem gastos no período.</p>
                  ) : (
                    <div className="space-y-2">
                      {data.consumo.by_category.slice(0, 10).map((c) => {
                        const pct = data.consumo.total > 0 ? (c.total / data.consumo.total) * 100 : 0;
                        const color = categoryMeta(c.category).color;
                        return (
                          <div key={c.category}>
                            <div className="mb-0.5 flex items-center justify-between text-sm">
                              <span className="truncate text-foreground">{c.category}</span>
                              <span className="shrink-0 tabular-nums text-muted-foreground">{brl(c.total)} · {pct.toFixed(0)}%</span>
                            </div>
                            <div className="h-2 overflow-hidden rounded-full bg-muted">
                              <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: color }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-base">Principais favorecidos</CardTitle></CardHeader>
                <CardContent>
                  {data.consumo.by_payee.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">Sem gastos no período.</p>
                  ) : (
                    <div className="space-y-2">
                      {data.consumo.by_payee.map((p) => (
                        <div key={p.payee} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 px-3 py-2 text-sm">
                          <span className="truncate capitalize text-foreground">{p.payee || "—"}</span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">{brl(p.total)} · {p.n}x</span>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            {data.pendencias.count > 0 && (
              <p className="text-center text-xs text-muted-foreground">
                {data.pendencias.count} lançamento(s) em revisão ({brl(data.pendencias.total)}) entram nas Entradas/Saídas brutas, mas NÃO em receita/consumo — <a href="/revisao" className="text-primary underline">revisar</a>.
              </p>
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
};

export default Reports;
