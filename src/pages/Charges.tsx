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
import { StatCard } from "@/components/ui/stat-card";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { withAlpha } from "@/lib/categories";
import { api, type Charge, type ChargeDirection } from "@/lib/api";
import { Receipt, Plus, Check, Trash2, Loader2, ArrowDownLeft, ArrowUpRight, AlertTriangle } from "lucide-react";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

// due_date vem como 'YYYY-MM-DD'. new Date('2026-08-15') seria interpretado em
// UTC e poderia mostrar o dia anterior — por isso a formatação é manual.
function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

const Charges = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [tab, setTab] = useState<ChargeDirection>("receivable");
  const [name, setName] = useState("");
  const [amount, setAmount] = useState<number | null>(null);
  const [due, setDue] = useState("");

  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ["charges"], queryFn: () => api.listCharges() });

  const invalidate = () => void qc.invalidateQueries({ queryKey: ["charges"] });
  const fail = (err: unknown) =>
    toast({ variant: "destructive", title: "Deu ruim", description: err instanceof Error ? err.message : "Tente de novo." });

  const create = useMutation({
    mutationFn: () =>
      api.createCharge({
        direction: tab,
        counterparty_name: name.trim(),
        amount: amount ?? 0,
        due_date: due || null,
      }),
    onSuccess: () => {
      setName(""); setAmount(null); setDue("");
      invalidate();
      toast({ title: "Cobrança criada", description: due ? "Te lembro 3 dias antes e no dia." : undefined });
    },
    onError: fail,
  });
  const pay = useMutation({ mutationFn: (id: string) => api.markChargePaid(id), onSuccess: invalidate, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteCharge(id), onSuccess: invalidate, onError: fail });
  const { confirm, dialog } = useConfirm();

  if (!user) return <Navigate to="/login" replace />;

  const charges = data?.charges ?? [];
  const totals = data?.totals ?? { receivable_open: 0, payable_open: 0 };
  const valorValido = (amount ?? 0) > 0;

  const lista = (dir: ChargeDirection) => charges.filter((c) => c.direction === dir);

  const linha = (c: Charge) => {
    const paid = c.status === "paid";
    const tone = paid ? "#16a34a" : c.is_overdue ? "#dc2626" : c.direction === "receivable" ? "#16a34a" : "#f97316";
    const StatusIcon = paid ? Check : c.is_overdue ? AlertTriangle : c.direction === "receivable" ? ArrowDownLeft : ArrowUpRight;
    return (
      <div key={c.id} className="surface surface-hover group flex items-center justify-between gap-3 p-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: withAlpha(tone, 0.12), color: tone }}>
            <StatusIcon className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className={`font-medium ${paid ? "text-muted-foreground line-through" : "text-foreground"}`}>
                {c.counterparty_name}
              </p>
              {paid && <Badge variant="secondary">Paga</Badge>}
              {c.is_overdue && <Badge variant="destructive">Atrasada</Badge>}
            </div>
            <p className="text-xs text-muted-foreground">
              {c.due_date ? `Vence ${fmtDate(c.due_date)}` : "Sem vencimento"}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-display font-bold tabular-nums text-foreground">{brl(Number(c.amount))}</span>
          {!paid && (
            <Button size="icon" variant="ghost" className="h-8 w-8" title="Marcar como paga" onClick={() => pay.mutate(c.id)}>
              <Check className="h-4 w-4 text-green-600" />
            </Button>
          )}
          <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-destructive" title="Excluir" onClick={() => confirm({ title: "Excluir esta cobrança?", description: "Esta ação não pode ser desfeita.", onConfirm: () => remove.mutate(c.id) })}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </div>
    );
  };

  return (
    <AppShell
      icon={Receipt}
      eyebrow="Financeiro"
      title="Cobranças"
      subtitle="Acompanhe o que você tem a receber e a pagar, com vencimentos e status."
      banner={<SubscriptionBanner />}
    >
            <div className="stagger grid gap-4 sm:grid-cols-2">
              <StatCard label="A receber (em aberto)" value={brl(totals.receivable_open)} icon={ArrowDownLeft} tone="success" hint="alguém te deve" />
              <StatCard label="A pagar (em aberto)" value={brl(totals.payable_open)} icon={ArrowUpRight} tone="destructive" hint="você deve" />
            </div>

            <Tabs value={tab} onValueChange={(v) => setTab(v as ChargeDirection)}>
              <TabsList>
                <TabsTrigger value="receivable">A receber</TabsTrigger>
                <TabsTrigger value="payable">A pagar</TabsTrigger>
              </TabsList>

              <Card className="mt-4">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">
                    {tab === "receivable" ? "Nova cobrança (alguém te deve)" : "Nova conta (você deve)"}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <form
                    className="grid gap-3 md:grid-cols-[1fr_auto_auto_auto]"
                    onSubmit={(e) => { e.preventDefault(); if (name.trim() && valorValido) create.mutate(); }}
                  >
                    <Input placeholder={tab === "receivable" ? "Quem te deve?" : "Para quem você deve?"}
                      value={name} onChange={(e) => setName(e.target.value)} />
                    <MoneyInput placeholder="Valor" value={amount} onChange={setAmount} className="md:w-32" />
                    <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="md:w-44" />
                    <Button type="submit" disabled={!name.trim() || !valorValido || create.isPending}>
                      {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="mr-2 h-4 w-4" />Adicionar</>}
                    </Button>
                  </form>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Com vencimento, o bot te lembra no WhatsApp 3 dias antes e no dia.
                  </p>
                </CardContent>
              </Card>

              {(["receivable", "payable"] as const).map((dir) => (
                <TabsContent key={dir} value={dir} className="mt-4 space-y-2">
                  {isLoading ? (
                    <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[4.25rem] rounded-xl" />)}</div>
                  ) : isError ? (
                    <EmptyState icon={AlertTriangle} title="Não consegui carregar" description="Houve um erro ao buscar suas cobranças."
                      action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
                  ) : lista(dir).length === 0 ? (
                    <EmptyState
                      icon={Receipt}
                      title={dir === "receivable" ? "Ninguém está te devendo" : "Nenhuma conta a pagar"}
                      description={dir === "receivable" ? "Registre acima quem te deve para acompanhar aqui." : "Registre acima suas contas para não esquecer nenhum vencimento."}
                    />
                  ) : (
                    <div className="stagger space-y-2">{lista(dir).map(linha)}</div>
                  )}
                </TabsContent>
              ))}
            </Tabs>
      {dialog}
    </AppShell>
  );
};

export default Charges;
