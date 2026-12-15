// Transações — ÁREA OPERACIONAL viva. Tudo real, nada decorativo:
//  • filtros server-side com CHIPS removíveis/combináveis; resumo reage ao filtro;
//  • paginação real (infinite, LIMIT/OFFSET) — não renderiza 10 mil linhas de uma vez;
//  • linha com hover/foco + seleção; clique abre o drawer de PROVENIÊNCIA + comprovante;
//  • SELEÇÃO EM LOTE → barra de ação contextual (categorizar em lote, excluir em lote);
//  • ações destrutivas com confirmação. Zero mudança de cálculo.
import { useMemo, useState, useEffect } from "react";
import { useQuery, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { SubscriptionBanner } from "@/components/dashboard/SubscriptionBanner";
import { AddTransactionDialog } from "@/components/dashboard/AddTransactionDialog";
import { TransactionDetailDialog } from "@/components/dashboard/TransactionDetailDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useTransactions, type NewTransaction, type Transaction } from "@/hooks/useTransactions";
import { useToast } from "@/hooks/use-toast";
import { categoryMeta, withAlpha } from "@/lib/categories";
import { fmtDayMonth, fmtTime, parseLocalDate } from "@/lib/utils";
import { exportTransactionsPdf } from "@/lib/exportPdf";
import { api, type MovementClass } from "@/lib/api";
import { ArrowLeftRight, ArrowUpRight, Trash2, FileDown, Search, CreditCard, TrendingUp, TrendingDown, Scale, X, Tag, Loader2, CheckCheck } from "lucide-react";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const refDate = (t: Transaction) => (t.status === "planned" && t.due_date ? t.due_date : t.transaction_date);

type TypeF = "all" | "income" | "expense";
type StatusF = "all" | "realized" | "planned";
type PeriodF = "all" | "month" | "prev" | "90d" | "year";
const PERIOD_LABEL: Record<PeriodF, string> = { all: "Todo período", month: "Este mês", prev: "Mês passado", "90d": "Últimos 90 dias", year: "Este ano" };
const CLASS_LABEL: Record<string, string> = { expense: "Gasto", income: "Receita", transfer: "Transferência", needs_review: "Em revisão" };
const PAGE = 50;

function periodRange(p: PeriodF): { from?: string; to?: string } {
  const now = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (p === "month") return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: iso(new Date(now.getFullYear(), now.getMonth() + 1, 0)) };
  if (p === "prev") return { from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: iso(new Date(now.getFullYear(), now.getMonth(), 0)) };
  if (p === "90d") { const f = new Date(now); f.setDate(f.getDate() - 90); return { from: iso(f), to: iso(now) }; }
  if (p === "year") return { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31` };
  return {};
}
function monthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  const s = new Date(y, m - 1, 1).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const Transactions = () => {
  const { user, profile } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const { addTransaction } = useTransactions();
  const { data: cardsData } = useQuery({ queryKey: ["cards"], queryFn: () => api.listCards() });
  const { data: accountsData } = useQuery({ queryKey: ["accounts"], queryFn: () => api.listAccounts() });
  const { data: catData } = useQuery({ queryKey: ["categories"], queryFn: () => api.listCategories(), enabled: !!user });

  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [typeF, setTypeF] = useState<TypeF>("all");
  const [statusF, setStatusF] = useState<StatusF>("all");
  const [catF, setCatF] = useState("all");
  const [cardF, setCardF] = useState("all");
  const [accountF, setAccountF] = useState("all");
  const [classF, setClassF] = useState("all");
  const [periodF, setPeriodF] = useState<PeriodF>("all");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState<{ ids: string[] } | null>(null);
  useEffect(() => { const t = setTimeout(() => setDebounced(search), 300); return () => clearTimeout(t); }, [search]);

  const cardsMap = useMemo(() => { const m = new Map<string, string>(); for (const c of cardsData?.cards ?? []) m.set(c.id, c.name); return m; }, [cardsData]);
  const range = periodRange(periodF);
  const filters = {
    q: debounced || undefined,
    type: typeF === "all" ? undefined : typeF,
    status: statusF === "all" ? undefined : statusF,
    category: catF === "all" ? undefined : catF,
    card_id: cardF !== "all" && cardF !== "none" ? cardF : undefined,
    account_id: accountF === "all" ? undefined : accountF,
    movement_class: classF === "all" ? undefined : (classF as MovementClass),
    from: range.from, to: range.to,
  };

  const listQ = useInfiniteQuery({
    queryKey: ["transactions", "search", filters],
    queryFn: ({ pageParam = 0 }) => api.searchTransactions({ ...filters, limit: PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => { const loaded = pages.reduce((n, p) => n + p.transactions.length, 0); return loaded < last.total ? loaded : undefined; },
    enabled: !!user,
  });
  const transactions = useMemo(() => listQ.data?.pages.flatMap((p) => p.transactions) ?? [], [listQ.data]);
  const totals = listQ.data?.pages[0]?.summary ?? { income: 0, expense: 0, result: 0 };
  const total = listQ.data?.pages[0]?.total ?? 0;

  const categories = useMemo(() => [...new Set((catData?.categories ?? []).map((c) => c.name))].sort((a, b) => a.localeCompare(b)), [catData]);
  const accounts = accountsData?.accounts ?? [];

  const groups = useMemo(() => {
    const map = new Map<string, Transaction[]>();
    for (const t of transactions) {
      const d = parseLocalDate(refDate(t));
      const key = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}` : "0000-00";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(t);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([key, list]) => {
      let inc = 0, exp = 0;
      for (const t of list) { if (t.type === "income") inc += Number(t.amount); else exp += Number(t.amount); }
      return { key, label: key === "0000-00" ? "Sem data" : monthLabel(key), items: list, result: inc - exp };
    });
  }, [transactions]);

  const invalidate = () => { void qc.invalidateQueries({ queryKey: ["transactions"] }); void qc.invalidateQueries({ queryKey: ["transactions-summary"] }); void qc.invalidateQueries({ queryKey: ["dashboard"] }); void qc.invalidateQueries({ queryKey: ["review"] }); };
  const bulkCategorize = useMutation({
    mutationFn: (v: { ids: string[]; category: string; movement_class: MovementClass }) => api.reviewApply({ ids: v.ids, category: v.category, movement_class: v.movement_class }),
    onSuccess: (_r, v) => { invalidate(); setSelected(new Set()); toast({ title: `${v.ids.length} lançamento(s) categorizado(s)` }); },
    onError: (e) => toast({ title: "Erro ao categorizar", description: (e as Error).message, variant: "destructive" }),
  });
  const bulkDelete = useMutation({
    mutationFn: async (ids: string[]) => { for (const id of ids) await api.deleteTransaction(id); return ids.length; },
    onSuccess: (n) => { invalidate(); setSelected(new Set()); setConfirmDelete(null); toast({ title: `${n} lançamento(s) removido(s)` }); },
    onError: (e) => { toast({ title: "Erro ao remover", description: (e as Error).message, variant: "destructive" }); setConfirmDelete(null); },
  });

  if (!user) return <Navigate to="/login" replace />;

  const handleAdd = (tx: NewTransaction) => addTransaction.mutate(tx, {
    onSuccess: (res) => { invalidate(); toast({ title: "Transação adicionada! 🧉" }); if (res.cardAlert) toast({ title: "Limite do cartão", description: res.cardAlert, variant: "destructive", duration: 8000 }); },
    onError: (e) => toast({ title: "Erro ao salvar", description: e.message, variant: "destructive" }),
  });

  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const selectAllVisible = () => setSelected(new Set(transactions.map((t) => t.id)));

  // chips de filtros ativos (removíveis)
  const chips: { key: string; label: string; clear: () => void }[] = [];
  if (debounced) chips.push({ key: "q", label: `"${debounced}"`, clear: () => setSearch("") });
  if (typeF !== "all") chips.push({ key: "type", label: typeF === "income" ? "Entradas" : "Saídas", clear: () => setTypeF("all") });
  if (statusF !== "all") chips.push({ key: "status", label: statusF === "realized" ? "Realizadas" : "Previstas", clear: () => setStatusF("all") });
  if (periodF !== "all") chips.push({ key: "period", label: PERIOD_LABEL[periodF], clear: () => setPeriodF("all") });
  if (catF !== "all") chips.push({ key: "cat", label: catF, clear: () => setCatF("all") });
  if (classF !== "all") chips.push({ key: "class", label: CLASS_LABEL[classF] ?? classF, clear: () => setClassF("all") });
  if (accountF !== "all") chips.push({ key: "acc", label: accounts.find((a) => a.id === accountF)?.name ?? "Conta", clear: () => setAccountF("all") });
  if (cardF !== "all") chips.push({ key: "card", label: `Cartão ${cardsMap.get(cardF) ?? ""}`, clear: () => setCardF("all") });
  const clearAll = () => { setSearch(""); setTypeF("all"); setStatusF("all"); setCatF("all"); setCardF("all"); setAccountF("all"); setClassF("all"); setPeriodF("all"); };
  const anyFilter = chips.length > 0;

  return (
    <AppShell icon={ArrowLeftRight} eyebrow="Movimentações" title="Transações"
      subtitle="Todos os lançamentos — filtre, selecione em lote e abra a origem de cada um."
      banner={<SubscriptionBanner />}
      actions={<>
        <Button variant="outline" size="sm" onClick={() => exportTransactionsPdf(transactions, profile?.full_name)} disabled={transactions.length === 0} title="Baixar em PDF">
          <FileDown className="mr-1.5 h-4 w-4" /><span className="hidden sm:inline">PDF</span>
        </Button>
        <AddTransactionDialog onAdd={handleAdd} isPending={addTransaction.isPending} />
      </>}>

      {/* Resumo que reflete o FILTRO atual (server-side) */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="surface flex items-center gap-3 p-4"><span className="flex h-9 w-9 items-center justify-center rounded-lg bg-success/10 text-success ring-1 ring-success/15"><TrendingUp className="h-4 w-4" /></span><span><span className="block text-xs text-muted-foreground">Entradas</span><span className="block font-display text-lg font-bold tabular-nums text-success">{brl(totals.income)}</span></span></div>
        <div className="surface flex items-center gap-3 p-4"><span className="flex h-9 w-9 items-center justify-center rounded-lg bg-destructive/10 text-destructive ring-1 ring-destructive/15"><TrendingDown className="h-4 w-4" /></span><span><span className="block text-xs text-muted-foreground">Saídas</span><span className="block font-display text-lg font-bold tabular-nums text-destructive">{brl(totals.expense)}</span></span></div>
        <div className="surface flex items-center gap-3 p-4"><span className={`flex h-9 w-9 items-center justify-center rounded-lg ring-1 ${totals.result >= 0 ? "bg-success/10 text-success ring-success/15" : "bg-destructive/10 text-destructive ring-destructive/15"}`}><Scale className="h-4 w-4" /></span><span><span className="block text-xs text-muted-foreground">Resultado · {total} no filtro</span><span className={`block font-display text-lg font-bold tabular-nums ${totals.result >= 0 ? "text-success" : "text-destructive"}`}>{brl(totals.result)}</span></span></div>
      </div>

      {/* FilterBar */}
      <div className="surface space-y-3 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Buscar por descrição ou categoria" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-8" />
          </div>
          <Select value={typeF} onValueChange={(v) => setTypeF(v as TypeF)}><SelectTrigger className="w-[120px]"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Tipo</SelectItem><SelectItem value="income">Entradas</SelectItem><SelectItem value="expense">Saídas</SelectItem></SelectContent></Select>
          <Select value={periodF} onValueChange={(v) => setPeriodF(v as PeriodF)}><SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger><SelectContent>{(Object.keys(PERIOD_LABEL) as PeriodF[]).map((p) => <SelectItem key={p} value={p}>{PERIOD_LABEL[p]}</SelectItem>)}</SelectContent></Select>
          <Select value={classF} onValueChange={setClassF}><SelectTrigger className="w-[140px]"><SelectValue placeholder="Natureza" /></SelectTrigger><SelectContent><SelectItem value="all">Natureza</SelectItem><SelectItem value="expense">Gasto</SelectItem><SelectItem value="income">Receita</SelectItem><SelectItem value="transfer">Transferência</SelectItem><SelectItem value="needs_review">Em revisão</SelectItem></SelectContent></Select>
          <Select value={catF} onValueChange={setCatF}><SelectTrigger className="w-[150px]"><SelectValue placeholder="Categoria" /></SelectTrigger><SelectContent><SelectItem value="all">Categoria</SelectItem>{categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent></Select>
          {accounts.length > 0 && <Select value={accountF} onValueChange={setAccountF}><SelectTrigger className="w-[130px]"><SelectValue placeholder="Conta" /></SelectTrigger><SelectContent><SelectItem value="all">Conta</SelectItem>{accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent></Select>}
          <Select value={statusF} onValueChange={(v) => setStatusF(v as StatusF)}><SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="all">Situação</SelectItem><SelectItem value="realized">Realizadas</SelectItem><SelectItem value="planned">Previstas</SelectItem></SelectContent></Select>
        </div>
        {/* chips ativos, removíveis */}
        {anyFilter && (
          <div className="flex flex-wrap items-center gap-1.5">
            {chips.map((c) => (
              <button key={c.key} onClick={c.clear} className="group inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-destructive/40 hover:bg-destructive/5">
                {c.label}<X className="h-3 w-3 text-muted-foreground group-hover:text-destructive" />
              </button>
            ))}
            <button onClick={clearAll} className="ml-1 text-xs font-medium text-muted-foreground hover:text-foreground hover:underline">limpar tudo</button>
          </div>
        )}
      </div>

      {/* Lista */}
      {listQ.isLoading ? (
        <div className="space-y-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>
      ) : groups.length === 0 ? (
        <EmptyState icon={ArrowLeftRight} title={anyFilter ? "Nada com esses filtros" : "Nenhum lançamento ainda"}
          description={anyFilter ? "Ajuste ou limpe os filtros." : "Adicione seu primeiro lançamento. 🧉"}
          action={anyFilter ? <Button variant="outline" size="sm" onClick={clearAll}><X className="mr-1 h-4 w-4" />Limpar filtros</Button> : <AddTransactionDialog onAdd={handleAdd} isPending={addTransaction.isPending} />} />
      ) : (
        <div className={`space-y-6 ${selected.size > 0 ? "pb-24" : ""} ${listQ.isFetching && !listQ.isFetchingNextPage ? "opacity-60 transition-opacity" : ""}`}>
          {groups.map((g) => (
            <div key={g.key}>
              <div className="mb-2 flex items-center justify-between px-1">
                <h3 className="font-display text-sm font-semibold text-foreground">{g.label}</h3>
                <span className="text-xs text-muted-foreground">{g.items.length} · resultado <span className={g.result >= 0 ? "text-success" : "text-destructive"}>{brl(g.result)}</span></span>
              </div>
              <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
                {g.items.map((t, i) => (
                  <Row key={t.id} t={t} cardName={t.card_id ? cardsMap.get(t.card_id) : undefined} selected={selected.has(t.id)}
                    onToggle={() => toggle(t.id)} onOpen={() => setDetailId(t.id)} onDelete={() => setConfirmDelete({ ids: [t.id] })} border={i > 0} />
                ))}
              </div>
            </div>
          ))}
          {listQ.hasNextPage && (
            <div className="flex justify-center pt-1">
              <Button variant="outline" onClick={() => listQ.fetchNextPage()} disabled={listQ.isFetchingNextPage}>
                {listQ.isFetchingNextPage ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Carregando…</> : `Carregar mais (${transactions.length} de ${total})`}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Barra de AÇÃO em LOTE (contextual) */}
      {selected.size > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 px-4 py-3 shadow-lg backdrop-blur-lg md:bottom-4 md:left-1/2 md:right-auto md:w-auto md:-translate-x-1/2 md:rounded-2xl md:border">
          <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-3">
            <span className="text-sm font-semibold text-foreground">{selected.size} selecionado(s)</span>
            <button onClick={selectAllVisible} className="text-xs text-primary hover:underline">selecionar {transactions.length} visíveis</button>
            <div className="ml-auto flex items-center gap-2">
              <BulkCategorize categories={categories} pending={bulkCategorize.isPending}
                onApply={(category, movement_class) => bulkCategorize.mutate({ ids: [...selected], category, movement_class })} />
              <Button variant="outline" size="sm" className="text-destructive hover:bg-destructive/10" onClick={() => setConfirmDelete({ ids: [...selected] })}><Trash2 className="mr-1.5 h-4 w-4" />Excluir</Button>
              <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>Cancelar</Button>
            </div>
          </div>
        </div>
      )}

      <TransactionDetailDialog id={detailId} open={detailId !== null} onClose={() => setDetailId(null)} />
      <ConfirmDialog open={!!confirmDelete} onOpenChange={(o) => !o && setConfirmDelete(null)}
        title={`Excluir ${confirmDelete?.ids.length ?? 0} lançamento(s)?`}
        description="Essa ação não pode ser desfeita. O saldo será ajustado."
        confirmLabel="Excluir" pending={bulkDelete.isPending}
        onConfirm={() => confirmDelete && bulkDelete.mutate(confirmDelete.ids)} />
    </AppShell>
  );
};

// Categorizar em lote — popover com categoria + natureza reais (reviewApply).
function BulkCategorize({ categories, onApply, pending }: { categories: string[]; onApply: (c: string, m: MovementClass) => void; pending: boolean }) {
  const [open, setOpen] = useState(false);
  const [cat, setCat] = useState("");
  const [cls, setCls] = useState<MovementClass>("expense");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button size="sm"><Tag className="mr-1.5 h-4 w-4" />Categorizar</Button></PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3">
        <p className="text-sm font-semibold text-foreground">Categorizar selecionados</p>
        <Select value={cat} onValueChange={setCat}><SelectTrigger><SelectValue placeholder="Categoria" /></SelectTrigger><SelectContent>{categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent></Select>
        <Select value={cls} onValueChange={(v) => setCls(v as MovementClass)}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="expense">Gasto</SelectItem><SelectItem value="income">Receita</SelectItem><SelectItem value="transfer">Transferência</SelectItem></SelectContent></Select>
        <Button className="w-full" size="sm" disabled={!cat || pending} onClick={() => { onApply(cat, cls); setOpen(false); }}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><CheckCheck className="mr-1.5 h-4 w-4" />Aplicar</>}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function Row({ t, cardName, selected, onToggle, onOpen, onDelete, border }: {
  t: Transaction; cardName?: string; selected: boolean; onToggle: () => void; onOpen: () => void; onDelete: () => void; border: boolean;
}) {
  const meta = categoryMeta(t.category);
  const isIncome = t.type === "income";
  const isPix = t.category === "PIX";
  const Icon = isPix ? meta.icon : isIncome ? ArrowUpRight : meta.icon;
  const tint = isPix ? meta.color : isIncome ? "#16a34a" : meta.color;
  const isPlanned = t.status === "planned";
  const isTransfer = t.movement_class === "transfer";
  const needsReview = t.category_status === "needs_review";
  return (
    <div className={`group flex items-center gap-2 px-3 py-2.5 transition-colors hover:bg-muted/40 ${selected ? "bg-primary/[0.04]" : ""} ${border ? "border-t" : ""}`}>
      <Checkbox checked={selected} onCheckedChange={onToggle} aria-label="Selecionar" className={`shrink-0 transition-opacity ${selected ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`} />
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title="Ver origem e comprovante">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: withAlpha(tint, 0.12), color: tint }}><Icon className="h-4 w-4" /></div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="truncate text-sm font-medium text-foreground">{t.description || t.category}</p>
            {isPlanned && <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">Previsto</Badge>}
            {isTransfer && <Badge variant="outline" className="h-4 px-1.5 text-[10px] text-brand-turquoise">Transferência</Badge>}
            {needsReview && <Badge variant="outline" className="h-4 px-1.5 text-[10px] text-amber-600">Revisar</Badge>}
            {cardName && <Badge variant="outline" className="h-4 gap-0.5 px-1.5 text-[10px]"><CreditCard className="h-2.5 w-2.5" />{cardName}</Badge>}
          </div>
          <p className="truncate text-xs text-muted-foreground">{t.category} · {fmtDayMonth(refDate(t))}{!isPlanned && t.occurred_time_precision === "second" && fmtTime(t.occurred_at) ? `, ${fmtTime(t.occurred_at)}` : ""}</p>
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        <span className={`font-display text-sm font-semibold tabular-nums ${isTransfer ? "text-brand-turquoise" : isIncome ? "text-success" : "text-destructive"}`}>{isIncome ? "+" : "−"}{brl(Number(t.amount))}</span>
        <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100" onClick={onDelete} title="Remover"><Trash2 className="h-3.5 w-3.5" /></Button>
      </div>
    </div>
  );
}

export default Transactions;
