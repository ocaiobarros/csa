import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { useConfirm } from "@/hooks/useConfirm";
import { SubscriptionBanner } from "@/components/dashboard/SubscriptionBanner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/hooks/use-toast";
import { api, type CreditCard, type CardInvoice } from "@/lib/api";
import { CreditCard as CardIcon, Plus, Trash2, Archive, Loader2, ChevronDown, ChevronRight, Check, Pencil } from "lucide-react";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

const Cards = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [closing, setClosing] = useState("");
  const [due, setDue] = useState("");
  const [limit, setLimit] = useState<number | null>(null);
  const [currentInvoice, setCurrentInvoice] = useState<number | null>(null);
  const [parcelas, setParcelas] = useState<{ amount: number | null; count: string }[]>([]);
  const addParcela = () => setParcelas((p) => [...p, { amount: null, count: "" }]);
  const setParcela = (i: number, patch: Partial<{ amount: number | null; count: string }>) =>
    setParcelas((p) => p.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));
  const removeParcela = (i: number) => setParcelas((p) => p.filter((_, idx) => idx !== i));
  const parcelasValidas = parcelas
    .filter((p) => p.amount && Number(p.count) >= 1)
    .map((p) => ({ amount: p.amount as number, count: Number(p.count) }));

  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ["cards"], queryFn: () => api.listCards() });

  const invalidate = () => void qc.invalidateQueries({ queryKey: ["cards"] });
  const fail = (err: unknown) =>
    toast({ variant: "destructive", title: "Deu ruim", description: err instanceof Error ? err.message : "Tente de novo." });

  const create = useMutation({
    mutationFn: () =>
      api.createCard({
        name: name.trim(),
        closing_day: Number(closing),
        due_day: Number(due),
        credit_limit: limit,
        current_invoice: currentInvoice ?? undefined,
        installments: parcelasValidas.length ? parcelasValidas : undefined,
      }),
    onSuccess: () => {
      setName(""); setClosing(""); setDue(""); setLimit(null);
      setCurrentInvoice(null); setParcelas([]);
      invalidate();
      toast({ title: "Cartão cadastrado", description: "Agora diga \"no cartão <nome>\" nas compras." });
    },
    onError: fail,
  });
  const archive = useMutation({ mutationFn: (id: string) => api.updateCard(id, { archived: true }), onSuccess: invalidate, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteCard(id), onSuccess: invalidate, onError: fail });
  const { confirm, dialog } = useConfirm();

  if (!user) return <Navigate to="/login" replace />;

  const cards = data?.cards ?? [];
  const closingN = Number(closing), dueN = Number(due);
  const valido = name.trim() && closingN >= 1 && closingN <= 31 && dueN >= 1 && dueN <= 31;

  return (
    <AppShell
      icon={CardIcon}
      eyebrow="Crédito"
      title="Cartões"
      subtitle="Cadastre seus cartões e acompanhe limite, fatura e vencimento em um só lugar."
      banner={<SubscriptionBanner />}
    >

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/15">
                    <CardIcon className="h-4 w-4" />
                  </span>
                  Novo cartão
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form
                  className="grid gap-4 md:grid-cols-2"
                  onSubmit={(e) => { e.preventDefault(); if (valido) create.mutate(); }}
                >
                  <div className="space-y-1 md:col-span-2">
                    <label className="text-xs font-medium">Nome (apelido)</label>
                    <Input placeholder="Nome do cartão" value={name} onChange={(e) => setName(e.target.value)} />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Dia do vencimento</label>
                    <Input inputMode="numeric" placeholder="dia" value={due} onChange={(e) => setDue(e.target.value)} />
                    <p className="text-xs text-muted-foreground">Quando você paga a fatura (o app do banco mostra).</p>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Dia do fechamento</label>
                    <Input inputMode="numeric" placeholder="dia" value={closing} onChange={(e) => setClosing(e.target.value)} />
                    <p className="text-xs text-muted-foreground">
                      Último dia de compras que entram na fatura. É o <strong>melhor dia de compra menos 1</strong> (melhor dia 1 → fechamento 31).
                    </p>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Limite (opcional)</label>
                    <MoneyInput placeholder="0,00" value={limit} onChange={setLimit} />
                    <p className="text-xs text-muted-foreground">Só pra referência — o disponível é calculado sozinho.</p>
                  </div>
                  <div className="mt-1 space-y-1 border-t border-border/60 pt-4 md:col-span-2">
                    <span className="eyebrow">Já usa esse cartão? (opcional)</span>
                    <p className="text-xs text-muted-foreground">Preencha pra começar com o disponível certo. Deixe vazio se o cartão está zerado.</p>
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Próxima fatura (em aberto)</label>
                    <MoneyInput placeholder="0,00" value={currentInvoice} onChange={setCurrentInvoice} />
                    <p className="text-xs text-muted-foreground">Só o valor que vence na próxima fatura (sem contar parcelas de meses seguintes).</p>
                  </div>
                  <div className="space-y-2 md:col-span-2">
                    <label className="text-xs font-medium">Parcelamentos em andamento</label>
                    {parcelas.map((p, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <MoneyInput placeholder="Valor da parcela" value={p.amount} onChange={(v) => setParcela(i, { amount: v })} />
                        <span className="text-sm text-muted-foreground">×</span>
                        <Input inputMode="numeric" placeholder="faltam" value={p.count} onChange={(e) => setParcela(i, { count: e.target.value })} className="w-20" />
                        <Button type="button" size="icon" variant="ghost" className="h-9 w-9 shrink-0" onClick={() => removeParcela(i)} title="Remover">
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
                      </div>
                    ))}
                    <Button type="button" size="sm" variant="outline" onClick={addParcela}>
                      <Plus className="mr-1 h-4 w-4" />Adicionar parcelamento
                    </Button>
                    <p className="text-xs text-muted-foreground">Valor da parcela × quantas ainda vão vencer <strong>depois</strong> da próxima fatura (não conte a que já está nela). Ex.: parcela 10 de 15 → faltam 5.</p>
                  </div>
                  <div className="md:col-span-2">
                    <Button type="submit" disabled={!valido || create.isPending}>
                      {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="mr-2 h-4 w-4" />Adicionar</>}
                    </Button>
                  </div>
                </form>
                {valido && (
                  <p className="mt-3 rounded-md bg-muted p-2 text-xs text-foreground">
                    ✓ Compras até o dia <strong>{closingN}</strong> entram na fatura; a partir do dia seguinte vão pra próxima. Vence dia <strong>{dueN}</strong>.
                    {limit != null && (
                      <> Disponível: <strong>{(limit - (currentInvoice ?? 0) - parcelasValidas.reduce((s, p) => s + p.amount * p.count, 0)).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</strong>.</>
                    )}
                  </p>
                )}
                <p className="mt-2 text-xs text-muted-foreground">
                  Guardamos só o apelido — nunca o número do cartão. Compras no cartão não saem do saldo até você pagar a fatura.
                </p>
              </CardContent>
            </Card>

            {isLoading ? (
              <div className="space-y-3">{[0, 1].map((i) => <Skeleton key={i} className="h-20 rounded-xl" />)}</div>
            ) : isError ? (
              <EmptyState icon={CardIcon} title="Não consegui carregar" description="Houve um erro ao buscar seus cartões."
                action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
            ) : cards.length === 0 ? (
              <EmptyState
                icon={CardIcon}
                title="Nenhum cartão cadastrado"
                description="Cadastre seu primeiro cartão acima para acompanhar limite, fatura e vencimento."
              />
            ) : (
              <div className="stagger space-y-3">
                {cards.map((c) => (
                  <CardItem key={c.id} card={c} onArchive={() => archive.mutate(c.id)} onDelete={() => confirm({ title: "Excluir este cartão?", description: "Faturas e lançamentos vinculados podem ser afetados. Esta ação não pode ser desfeita.", onConfirm: () => remove.mutate(c.id) })} />
                ))}
              </div>
            )}
      {dialog}
    </AppShell>
  );
};

function CardItem({ card, onArchive, onDelete }: { card: CreditCard; onArchive: () => void; onDelete: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ["card-invoices", card.id],
    queryFn: () => api.listCardInvoices(card.id),
    enabled: open,
  });

  const pay = useMutation({
    mutationFn: (inv: CardInvoice) => api.payInvoice(inv.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["card-invoices", card.id] });
      void qc.invalidateQueries({ queryKey: ["cards"] });
      void qc.invalidateQueries({ queryKey: ["transactions"] });
      toast({ title: "Fatura paga" });
    },
    onError: (err) => toast({ variant: "destructive", title: "Deu ruim", description: err instanceof Error ? err.message : "Tente de novo." }),
  });

  const committed = Number(card.open_total ?? 0); // total comprometido contabilizado
  const nextInvoice = Number(card.next_invoice ?? 0); // só a próxima fatura
  const futuras = Math.max(0, committed - nextInvoice); // parcelas de faturas futuras
  const limit = card.credit_limit != null ? Number(card.credit_limit) : null;
  // Conciliação com o banco: compras pendentes = utilizado no banco − comprometido.
  const bankUsed = card.bank_used_limit != null ? Number(card.bank_used_limit) : null;
  const pendentes = bankUsed != null ? Math.max(0, bankUsed - committed) : 0;
  const totalUsed = bankUsed != null ? Math.max(bankUsed, committed) : committed;
  const available = limit != null ? limit - totalUsed : null;
  const invoices = data?.invoices ?? [];

  const [conciliar, setConciliar] = useState(false);
  const [bankInput, setBankInput] = useState<number | null>(bankUsed);
  const saveBank = useMutation({
    mutationFn: (v: number | null) => api.updateCard(card.id, { bank_used_limit: v }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cards"] });
      setConciliar(false);
      toast({ title: "Cartão conciliado" });
    },
    onError: (err) => toast({ variant: "destructive", title: "Deu ruim", description: err instanceof Error ? err.message : "Tente de novo." }),
  });

  const [editing, setEditing] = useState(false);
  const [eName, setEName] = useState(card.name);
  const [eClose, setEClose] = useState(String(card.closing_day));
  const [eDue, setEDue] = useState(String(card.due_day));
  const [eLimit, setELimit] = useState<number | null>(limit);
  const saveEdit = useMutation({
    mutationFn: () =>
      api.updateCard(card.id, {
        name: eName.trim(),
        closing_day: Number(eClose),
        due_day: Number(eDue),
        credit_limit: eLimit,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["cards"] });
      setEditing(false);
      toast({ title: "Cartão atualizado" });
    },
    onError: (err) => toast({ variant: "destructive", title: "Deu ruim", description: err instanceof Error ? err.message : "Tente de novo." }),
  });
  const editValido = eName.trim() && Number(eClose) >= 1 && Number(eClose) <= 31 && Number(eDue) >= 1 && Number(eDue) <= 31;

  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-3">
          <button className="flex items-center gap-2 text-left" onClick={() => setOpen((o) => !o)}>
            {open ? <ChevronDown className="mt-0.5 h-4 w-4 shrink-0" /> : <ChevronRight className="mt-0.5 h-4 w-4 shrink-0" />}
            <div>
              <p className="font-semibold text-foreground">{card.name}</p>
              <p className="text-xs text-muted-foreground">Fecha dia {card.closing_day} · vence dia {card.due_day}</p>
            </div>
          </button>
          <div className="flex items-center gap-1">
            <Button size="icon" variant="ghost" className="h-8 w-8" title="Editar"
              onClick={() => { setEName(card.name); setEClose(String(card.closing_day)); setEDue(String(card.due_day)); setELimit(limit); setEditing(true); }}>
              <Pencil className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" className="h-8 w-8" title="Arquivar" onClick={onArchive}>
              <Archive className="h-4 w-4" />
            </Button>
            <Button size="icon" variant="ghost" className="h-8 w-8" title="Excluir" onClick={onDelete}>
              <Trash2 className="h-4 w-4 text-destructive" />
            </Button>
          </div>
        </div>

        {editing && (
          <div className="mt-3 grid gap-2 rounded-md border bg-muted/40 p-3 sm:grid-cols-2">
            <div className="space-y-1 sm:col-span-2">
              <label className="text-xs font-medium">Nome</label>
              <Input value={eName} onChange={(e) => setEName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Fecha dia</label>
              <Input inputMode="numeric" value={eClose} onChange={(e) => setEClose(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">Vence dia</label>
              <Input inputMode="numeric" value={eDue} onChange={(e) => setEDue(e.target.value)} />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label className="text-xs font-medium">Limite</label>
              <MoneyInput placeholder="0,00" value={eLimit} onChange={setELimit} />
            </div>
            <div className="flex gap-2 sm:col-span-2">
              <Button size="sm" onClick={() => saveEdit.mutate()} disabled={!editValido || saveEdit.isPending}>
                {saveEdit.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Salvar"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancelar</Button>
            </div>
          </div>
        )}

        <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 lg:grid-cols-5">
          <div>
            <p className="text-xs text-muted-foreground">Próxima fatura</p>
            <p className="font-mono font-semibold text-foreground">{brl(nextInvoice)}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Parcelas futuras</p>
            <p className="font-mono font-semibold text-foreground">{brl(futuras)}</p>
          </div>
          {bankUsed != null && (
            <div>
              <p className="text-xs text-muted-foreground">Compras recentes/pendentes</p>
              <p className="font-mono font-semibold text-foreground">{brl(pendentes)}</p>
            </div>
          )}
          <div>
            <p className="text-xs text-muted-foreground">{bankUsed != null ? "Total utilizado" : "Comprometido"}</p>
            <p className="font-mono font-semibold text-muted-foreground">{brl(totalUsed)}</p>
          </div>
          {limit != null && (
            <div>
              <p className="text-xs text-muted-foreground">Disponível</p>
              <p className={`font-mono font-semibold ${available != null && available < 0 ? "text-destructive" : "text-foreground"}`}>
                {brl(available ?? 0)}
              </p>
            </div>
          )}
        </div>

        {/* Conciliação com o banco: um número, diferença automática. */}
        {conciliar ? (
          <div className="mt-3 flex flex-wrap items-end gap-2 rounded-md border bg-muted/40 p-3">
            <div className="space-y-1">
              <label className="text-xs font-medium">Limite utilizado no app do banco</label>
              <MoneyInput placeholder="0,00" value={bankInput} onChange={setBankInput} className="w-40" />
            </div>
            <Button size="sm" onClick={() => saveBank.mutate(bankInput)} disabled={saveBank.isPending}>
              {saveBank.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Salvar"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConciliar(false)}>Cancelar</Button>
            {bankUsed != null && (
              <Button size="sm" variant="ghost" className="text-destructive" onClick={() => saveBank.mutate(null)}>Remover conciliação</Button>
            )}
            <p className="w-full text-xs text-muted-foreground">
              Informe o "limite utilizado" que o app do banco mostra. A diferença pro que está cadastrado vira "compras recentes/pendentes" — sem você classificar compra por compra.
            </p>
          </div>
        ) : (
          <button className="mt-2 text-xs font-medium text-primary hover:underline" onClick={() => { setBankInput(bankUsed); setConciliar(true); }}>
            {bankUsed != null ? "Reconciliar com o banco" : "Conciliar com o banco"}
          </button>
        )}

        {open && (
          <div className="mt-4 space-y-2 border-t pt-3">
            {isLoading ? (
              <Skeleton className="h-16 rounded-lg" />
            ) : invoices.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma fatura ainda. Registre uma compra "no cartão {card.name}".</p>
            ) : (
              invoices.map((inv) => (
                <div key={inv.id} className="flex items-center justify-between gap-3 rounded-lg border bg-card p-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <p className="font-medium text-foreground">Vence {fmtDate(inv.due_date)}</p>
                      {inv.status === "paid" && <Badge variant="secondary">Paga</Badge>}
                    </div>
                    <p className="text-xs text-muted-foreground">Fecha {fmtDate(inv.closing_date)}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-foreground">{brl(Number(inv.total))}</span>
                    {inv.status !== "paid" && (
                      <Button size="sm" variant="outline" onClick={() => pay.mutate(inv)} disabled={pay.isPending}>
                        {pay.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Check className="mr-1 h-4 w-4" />Pagar</>}
                      </Button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default Cards;
