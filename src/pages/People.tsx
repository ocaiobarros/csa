// Pessoas / Contatos (paridade MF-005). Cadastro com papéis, PF/PJ, documento; contagem
// de cobranças vinculadas. CRUD real ligado a /api/people.
import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { useConfirm } from "@/hooks/useConfirm";
import { SubscriptionBanner } from "@/components/dashboard/SubscriptionBanner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { api, type Person, type PersonRole } from "@/lib/api";
import { Users, Plus, Trash2, Loader2, Search, Building2, User as UserIcon, Receipt } from "lucide-react";

const ROLE_LABEL: Record<PersonRole, string> = { payer: "Paga", payee: "Recebe", both: "Ambos", contact: "Contato" };
const ROLES: PersonRole[] = ["both", "payer", "payee", "contact"];

const People = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [role, setRole] = useState<PersonRole>("both");
  const [isCompany, setIsCompany] = useState(false);
  const [doc, setDoc] = useState("");
  const [phone, setPhone] = useState("");
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => { const t = setTimeout(() => setDebounced(search), 300); return () => clearTimeout(t); }, [search]);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["people", debounced], queryFn: () => api.listPeople(debounced || undefined),
    placeholderData: keepPreviousData, enabled: !!user,
  });
  const invalidate = () => void qc.invalidateQueries({ queryKey: ["people"] });
  const fail = (e: unknown) => toast({ variant: "destructive", title: "Deu ruim", description: e instanceof Error ? e.message : "Tente de novo." });

  const create = useMutation({
    mutationFn: () => api.createPerson({ name: name.trim(), role, is_company: isCompany, document: doc.trim() || undefined, phone: phone.trim() || undefined }),
    onSuccess: () => { setName(""); setDoc(""); setPhone(""); invalidate(); toast({ title: "Contato adicionado" }); },
    onError: fail,
  });
  const remove = useMutation({ mutationFn: (id: string) => api.deletePerson(id), onSuccess: () => { invalidate(); toast({ title: "Contato removido", description: "As cobranças vinculadas foram preservadas." }); }, onError: fail });
  const { confirm, dialog } = useConfirm();

  if (!user) return <Navigate to="/login" replace />;
  const people = data?.people ?? [];

  return (
    <AppShell icon={Users} eyebrow="Sistema" title="Pessoas"
      subtitle="Seus contatos financeiros — quem te paga, quem você paga — para vincular a cobranças."
      banner={<SubscriptionBanner />}>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Novo contato</CardTitle></CardHeader>
        <CardContent>
          <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_auto_auto_auto_auto]"
            onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
            <Input placeholder="Nome completo" value={name} onChange={(e) => setName(e.target.value)} />
            <Select value={role} onValueChange={(v) => setRole(v as PersonRole)}>
              <SelectTrigger className="lg:w-36"><SelectValue /></SelectTrigger>
              <SelectContent>{ROLES.map((r) => <SelectItem key={r} value={r}>{ROLE_LABEL[r]}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={isCompany ? "pj" : "pf"} onValueChange={(v) => setIsCompany(v === "pj")}>
              <SelectTrigger className="lg:w-28"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="pf">Pessoa</SelectItem><SelectItem value="pj">Empresa</SelectItem></SelectContent>
            </Select>
            <Input placeholder="CPF/CNPJ (opcional)" value={doc} onChange={(e) => setDoc(e.target.value)} className="lg:w-44" />
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="mr-1.5 h-4 w-4" />Adicionar</>}
            </Button>
          </form>
        </CardContent>
      </Card>

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar contato…" className="h-9 pl-9" />
      </div>

      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[4.25rem] rounded-xl" />)}</div>
      ) : isError ? (
        <EmptyState icon={Users} title="Não consegui carregar" description="Houve um erro ao buscar seus contatos."
          action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
      ) : people.length === 0 ? (
        <EmptyState icon={Users} title={debounced ? "Nenhum contato encontrado" : "Nenhum contato ainda"}
          description={debounced ? "Ajuste a busca." : "Cadastre quem te paga ou quem você paga para vincular às cobranças."} />
      ) : (
        <div className="stagger space-y-2">{people.map((p) => <Row key={p.id} p={p} onRemove={() => confirm({ title: "Excluir este contato?", description: "As cobranças vinculadas são preservadas.", onConfirm: () => remove.mutate(p.id) })} />)}</div>
      )}
      {dialog}
    </AppShell>
  );
};

function Row({ p, onRemove }: { p: Person; onRemove: () => void }) {
  const Icon = p.is_company ? Building2 : UserIcon;
  return (
    <div className="surface surface-hover flex items-center justify-between gap-3 p-3">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Icon className="h-4 w-4" /></span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="truncate font-medium text-foreground">{p.name}</p>
            <Badge variant="outline" className="h-4 px-1.5 text-[10px]">{ROLE_LABEL[p.role]}</Badge>
            {p.is_company && <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">Empresa</Badge>}
          </div>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {p.document && <span className="tabular-nums">{p.document}</span>}
            {p.phone && <span>· {p.phone}</span>}
            {!!p.charges_count && p.charges_count > 0 && <span className="inline-flex items-center gap-1"><Receipt className="h-3 w-3" />{p.charges_count} cobrança(s)</span>}
          </p>
        </div>
      </div>
      <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-destructive" title="Remover" onClick={onRemove}>
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
}

export default People;
