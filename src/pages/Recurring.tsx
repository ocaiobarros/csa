// Recorrências (contas fixas) — gera lançamentos automaticamente todo mês. Fatia de
// paridade com o concorrente. CRUD real ligado a /api/recurring.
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
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { api, type Recurring as Rec } from "@/lib/api";
import { Repeat, Plus, Trash2, Loader2, ArrowUpRight, ArrowDownLeft, CalendarClock } from "lucide-react";

const CATS = ["Alimentação", "Transporte", "Moradia", "Saúde", "Educação", "Lazer", "Compras", "Assinaturas", "Pet", "Beleza", "Contas", "Salário", "Investimentos", "Outros"];
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const fmtNext = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });

const Recurring = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [type, setType] = useState<"income" | "expense">("expense");
  const [amount, setAmount] = useState<number | null>(null);
  const [desc, setDesc] = useState("");
  const [cat, setCat] = useState("Contas");
  const [day, setDay] = useState("10");

  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ["recurring"], queryFn: () => api.listRecurring(), enabled: !!user });
  const invalidate = () => void qc.invalidateQueries({ queryKey: ["recurring"] });
  const fail = (e: unknown) => toast({ variant: "destructive", title: "Deu ruim", description: e instanceof Error ? e.message : "Tente de novo." });

  const create = useMutation({
    mutationFn: () => api.createRecurring({ type, amount: amount ?? 0, category: cat, description: desc.trim() || undefined, day_of_month: Number(day) }),
    onSuccess: () => { setAmount(null); setDesc(""); invalidate(); toast({ title: "Recorrência criada", description: `Todo dia ${day} eu lanço isso automaticamente.` }); },
    onError: fail,
  });
  const toggle = useMutation({ mutationFn: ({ id, active }: { id: string; active: boolean }) => api.updateRecurring(id, { active }), onSuccess: invalidate, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteRecurring(id), onSuccess: () => { invalidate(); toast({ title: "Recorrência removida" }); }, onError: fail });
  const { confirm, dialog } = useConfirm();

  if (!user) return <Navigate to="/login" replace />;

  const recs = data?.recurring ?? [];
  const dayN = Number(day);
  const valido = (amount ?? 0) > 0 && dayN >= 1 && dayN <= 31;

  return (
    <AppShell icon={Repeat} eyebrow="Financeiro" title="Recorrências"
      subtitle="Contas fixas que se repetem todo mês — o CSA-Infra+ lança sozinho no dia certo."
      banner={<SubscriptionBanner />}>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Nova conta fixa</CardTitle></CardHeader>
        <CardContent>
          <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[auto_1fr_auto_auto_auto]"
            onSubmit={(e) => { e.preventDefault(); if (valido) create.mutate(); }}>
            <Select value={type} onValueChange={(v) => setType(v as "income" | "expense")}>
              <SelectTrigger className="lg:w-32"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="expense">Despesa</SelectItem>
                <SelectItem value="income">Receita</SelectItem>
              </SelectContent>
            </Select>
            <Input placeholder="Descrição (ex.: Netflix, aluguel)" value={desc} onChange={(e) => setDesc(e.target.value)} />
            <MoneyInput placeholder="Valor" value={amount} onChange={setAmount} className="lg:w-32" />
            <Select value={cat} onValueChange={setCat}>
              <SelectTrigger className="lg:w-40"><SelectValue placeholder="Categoria" /></SelectTrigger>
              <SelectContent>{CATS.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
            </Select>
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">dia</span>
              <Input inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value.replace(/\D/g, "").slice(0, 2))} className="w-16" />
              <Button type="submit" disabled={!valido || create.isPending}>
                {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="mr-1.5 h-4 w-4" />Criar</>}
              </Button>
            </div>
          </form>
          <p className="mt-2 text-xs text-muted-foreground">Todo mês, no dia escolhido, o lançamento entra automaticamente — sem você precisar digitar.</p>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[4.25rem] rounded-xl" />)}</div>
      ) : isError ? (
        <EmptyState icon={Repeat} title="Não consegui carregar" description="Houve um erro ao buscar suas recorrências."
          action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
      ) : recs.length === 0 ? (
        <EmptyState icon={CalendarClock} title="Nenhuma conta fixa ainda"
          description="Cadastre aluguel, assinaturas, mensalidades — e deixe o CSA-Infra+ lançar sozinho todo mês." />
      ) : (
        <div className="stagger space-y-2">{recs.map((r) => <Row key={r.id} r={r} onToggle={(active) => toggle.mutate({ id: r.id, active })} onRemove={() => confirm({ title: "Excluir esta recorrência?", description: "Os lançamentos já gerados são mantidos.", onConfirm: () => remove.mutate(r.id) })} />)}</div>
      )}
      {dialog}
    </AppShell>
  );
};

function Row({ r, onToggle, onRemove }: { r: Rec; onToggle: (active: boolean) => void; onRemove: () => void }) {
  const income = r.type === "income";
  const tint = income ? "#16a34a" : "#dc2626";
  const Icon = income ? ArrowDownLeft : ArrowUpRight;
  return (
    <div className={`surface surface-hover flex items-center justify-between gap-3 p-3 ${!r.active ? "opacity-60" : ""}`}>
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: `${tint}1f`, color: tint }}>
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="truncate font-medium text-foreground">{r.description || r.category || "Recorrência"}</p>
            {r.category && <Badge variant="outline" className="h-4 px-1.5 text-[10px]">{r.category}</Badge>}
            {!r.active && <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">Pausada</Badge>}
          </div>
          <p className="text-xs text-muted-foreground">
            Todo dia {r.day_of_month} · próxima {fmtNext(r.next_run_at)}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className={`font-display font-bold tabular-nums ${income ? "text-success" : "text-destructive"}`}>{income ? "+" : "−"}{brl(Number(r.amount))}</span>
        <Switch checked={r.active} onCheckedChange={onToggle} aria-label={r.active ? "Pausar" : "Ativar"} />
        <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-destructive" title="Excluir" onClick={onRemove}>
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

export default Recurring;
