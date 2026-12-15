// Dashboard — CENTRAL DE COMANDO (não parede de cards). Hierarquia: saldo domina,
// Fluxo de Caixa Real (bruto) em destaque, Visão Gerencial em segundo plano, pendências
// como TAREFA acionável. Cada número abre os lançamentos REAIS que o formaram (DrillDownSheet)
// e cada barra do gráfico faz drill-down por mês/tipo. Filtros de período+conta atualizam
// tudo com carregamento suave (keepPreviousData), sem salto de layout. Zero mudança de cálculo.
import { useAuth } from "@/contexts/AuthContext";
import { Navigate } from "react-router-dom";
import { useMemo, useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import {
  LayoutDashboard, FileDown, Wallet, ArrowDownLeft, ArrowUpRight, TrendingDown, TrendingUp,
  ArrowLeftRight, AlertTriangle, ChevronLeft, ChevronRight, ArrowRight, CheckCircle2, Loader2, ChevronRight as Chevron,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { AddTransactionDialog } from "@/components/dashboard/AddTransactionDialog";
import { TransactionDetailDialog } from "@/components/dashboard/TransactionDetailDialog";
import { DrillDownSheet, type DrillContext } from "@/components/shared/DrillDownSheet";
import { SubscriptionBanner } from "@/components/dashboard/SubscriptionBanner";
import { ActivationChecklist } from "@/components/dashboard/ActivationChecklist";
import { useTransactions } from "@/hooks/useTransactions";
import { useDashboard } from "@/hooks/useDashboard";
import { getPeriodRange, shiftAnchor, type PeriodMode } from "@/hooks/usePeriodData";
import { useToast } from "@/hooks/use-toast";
import { useChartColors } from "@/hooks/use-chart-colors";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { categoryMeta } from "@/lib/categories";
import { exportTransactionsPdf } from "@/lib/exportPdf";
import { api, type DashboardData } from "@/lib/api";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Legend, CartesianGrid } from "recharts";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brlShort = (v: number) => Math.abs(v) >= 1000 ? `R$${(v / 1000).toFixed(1)}k` : `R$${v.toFixed(0)}`;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const monthLabel = (m: string) => { const [y, mo] = m.split("-").map(Number); return new Date(y, mo - 1, 1).toLocaleDateString("pt-BR", { month: "short" }); };

function periodTitle(mode: PeriodMode, anchor: Date): string {
  if (mode === "day") return anchor.toLocaleDateString("pt-BR", { day: "2-digit", month: "long" });
  if (mode === "week") { const r = getPeriodRange("week", anchor); const f = (x: Date) => `${String(x.getDate()).padStart(2, "0")}/${String(x.getMonth() + 1).padStart(2, "0")}`; return `Semana ${f(r.start)}–${f(r.end)}`; }
  return anchor.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
}

type FluxoRow = DashboardData["fluxo"][number] & { m: string };

function FluxoTooltip({ active, payload, colors }: { active?: boolean; payload?: { payload: FluxoRow }[]; colors: ReturnType<typeof useChartColors> }) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload;
  const Row = ({ label, value, dot }: { label: string; value: number; dot?: string }) => (
    <div className="flex items-center justify-between gap-6 text-xs">
      <span className="flex items-center gap-1.5 text-muted-foreground">{dot && <span className="h-2 w-2 rounded-full" style={{ background: dot }} />}{label}</span>
      <span className="tabular-nums text-foreground">{brl(value)}</span>
    </div>
  );
  const comp = (rows: { label: string; value: number }[]) => rows.filter((r) => r.value > 0);
  const outCred = Math.max(0, d.entradas_brutas - d.receita - d.transf_receb - d.pend_cred);
  const outDeb = Math.max(0, d.saidas_brutas - d.consumo - d.transf_env - d.pend_deb);
  return (
    <div className="min-w-[220px] space-y-2 rounded-xl border border-border bg-card p-3 shadow-lg">
      <p className="text-sm font-semibold capitalize text-foreground">{d.m}</p>
      <Row label="Entradas brutas" value={d.entradas_brutas} dot={colors.success} />
      <div className="ml-3 space-y-0.5 border-l border-border pl-2">
        {comp([{ label: "Receita real", value: d.receita }, { label: "Transf. recebida", value: d.transf_receb }, { label: "Pendência", value: d.pend_cred }, { label: "Outros a revisar", value: outCred }]).map((r) => <Row key={r.label} label={r.label} value={r.value} />)}
      </div>
      <Row label="Saídas brutas" value={d.saidas_brutas} dot={colors.destructive} />
      <div className="ml-3 space-y-0.5 border-l border-border pl-2">
        {comp([{ label: "Consumo real", value: d.consumo }, { label: "Transf. enviada", value: d.transf_env }, { label: "Pendência", value: d.pend_deb }, { label: "Outros a revisar", value: outDeb }]).map((r) => <Row key={r.label} label={r.label} value={r.value} />)}
      </div>
      <p className="border-t border-border pt-1 text-center text-[10px] text-muted-foreground">clique para ver os lançamentos do mês</p>
    </div>
  );
}

// Bloco de métrica com hierarquia + drill-down. `emphasis` deixa o número dominante.
function MetricTile({ label, value, hint, tone, icon: Icon, emphasis, onClick }: {
  label: string; value: string; hint?: string; tone: "success" | "destructive" | "turquoise" | "neutral" | "primary";
  icon: React.ComponentType<{ className?: string }>; emphasis?: boolean; onClick?: () => void;
}) {
  const toneMap = {
    success: { text: "text-success", chip: "bg-success/10 text-success ring-success/15", bar: "bg-success" },
    destructive: { text: "text-destructive", chip: "bg-destructive/10 text-destructive ring-destructive/15", bar: "bg-destructive" },
    turquoise: { text: "text-brand-turquoise", chip: "bg-brand-turquoise/10 text-brand-turquoise ring-brand-turquoise/15", bar: "bg-brand-turquoise" },
    neutral: { text: "text-foreground", chip: "bg-muted text-muted-foreground ring-border", bar: "bg-muted-foreground/40" },
    primary: { text: "text-primary", chip: "bg-primary/10 text-primary ring-primary/15", bar: "bg-primary" },
  }[tone];
  return (
    <button type="button" onClick={onClick} disabled={!onClick}
      className={`surface surface-hover group relative flex flex-col overflow-hidden text-left transition-all ${onClick ? "cursor-pointer" : "cursor-default"} ${emphasis ? "p-5" : "p-4"}`}>
      <span className={`absolute inset-y-0 left-0 w-1 ${toneMap.bar}`} />
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-muted-foreground">{label}</p>
        <span className={`flex items-center justify-center rounded-lg ring-1 ${emphasis ? "h-9 w-9" : "h-8 w-8"} ${toneMap.chip}`}><Icon className={emphasis ? "h-5 w-5" : "h-4 w-4"} /></span>
      </div>
      <p className={`mt-2 font-display font-bold tracking-tight tabular-nums ${toneMap.text} ${emphasis ? "text-3xl" : "text-xl"}`}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      {onClick && <span className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-primary opacity-0 transition-opacity group-hover:opacity-100">ver lançamentos <ArrowRight className="h-3 w-3" /></span>}
    </button>
  );
}

const Dashboard = () => {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const colors = useChartColors();
  const { transactions, isLoading: txLoading, addTransaction } = useTransactions();
  const [mode, setMode] = useState<PeriodMode>("month");
  const [anchor, setAnchor] = useState<Date>(new Date());
  const [accountId, setAccountId] = useState("all");
  const [drill, setDrill] = useState<DrillContext | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const range = getPeriodRange(mode, anchor);
  const acc = accountId === "all" ? undefined : accountId;
  const dashboard = useDashboard(range.start, range.end, acc);
  // gráfico: janela dos últimos 12 meses (tendência), independente do período das métricas.
  const chartRange = useMemo(() => { const to = new Date(); const from = new Date(to.getFullYear(), to.getMonth() - 11, 1); return { from: iso(from), to: iso(to) }; }, []);
  const chart = useQuery({ queryKey: ["dash-chart", chartRange, acc], queryFn: () => api.dashboard(chartRange.from, chartRange.to, acc), enabled: !!user, placeholderData: keepPreviousData });
  const { data: accountsData } = useQuery({ queryKey: ["accounts"], queryFn: () => api.listAccounts(), enabled: !!user });

  if (!user) return <Navigate to="/login" replace />;
  const accounts = accountsData?.accounts ?? [];
  const d = dashboard.data;
  const fc = d?.fluxo_caixa;
  const loading = dashboard.isLoading && !d;
  const periodF = { from: iso(range.start), to: iso(range.end), ...(acc ? { account_id: acc } : {}) };
  const firstName = profile?.full_name?.split(" ")[0] || "parceiro";
  const chartData: FluxoRow[] = (chart.data?.fluxo ?? []).map((f) => ({ ...f, m: monthLabel(f.month) }));
  const recent = transactions.slice(0, 6);

  const openDrill = (ctx: DrillContext) => setDrill(ctx);
  const barClick = (month: string, type: "income" | "expense") => {
    const [y, mo] = month.split("-").map(Number);
    const from = `${month}-01`; const to = iso(new Date(y, mo, 0));
    openDrill({ title: type === "income" ? "Entradas brutas" : "Saídas brutas", subtitle: `${new Date(y, mo - 1, 1).toLocaleDateString("pt-BR", { month: "long", year: "numeric" })}`, filters: { from, to, type, ...(acc ? { account_id: acc } : {}) } });
  };

  return (
    <AppShell icon={LayoutDashboard} eyebrow="Visão geral" breadcrumbLabel="Dashboard"
      title={`Olá, ${firstName}! 🧉`} subtitle="Seu centro de comando financeiro — tudo que entrou, saiu e precisa de decisão."
      banner={<SubscriptionBanner />}
      actions={<>
        <Button variant="outline" size="sm" onClick={() => exportTransactionsPdf(transactions, profile?.full_name)} disabled={transactions.length === 0} title="Baixar extrato em PDF">
          <FileDown className="mr-1.5 h-4 w-4" /><span className="hidden sm:inline">Extrato PDF</span>
        </Button>
        <AddTransactionDialog onAdd={(tx) => addTransaction.mutate(tx, { onSuccess: () => toast({ title: "Transação adicionada! 🧉" }), onError: (e) => toast({ title: "Erro ao salvar", description: e.message, variant: "destructive" }) })} isPending={addTransaction.isPending} />
      </>}>

      {!txLoading && <ActivationChecklist hasTransactions={transactions.length > 0} />}

      {/* ── HERO: o saldo é o protagonista ──────────────────────────────────── */}
      <div className="flex flex-col gap-6 border-b border-border/60 pb-7 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[13px] font-medium uppercase tracking-wide text-muted-foreground">
            Saldo em conta
            {dashboard.isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground/60" />}
          </div>
          {loading ? <Skeleton className="mt-3 h-14 w-64" /> : (
            <p className="mt-1.5 font-display text-5xl font-bold leading-[1.05] tracking-[-0.03em] tabular-nums text-foreground sm:text-6xl">{brl(d!.saldo_conta)}</p>
          )}
          <p className="mt-3 text-sm text-muted-foreground">
            <span className="font-medium capitalize text-foreground">{periodTitle(mode, anchor)}</span> · {acc ? accounts.find((a) => a.id === acc)?.name ?? "conta" : "todas as contas"} · inclui transferências entre contas
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex overflow-hidden rounded-lg border border-border bg-background">
              {(["day", "week", "month"] as PeriodMode[]).map((m) => (
                <button key={m} onClick={() => setMode(m)} className={`px-3 py-1.5 text-sm font-medium transition-colors ${mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}>
                  {m === "day" ? "Hoje" : m === "week" ? "Semana" : "Mês"}
                </button>
              ))}
            </div>
            <div className="inline-flex items-center rounded-lg border border-border bg-background">
              <button onClick={() => setAnchor((a) => shiftAnchor(mode, a, -1))} className="flex h-8 w-8 items-center justify-center text-muted-foreground hover:bg-muted" aria-label="Período anterior"><ChevronLeft className="h-4 w-4" /></button>
              <button onClick={() => setAnchor(new Date())} className="px-2 text-xs font-medium text-muted-foreground hover:text-foreground">hoje</button>
              <button onClick={() => setAnchor((a) => shiftAnchor(mode, a, 1))} className="flex h-8 w-8 items-center justify-center text-muted-foreground hover:bg-muted" aria-label="Próximo período"><ChevronRight className="h-4 w-4" /></button>
            </div>
            {accounts.length > 0 && (
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger className="h-9 w-[140px]"><SelectValue placeholder="Conta" /></SelectTrigger>
                <SelectContent><SelectItem value="all">Toda conta</SelectItem>{accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
              </Select>
            )}
          </div>
        </div>

      {dashboard.isError && !d ? (
        /* TM-015: erro da API não pode virar loading infinito — mostra retry. */
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-8 text-center">
          <p className="mb-3 text-sm text-muted-foreground">Não consegui carregar o painel agora. Verifique sua conexão.</p>
          <Button variant="outline" onClick={() => void dashboard.refetch()}>Tentar de novo</Button>
        </div>
      ) : loading || !fc ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
          <div className="grid gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-xl" />)}</div>
          <Skeleton className="h-72 rounded-xl" />
        </div>
      ) : (
        <div className={`space-y-6 transition-opacity ${dashboard.isFetching ? "opacity-60" : "opacity-100"}`}>
          {/* ── NÍVEL 1: FLUXO DE CAIXA REAL (destaque) ─────────────────────── */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Fluxo de Caixa Real · {periodTitle(mode, anchor)}</h2>
              <span className="hidden text-[11px] tabular-nums text-muted-foreground sm:block">
                {brl(fc.saldo_inicial)} <span className="text-success">+ {brl(fc.entradas_brutas)}</span> <span className="text-destructive">− {brl(fc.saidas_brutas)}</span> = <span className="font-semibold text-foreground">{brl(fc.saldo_final)}</span>
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <MetricTile emphasis label="Entradas brutas" value={brl(fc.entradas_brutas)} hint={`${fc.entradas_count} crédito(s) · inclui transferências`} tone="success" icon={ArrowDownLeft}
                onClick={() => openDrill({ title: "Entradas brutas", subtitle: periodTitle(mode, anchor), filters: { ...periodF, type: "income" } })} />
              <MetricTile emphasis label="Saídas brutas" value={brl(fc.saidas_brutas)} hint={`${fc.saidas_count} débito(s) · inclui transferências`} tone="destructive" icon={ArrowUpRight}
                onClick={() => openDrill({ title: "Saídas brutas", subtitle: periodTitle(mode, anchor), filters: { ...periodF, type: "expense" } })} />
            </div>
          </section>

          {/* ── NÍVEL 2: VISÃO GERENCIAL + PENDÊNCIAS ───────────────────────── */}
          <section className="space-y-3">
            <h2 className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Visão Gerencial · o que é renda e gasto de verdade</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <MetricTile label="Consumo real" value={brl(d!.consumo.total)} hint={`${d!.consumo.count} gasto(s) · exclui transferências`} tone="destructive" icon={TrendingDown}
                onClick={() => openDrill({ title: "Consumo real", subtitle: periodTitle(mode, anchor), filters: { ...periodF, movement_class: "expense" } })} />
              <MetricTile label="Receita real" value={brl(d!.receita.total)} hint={`${d!.receita.count} entrada(s) · exclui transferências`} tone="success" icon={TrendingUp}
                onClick={() => openDrill({ title: "Receita real", subtitle: periodTitle(mode, anchor), filters: { ...periodF, movement_class: "income" } })} />
              <MetricTile label="Transferências" value={brl(d!.transferencias.total)} hint={`recebe ${brl(d!.transferencias.recebidas.total)} · envia ${brl(d!.transferencias.enviadas.total)}`} tone="turquoise" icon={ArrowLeftRight}
                onClick={() => openDrill({ title: "Transferências", subtitle: periodTitle(mode, anchor), filters: { ...periodF, movement_class: "transfer" } })} />
            </div>

            {/* Pendências — TAREFA acionável (ou estado organizado) */}
            {d!.pendencias.count > 0 ? (
              <button type="button" onClick={() => navigate("/revisao")}
                className="surface surface-hover flex w-full items-center gap-4 border-l-4 border-l-amber-500 p-4 text-left">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400"><AlertTriangle className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-foreground">{d!.pendencias.count} lançamento(s) esperando sua decisão · <span className="tabular-nums">{brl(d!.pendencias.total)}</span></span>
                  <span className="block text-xs text-muted-foreground">Contam no saldo, mas não em receita/consumo até você confirmar a categoria.</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-amber-600 px-3 py-2 text-sm font-medium text-white dark:bg-amber-500 dark:text-amber-950">Revisar agora <ArrowRight className="h-4 w-4" /></span>
              </button>
            ) : (
              <div className="flex items-center gap-3 rounded-xl border border-success/25 bg-success/[0.05] px-4 py-3">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-success" />
                <p className="text-sm text-foreground">Tudo organizado — <span className="font-medium">{d!.cobertura.classificado_pct}% classificado</span> ({d!.cobertura.classificado}/{d!.cobertura.total} no período). Nada esperando decisão.</p>
              </div>
            )}
          </section>

          {/* ── GRÁFICO INTERATIVO: Entradas × Saídas por mês (drill por barra) ── */}
          <section className="surface p-5">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-foreground">Entradas × Saídas por mês</h3>
                <p className="text-xs text-muted-foreground">Últimos 12 meses · clique numa barra para ver os lançamentos</p>
              </div>
            </div>
            {chartData.length === 0 ? (
              <div className="flex h-56 items-center justify-center text-sm text-muted-foreground">Sem dados no período.</div>
            ) : (
              <div className="h-64 w-full overflow-x-auto">
                <ResponsiveContainer width="100%" height="100%" minWidth={Math.max(360, chartData.length * 64)}>
                  <BarChart data={chartData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={colors.border} />
                    <XAxis dataKey="m" tick={{ fontSize: 12, fill: colors.muted }} axisLine={false} tickLine={false} />
                    <YAxis tickFormatter={brlShort} tick={{ fontSize: 11, fill: colors.muted }} axisLine={false} tickLine={false} width={52} />
                    <Tooltip cursor={{ fill: colors.muted, opacity: 0.08 }} content={<FluxoTooltip colors={colors} />} />
                    <Legend iconType="circle" wrapperStyle={{ fontSize: 12, paddingTop: 8 }} />
                    <Bar dataKey="entradas_brutas" name="Entradas brutas" fill={colors.success} radius={[4, 4, 0, 0]} maxBarSize={44} className="cursor-pointer" onClick={(p: any) => barClick(p.month, "income")} />
                    <Bar dataKey="saidas_brutas" name="Saídas brutas" fill={colors.destructive} radius={[4, 4, 0, 0]} maxBarSize={44} className="cursor-pointer" onClick={(p: any) => barClick(p.month, "expense")} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>

          {/* ── CONSUMO POR CATEGORIA (drill) + RECENTES (abre proveniência) ── */}
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="surface p-5">
              <h3 className="mb-3 font-display text-base font-bold text-foreground">Consumo por categoria <span className="text-xs font-normal text-muted-foreground">(só gasto real)</span></h3>
              {d!.consumo.by_category.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">Sem gastos no período.</p>
              ) : (
                <div className="space-y-1.5">
                  {d!.consumo.by_category.slice(0, 8).map((c) => {
                    const pct = d!.consumo.total > 0 ? (c.total / d!.consumo.total) * 100 : 0;
                    const meta = categoryMeta(c.category); const Icon = meta.icon;
                    return (
                      <button key={c.category} type="button" onClick={() => openDrill({ title: c.category, subtitle: `Consumo · ${periodTitle(mode, anchor)}`, filters: { ...periodF, movement_class: "expense", category: c.category } })}
                        className="group flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/60">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: `${meta.color}1a`, color: meta.color }}><Icon className="h-4 w-4" /></span>
                        <span className="min-w-0 flex-1">
                          <span className="mb-0.5 flex items-center justify-between gap-2 text-sm"><span className="truncate text-foreground">{c.category}</span><span className="shrink-0 tabular-nums text-muted-foreground">{brl(c.total)} · {pct.toFixed(0)}%</span></span>
                          <span className="block h-1.5 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: meta.color }} /></span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="surface p-5">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="font-display text-base font-bold text-foreground">Lançamentos recentes</h3>
                <button onClick={() => navigate("/transacoes")} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">ver todos <Chevron className="h-3 w-3" /></button>
              </div>
              {txLoading ? (
                <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12 rounded-lg" />)}</div>
              ) : recent.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">Nenhum lançamento ainda.</p>
              ) : (
                <ul className="space-y-1">
                  {recent.map((t) => {
                    const meta = categoryMeta(t.category); const Icon = meta.icon;
                    return (
                      <li key={t.id}>
                        <button type="button" onClick={() => setDetailId(t.id)} className="group flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/60">
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: `${meta.color}1a`, color: meta.color }}><Icon className="h-4 w-4" /></span>
                          <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium text-foreground">{t.description || t.category}</span><span className="block truncate text-xs text-muted-foreground">{t.category} · {t.transaction_date.split("-").reverse().slice(0, 2).join("/")}</span></span>
                          <span className={`shrink-0 text-sm font-semibold tabular-nums ${t.type === "income" ? "text-success" : "text-foreground"}`}>{t.type === "income" ? "+" : "−"}{brl(t.amount)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </div>
      )}

      <DrillDownSheet ctx={drill} open={!!drill} onClose={() => setDrill(null)} />
      <TransactionDetailDialog id={detailId} open={!!detailId} onClose={() => setDetailId(null)} />
    </AppShell>
  );
};

export default Dashboard;
