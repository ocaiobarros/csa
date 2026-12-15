// Contas Manuais (paridade MF-007) — alternativa ao Open Finance. Cadastro de contas
// próprias, saldo por conta + consolidado, transferência entre contas (não contamina
// consumo/receita), arquivamento seguro. CRUD real ligado a /api/accounts.
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { SubscriptionBanner } from "@/components/dashboard/SubscriptionBanner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { ShareDialog } from "@/components/shared/ShareDialog";
import { api, type Account, type AccountType } from "@/lib/api";
import { Wallet, Plus, Archive, Loader2, Landmark, Banknote, PiggyBank, ArrowLeftRight, Share2, Users, Eye } from "lucide-react";
import type { LucideIcon } from "lucide-react";

const TYPE_LABEL: Record<AccountType, string> = { checking: "Conta corrente", savings: "Poupança", wallet: "Carteira digital", cash: "Dinheiro", other: "Outra" };
const TYPE_ICON: Record<AccountType, LucideIcon> = { checking: Landmark, savings: PiggyBank, wallet: Wallet, cash: Banknote, other: Wallet };
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const Accounts = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [inst, setInst] = useState("");
  const [type, setType] = useState<AccountType>("checking");
  const [opening, setOpening] = useState<number | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [sharing, setSharing] = useState<Account | null>(null);

  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ["accounts"], queryFn: () => api.listAccounts(), enabled: !!user });
  const invalidate = () => { void qc.invalidateQueries({ queryKey: ["accounts"] }); void qc.invalidateQueries({ queryKey: ["dashboard"] }); void qc.invalidateQueries({ queryKey: ["transactions"] }); };
  const fail = (e: unknown) => toast({ variant: "destructive", title: "Deu ruim", description: e instanceof Error ? e.message : "Tente de novo." });

  const create = useMutation({
    mutationFn: () => api.createAccount({ name: name.trim(), institution: inst.trim() || undefined, type, opening_balance: opening ?? 0 }),
    onSuccess: () => { setName(""); setInst(""); setOpening(null); invalidate(); toast({ title: "Conta criada" }); },
    onError: fail,
  });
  const archive = useMutation({
    mutationFn: (id: string) => api.archiveAccount(id),
    onSuccess: (r) => { invalidate(); toast({ title: "Conta arquivada", description: `${r.linked_transactions} lançamento(s) preservado(s).` }); },
    onError: fail,
  });

  if (!user) return <Navigate to="/login" replace />;
  const accounts = data?.accounts ?? [];

  return (
    <AppShell icon={Wallet} eyebrow="Financeiro" title="Contas"
      subtitle="Suas contas próprias — saldo por conta e consolidado. Sem conectar banco."
      banner={<SubscriptionBanner />}
      actions={accounts.length >= 2 ? <Button variant="outline" size="sm" onClick={() => setTransferOpen(true)}><ArrowLeftRight className="mr-1.5 h-4 w-4" />Transferir</Button> : undefined}>

      {/* Consolidado */}
      {!isLoading && !isError && accounts.length > 0 && (
        <div className="surface p-5">
          <p className="text-sm font-medium text-muted-foreground">Saldo consolidado</p>
          <p className="mt-1 font-display text-3xl font-bold tabular-nums text-foreground">{brl(data!.consolidated)}</p>
          <p className="mt-1 text-xs text-muted-foreground">Soma do saldo de todas as contas ativas.</p>
        </div>
      )}

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Nova conta</CardTitle></CardHeader>
        <CardContent>
          <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto_auto_auto]"
            onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
            <Input placeholder="Nome (ex.: Nubank)" value={name} onChange={(e) => setName(e.target.value)} />
            <Input placeholder="Banco/instituição (opcional)" value={inst} onChange={(e) => setInst(e.target.value)} />
            <Select value={type} onValueChange={(v) => setType(v as AccountType)}>
              <SelectTrigger className="lg:w-44"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(TYPE_LABEL) as AccountType[]).map((t) => <SelectItem key={t} value={t}>{TYPE_LABEL[t]}</SelectItem>)}</SelectContent>
            </Select>
            <MoneyInput placeholder="Saldo inicial" value={opening} onChange={setOpening} className="lg:w-36" />
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="mr-1.5 h-4 w-4" />Criar</>}
            </Button>
          </form>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
      ) : isError ? (
        <EmptyState icon={Wallet} title="Não consegui carregar" description="Houve um erro ao buscar suas contas."
          action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
      ) : accounts.length === 0 ? (
        <EmptyState icon={Wallet} title="Nenhuma conta ainda"
          description="Cadastre suas contas (banco, carteira, dinheiro) para acompanhar o saldo de cada uma." />
      ) : (
        <div className="stagger grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {accounts.map((a) => <AccountCard key={a.id} a={a} onArchive={() => archive.mutate(a.id)} onShare={() => setSharing(a)} />)}
        </div>
      )}

      <TransferDialog open={transferOpen} onClose={() => setTransferOpen(false)} accounts={accounts} onDone={invalidate} onError={fail} />
      {sharing && <ShareDialog resourceType="account" resourceId={sharing.id} resourceLabel={sharing.name} open onClose={() => setSharing(null)} />}
    </AppShell>
  );
};

function AccountCard({ a, onArchive, onShare }: { a: Account; onArchive: () => void; onShare: () => void }) {
  const Icon = TYPE_ICON[a.type];
  const shared = a.is_owner === false;
  return (
    <div className="surface surface-hover relative overflow-hidden p-4">
      <span className="absolute inset-x-0 top-0 h-1" style={{ backgroundColor: a.color }} />
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: `${a.color}1f`, color: a.color }}><Icon className="h-4 w-4" /></span>
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{a.name}</p>
            <p className="truncate text-xs text-muted-foreground">{a.institution || TYPE_LABEL[a.type]}</p>
          </div>
        </div>
        {!shared && (
          <div className="flex shrink-0 items-center gap-0.5">
            <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-primary" title="Compartilhar" aria-label="Compartilhar conta" onClick={onShare}><Share2 className="h-3.5 w-3.5" /></Button>
            <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive" title="Arquivar" onClick={onArchive}><Archive className="h-3.5 w-3.5" /></Button>
          </div>
        )}
      </div>
      <p className="mt-3 font-display text-xl font-bold tabular-nums text-foreground">{brl(Number(a.balance ?? 0))}</p>
      {shared ? (
        <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
          {a.role === "editor" ? <Users className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
          {a.role === "editor" ? "Editor" : "Leitura"} · {a.owner_name || "compartilhada"}
        </span>
      ) : !!a.tx_count && a.tx_count > 0 ? (
        <Badge variant="outline" className="mt-1 h-4 px-1.5 text-[10px] tabular-nums">{a.tx_count} lançamento(s)</Badge>
      ) : null}
    </div>
  );
}

function TransferDialog({ open, onClose, accounts, onDone, onError }: {
  open: boolean; onClose: () => void; accounts: Account[]; onDone: () => void; onError: (e: unknown) => void;
}) {
  const { toast } = useToast();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState<number | null>(null);
  const transfer = useMutation({
    mutationFn: () => api.transferBetweenAccounts({ from_account_id: from, to_account_id: to, amount: amount ?? 0 }),
    onSuccess: () => { onDone(); onClose(); setFrom(""); setTo(""); setAmount(null); toast({ title: "Transferência feita" }); },
    onError,
  });
  const valid = from && to && from !== to && (amount ?? 0) > 0;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Transferir entre contas</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <Select value={from} onValueChange={setFrom}>
            <SelectTrigger><SelectValue placeholder="De qual conta?" /></SelectTrigger>
            <SelectContent>{accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
          </Select>
          <Select value={to} onValueChange={setTo}>
            <SelectTrigger><SelectValue placeholder="Para qual conta?" /></SelectTrigger>
            <SelectContent>{accounts.filter((a) => a.id !== from).map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}</SelectContent>
          </Select>
          <MoneyInput placeholder="Valor" value={amount} onChange={setAmount} />
          <p className="text-xs text-muted-foreground">Transferências não contam como gasto nem receita — só movem saldo entre suas contas.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancelar</Button>
          <Button disabled={!valid || transfer.isPending} onClick={() => transfer.mutate()}>
            {transfer.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Transferir"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default Accounts;
