// Orçamentos / metas por categoria (tabela budgets, mig 013 — antes só via WhatsApp).
// Define um teto mensal por categoria e acompanha o quanto já foi usado no mês.
// O "gasto" é o MESMO do dashboard (despesa realizada, sem transferências).
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { useConfirm } from "@/hooks/useConfirm";
import { SubscriptionBanner } from "@/components/dashboard/SubscriptionBanner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { MoneyInput } from "@/components/ui/money-input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { api, type Budget } from "@/lib/api";
import { Target, Plus, Trash2, Loader2, Pencil, TrendingUp, AlertTriangle } from "lucide-react";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const LEVEL: Record<Budget["level"], { bar: string; text: string; ring: string }> = {
  ok: { bar: "bg-primary", text: "text-primary", ring: "ring-primary/15" },
  warning: { bar: "bg-[hsl(var(--warning))]", text: "text-[hsl(var(--warning))]", ring: "ring-[hsl(var(--warning))]/20" },
  over: { bar: "bg-destructive", text: "text-destructive", ring: "ring-destructive/20" },
};

const Budgets = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [category, setCategory] = useState("");
  const [amount, setAmount] = useState<number | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ["budgets"], queryFn: () => api.listBudgets(), enabled: !!user });
  const { data: catData } = useQuery({ queryKey: ["categories"], queryFn: () => api.listCategories(), enabled: !!user });
  const invalidate = () => void qc.invalidateQueries({ queryKey: ["budgets"] });
  const fail = (e: unknown) => toast({ variant: "destructive", title: "Deu ruim", description: e instanceof Error ? e.message : "Tente de novo." });

  const save = useMutation({
    mutationFn: () => api.createBudget({ category: category.trim(), amount: amount as number }),
    onSuccess: () => { setCategory(""); setAmount(null); setEditing(null); invalidate(); toast({ title: "Meta salva", description: "Vou acompanhar o gasto do mês nessa categoria." }); },
    onError: fail,
  });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteBudget(id), onSuccess: () => { invalidate(); toast({ title: "Meta removida" }); }, onError: fail });
  const { confirm, dialog } = useConfirm();

  if (!user) return <Navigate to="/login" replace />;
  const budgets = data?.budgets ?? [];
  const totals = data?.totals ?? { amount: 0, spent: 0 };
  const expenseCats = (catData?.categories ?? []).filter((c) => c.type === "expense");
  // categorias ainda sem meta (evita duplicar; editar reusa a existente)
  const usedCats = new Set(budgets.map((b) => b.category));
  const available = expenseCats.filter((c) => !usedCats.has(c.name) || c.name === category);
  const totalPct = totals.amount > 0 ? Math.round((totals.spent / totals.amount) * 100) : 0;

  const startEdit = (b: Budget) => { setEditing(b.id); setCategory(b.category); setAmount(b.amount); };

  return (
    <AppShell icon={Target} eyebrow="Financeiro" title="Orçamentos"
      subtitle="Defina um teto mensal por categoria — o CSA-Infra+ acompanha e avisa quando você chega perto."
      banner={<SubscriptionBanner />}>

      {/* Form nova/editar meta */}
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">{editing ? "Editar meta" : "Nova meta"}</CardTitle></CardHeader>
        <CardContent>
          <form className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]"
            onSubmit={(e) => { e.preventDefault(); if (category.trim() && amount && amount > 0) save.mutate(); }}>
            <Select value={category} onValueChange={setCategory} disabled={!!editing}>
              <SelectTrigger aria-label="Categoria de despesa"><SelectValue placeholder="Categoria de despesa" /></SelectTrigger>
              <SelectContent>
                {available.length === 0
                  ? <div className="px-2 py-1.5 text-sm text-muted-foreground">Todas as categorias já têm meta.</div>
                  : available.map((c) => <SelectItem key={c.id} value={c.name}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <MoneyInput value={amount} onChange={setAmount} placeholder="Teto mensal (R$)" aria-label="Teto mensal em reais" />
            <div className="flex gap-2">
              <Button type="submit" disabled={!category.trim() || !amount || save.isPending}>
                {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="mr-1.5 h-4 w-4" />{editing ? "Salvar" : "Criar"}</>}
              </Button>
              {editing && <Button type="button" variant="ghost" onClick={() => { setEditing(null); setCategory(""); setAmount(null); }}>Cancelar</Button>}
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Resumo do mês */}
      {budgets.length > 0 && (
        <div className="surface flex flex-wrap items-center justify-between gap-4 p-5">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Total orçado no mês</p>
            <p className="font-display text-2xl font-bold tabular-nums text-foreground">{brl(totals.amount)}</p>
          </div>
          <div className="min-w-[180px] flex-1">
            <div className="mb-1 flex items-center justify-between text-sm">
              <span className="text-muted-foreground">Usado</span>
              <span className={`font-semibold tabular-nums ${totalPct >= 100 ? "text-destructive" : "text-foreground"}`}>{brl(totals.spent)} · {totalPct}%</span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-muted">
              <span className={`block h-full rounded-full ${totalPct >= 100 ? "bg-destructive" : totalPct >= 80 ? "bg-[hsl(var(--warning))]" : "bg-primary"}`} style={{ width: `${Math.min(100, totalPct)}%` }} />
            </div>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
      ) : isError ? (
        <EmptyState icon={Target} title="Não consegui carregar" description="Houve um erro ao buscar suas metas."
          action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
      ) : budgets.length === 0 ? (
        <EmptyState icon={Target} title="Nenhuma meta ainda"
          description="Defina um teto mensal para uma categoria (ex.: Alimentação) e acompanhe o quanto já usou no mês." />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {budgets.map((b) => {
            const c = LEVEL[b.level];
            return (
              <div key={b.id} className="surface surface-hover p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-foreground">{b.category}</p>
                    <p className="text-sm text-muted-foreground">Teto {brl(b.amount)}/mês</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground" title="Editar" onClick={() => startEdit(b)}><Pencil className="h-3.5 w-3.5" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive" title="Remover" onClick={() => confirm({ title: "Excluir esta meta?", description: "Esta ação não pode ser desfeita.", onConfirm: () => remove.mutate(b.id) })}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </div>
                </div>
                <div className="mt-3">
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className={`flex items-center gap-1 font-semibold tabular-nums ${c.text}`}>
                      {b.level === "over" ? <AlertTriangle className="h-3.5 w-3.5" /> : <TrendingUp className="h-3.5 w-3.5" />}
                      {brl(b.spent)}
                    </span>
                    <span className="tabular-nums text-muted-foreground">{b.pct}%</span>
                  </div>
                  <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                    <span className={`block h-full rounded-full ${c.bar}`} style={{ width: `${Math.min(100, b.pct)}%` }} />
                  </div>
                  <p className="mt-1.5 text-xs text-muted-foreground">
                    {b.level === "over" ? `Estourou em ${brl(b.spent - b.amount)}` : `Restam ${brl(b.remaining)}`}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {dialog}
    </AppShell>
  );
};

export default Budgets;
