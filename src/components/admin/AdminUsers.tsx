import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { api, type AdminUser, type CreateUserInput } from "@/lib/api";
import { formatCpf } from "@/lib/cpf";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Search, FileDown, Users, Cake, UserPlus, KeyRound, Pencil, Trash2, Eye, EyeOff } from "lucide-react";
import { PhoneField } from "@/components/PhoneField";
import { isValidPhoneNumber } from "react-phone-number-input";
import { AdminUserDetail } from "@/components/admin/AdminUserDetail";

const STATUS_FILTERS = [
  { value: "all", label: "Todos" },
  { value: "active", label: "Ativos" },
  { value: "trial", label: "Não pago" },
  { value: "past_due", label: "Pagamento pendente" },
  { value: "inactive", label: "Inativos" },
];

const STATUS_META: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  active: { label: "Ativo", variant: "default" },
  trial: { label: "Não pago", variant: "secondary" },
  past_due: { label: "Pagamento pendente", variant: "destructive" },
  inactive: { label: "Inativo", variant: "outline" },
};

const MONTHS = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function plural(n: number, s: string): string {
  return `${n} ${s}${n === 1 ? "" : "s"}`;
}

// Célula de vigência: mostra até quando vale e a contagem regressiva (com aviso
// para vencimento próximo e para a carência de exclusão dos dados).
function Vigencia({ u }: { u: AdminUser }) {
  if (u.subscription_status === "active" && u.next_billing_date) {
    const d = u.days_to_expiry;
    const hint = d == null ? "" : d < 0 ? "vencido" : d === 0 ? "vence hoje" : `vence em ${plural(d, "dia")}`;
    const warn = d != null && d <= 5;
    return (
      <div className="leading-tight">
        <div className="tabular-nums">{fmtDate(u.next_billing_date)}</div>
        <div className={`text-xs ${warn ? "font-medium text-amber-600 dark:text-amber-500" : "text-muted-foreground"}`}>{hint}</div>
      </div>
    );
  }
  if (u.subscription_status === "past_due" && u.next_billing_date) {
    const g = u.days_to_deletion;
    const gh = g == null ? "" : g < 0 ? "dados apagados" : g === 0 ? "apaga hoje" : `apaga em ${plural(g, "dia")}`;
    return (
      <div className="leading-tight">
        <div className="tabular-nums">venceu {fmtDate(u.next_billing_date)}</div>
        <div className="text-xs font-medium text-destructive">{gh}</div>
      </div>
    );
  }
  return <span className="text-muted-foreground">—</span>;
}

const EMPTY_FORM: CreateUserInput = {
  email: "", password: "", full_name: "", phone_number: "", cpf: "", birth_date: "",
  plan: "trial", plan_days: 30,
};

export function AdminUsers() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [status, setStatus] = useState("all");
  const [term, setTerm] = useState("");
  const [debounced, setDebounced] = useState("");
  const [month, setMonth] = useState(() => String(new Date().getMonth() + 1));
  const [generating, setGenerating] = useState(false);
  const [limit, setLimit] = useState(50);
  const [detailId, setDetailId] = useState<string | null>(null);

  // Diálogos
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState<CreateUserInput>(EMPTY_FORM);
  const [pwUser, setPwUser] = useState<AdminUser | null>(null);
  const [newPw, setNewPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [editUser, setEditUser] = useState<AdminUser | null>(null);
  const [editForm, setEditForm] = useState<Record<string, string>>({});
  const [delUser, setDelUser] = useState<AdminUser | null>(null);

  // Debounce da busca para não bater na API a cada tecla.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(term.trim()), 350);
    return () => clearTimeout(t);
  }, [term]);

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["admin-users", status, debounced, limit],
    queryFn: () => api.adminUsers({ status, q: debounced, limit }),
  });
  const users = data?.users ?? [];
  const total = data?.total ?? 0;

  // Volta para a primeira página ao mudar busca/filtro.
  useEffect(() => { setLimit(50); }, [status, debounced]);

  const createMut = useMutation({
    mutationFn: () => api.adminCreateUser({
      ...form,
      email: form.email.trim(),
      full_name: form.full_name.trim(),
      phone_number: form.phone_number?.trim() || undefined,
      cpf: form.cpf?.trim() || undefined,
      birth_date: form.birth_date?.trim() || undefined,
      plan_days: Number(form.plan_days) || 30,
    }),
    onSuccess: () => {
      toast({ title: "Usuário cadastrado", description: `${form.full_name} foi criado com sucesso.` });
      setCreateOpen(false);
      setForm(EMPTY_FORM);
      qc.invalidateQueries({ queryKey: ["admin-users"] });
    },
    onError: (e) => toast({ variant: "destructive", title: "Não foi possível cadastrar", description: e instanceof Error ? e.message : "Erro" }),
  });

  const pwMut = useMutation({
    mutationFn: () => api.adminResetPassword(pwUser!.id, newPw),
    onSuccess: () => {
      toast({ title: "Senha alterada", description: `Nova senha definida para ${pwUser?.full_name || pwUser?.email}.` });
      setPwUser(null);
      setNewPw("");
    },
    onError: (e) => toast({ variant: "destructive", title: "Não foi possível trocar a senha", description: e instanceof Error ? e.message : "Erro" }),
  });

  const editMut = useMutation({
    mutationFn: () => api.adminUpdateUser(editUser!.id, {
      full_name: editForm.full_name?.trim() || undefined,
      phone_number: editForm.phone_number?.trim() || null,
      cpf: editForm.cpf?.trim() || null,
      birth_date: editForm.birth_date || null,
      subscription_status: editForm.subscription_status,
      next_billing_date: editForm.next_billing_date || null,
    }),
    onSuccess: () => {
      toast({ title: "Usuário atualizado" });
      setEditUser(null);
      qc.invalidateQueries({ queryKey: ["admin-users"] });
    },
    onError: (e) => toast({ variant: "destructive", title: "Não foi possível salvar", description: e instanceof Error ? e.message : "Erro" }),
  });

  const delMut = useMutation({
    mutationFn: () => api.adminDeleteUser(delUser!.id),
    onSuccess: () => {
      toast({ title: "Usuário excluído", description: `${delUser?.full_name || delUser?.email} foi removido.` });
      setDelUser(null);
      qc.invalidateQueries({ queryKey: ["admin-users"] });
    },
    onError: (e) => toast({ variant: "destructive", title: "Não foi possível excluir", description: e instanceof Error ? e.message : "Erro" }),
  });

  const openEdit = (u: AdminUser) => {
    setEditForm({
      full_name: u.full_name ?? "",
      phone_number: u.phone_number ?? "",
      cpf: u.cpf ?? "",
      birth_date: u.birth_date ?? "",
      subscription_status: u.subscription_status,
      next_billing_date: u.next_billing_date ?? "",
    });
    setEditUser(u);
  };
  const setE = (patch: Record<string, string>) => setEditForm((f) => ({ ...f, ...patch }));

  const gerarPdf = async () => {
    setGenerating(true);
    try {
      const m = Number(month);
      const { birthdays } = await api.adminBirthdays(m);
      const doc = new jsPDF();
      doc.setFontSize(16);
      doc.text("CSA-Infra+ Money", 14, 18);
      doc.setFontSize(12);
      doc.setTextColor(90);
      doc.text(`Aniversariantes de ${MONTHS[m - 1]}`, 14, 26);
      doc.text(`${birthdays.length} pessoa(s) · gerado em ${new Date().toLocaleDateString("pt-BR")}`, 14, 32);

      autoTable(doc, {
        startY: 38,
        head: [["Dia", "Nome", "WhatsApp", "E-mail", "Plano"]],
        body: birthdays.map((b) => [
          String(b.day).padStart(2, "0"),
          b.full_name || "—",
          b.phone_number || "—",
          b.email,
          STATUS_META[b.subscription_status]?.label ?? b.subscription_status,
        ]),
        styles: { fontSize: 9, cellPadding: 3 },
        headStyles: { fillColor: [79, 174, 58] }, // verde folha da marca
        alternateRowStyles: { fillColor: [245, 248, 242] },
      });

      if (birthdays.length === 0) {
        doc.text("Nenhum aniversariante neste mês.", 14, 46);
      }
      doc.save(`aniversariantes-${MONTHS[m - 1].toLowerCase()}.pdf`);
    } finally {
      setGenerating(false);
    }
  };

  const setF = (patch: Partial<CreateUserInput>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <div className="space-y-4">
      {/* Relatório de aniversariantes */}
      <Card className="border-primary/20 bg-gradient-to-br from-primary/5 to-transparent">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Cake className="h-4 w-4 text-primary" />
            Relatório de aniversariantes
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger className="sm:w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              {MONTHS.map((m, i) => (
                <SelectItem key={m} value={String(i + 1)}>{m}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button onClick={gerarPdf} disabled={generating} className="sm:w-auto">
            <FileDown className="mr-2 h-4 w-4" />
            {generating ? "Gerando..." : "Emitir PDF"}
          </Button>
          <p className="text-xs text-muted-foreground sm:ml-2">
            Lista com dia, nome, WhatsApp e plano de cada aniversariante do mês.
          </p>
        </CardContent>
      </Card>

      {/* Usuários */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center justify-between gap-3 text-base">
            <span className="flex items-center gap-2">
              <Users className="h-4 w-4 text-primary" />
              Usuários {!isLoading && <span className="text-sm font-normal text-muted-foreground">({total})</span>}
            </span>
            <Button size="sm" onClick={() => { setForm(EMPTY_FORM); setCreateOpen(true); }}>
              <UserPlus className="mr-2 h-4 w-4" />
              Novo usuário
            </Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Busca única + filtro por status */}
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={term}
                onChange={(e) => setTerm(e.target.value)}
                placeholder="Buscar por nome, CPF, e-mail ou WhatsApp…"
                className="pl-9"
              />
            </div>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="lg:w-56">
                <SelectValue placeholder="Filtrar por status" />
              </SelectTrigger>
              <SelectContent>
                {STATUS_FILTERS.map((f) => (
                  <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Tabela */}
          {isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-11 w-full" />)}
            </div>
          ) : users.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              Nenhum usuário encontrado com esses filtros.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Nome</TableHead>
                    <TableHead>CPF</TableHead>
                    <TableHead>E-mail</TableHead>
                    <TableHead>WhatsApp</TableHead>
                    <TableHead>Plano</TableHead>
                    <TableHead>Vigência</TableHead>
                    <TableHead className="text-right">Ações</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className={isFetching ? "opacity-60" : ""}>
                  {users.map((u: AdminUser) => {
                    const meta = STATUS_META[u.subscription_status] ?? { label: u.subscription_status, variant: "outline" as const };
                    return (
                      <TableRow key={u.id}>
                        <TableCell className="font-medium">{u.full_name || "—"}</TableCell>
                        <TableCell className="tabular-nums">{u.cpf ? formatCpf(u.cpf) : "—"}</TableCell>
                        <TableCell className="text-muted-foreground">{u.email}</TableCell>
                        <TableCell className="tabular-nums">{u.phone_number || "—"}</TableCell>
                        <TableCell><Badge variant={meta.variant}>{meta.label}</Badge></TableCell>
                        <TableCell><Vigencia u={u} /></TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-1">
                            <Button variant="ghost" size="sm" onClick={() => setDetailId(u.id)}>
                              <Eye className="mr-1 h-3.5 w-3.5" />
                              Ver
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => openEdit(u)}>
                              <Pencil className="mr-1 h-3.5 w-3.5" />
                              Editar
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => { setPwUser(u); setNewPw(""); }}>
                              <KeyRound className="mr-1 h-3.5 w-3.5" />
                              Senha
                            </Button>
                            <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => setDelUser(u)}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          {!isLoading && users.length > 0 && (
            <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
              <span>Exibindo {users.length} de {total}</span>
              {users.length < total && (
                <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + 50)} disabled={isFetching}>
                  {isFetching ? "Carregando..." : "Carregar mais"}
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Diálogo: cadastro manual */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Cadastrar usuário</DialogTitle>
            <DialogDescription>
              CPF, WhatsApp e nascimento são opcionais. Você pode já liberar o plano ativo.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => { e.preventDefault(); createMut.mutate(); }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="cu-name">Nome completo *</Label>
              <Input id="cu-name" value={form.full_name} onChange={(e) => setF({ full_name: e.target.value })} required />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="cu-email">E-mail *</Label>
                <Input id="cu-email" type="email" value={form.email} onChange={(e) => setF({ email: e.target.value })} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cu-pw">Senha * (mín. 8)</Label>
                <div className="relative">
                  <Input id="cu-pw" type={showPw ? "text" : "password"} className="pr-9" value={form.password} onChange={(e) => setF({ password: e.target.value })} minLength={8} required />
                  <button type="button" onClick={() => setShowPw((v) => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" aria-label={showPw ? "Ocultar senha" : "Mostrar senha"} tabIndex={-1}>
                    {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="cu-phone">WhatsApp</Label>
                <PhoneField id="cu-phone" value={form.phone_number} onChange={(v) => setF({ phone_number: v ?? "" })} invalid={!!form.phone_number && !isValidPhoneNumber(form.phone_number)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cu-cpf">CPF</Label>
                <Input id="cu-cpf" value={form.cpf} onChange={(e) => setF({ cpf: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="cu-birth">Nascimento</Label>
                <Input id="cu-birth" type="date" value={form.birth_date} onChange={(e) => setF({ birth_date: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Plano</Label>
                <Select value={form.plan} onValueChange={(v) => setF({ plan: v as "trial" | "active" })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="trial">Trial</SelectItem>
                    <SelectItem value="active">Ativo (pago)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {form.plan === "active" && (
                <div className="space-y-1.5">
                  <Label htmlFor="cu-days">Vigência (dias)</Label>
                  <Input id="cu-days" type="number" min={1} value={form.plan_days} onChange={(e) => setF({ plan_days: Number(e.target.value) })} />
                </div>
              )}
            </div>
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>Cancelar</Button>
              <Button type="submit" disabled={createMut.isPending || (!!form.phone_number && !isValidPhoneNumber(form.phone_number))}>
                {createMut.isPending ? "Cadastrando..." : "Cadastrar"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Diálogo: trocar senha */}
      <Dialog open={!!pwUser} onOpenChange={(o) => { if (!o) setPwUser(null); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Trocar senha</DialogTitle>
            <DialogDescription>
              Defina uma nova senha para {pwUser?.full_name || pwUser?.email}.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(e) => { e.preventDefault(); pwMut.mutate(); }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="rp-pw">Nova senha (mín. 8)</Label>
              <div className="relative">
                <Input id="rp-pw" type={showNewPw ? "text" : "password"} className="pr-9" value={newPw} onChange={(e) => setNewPw(e.target.value)} minLength={8} required autoFocus />
                <button type="button" onClick={() => setShowNewPw((v) => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" aria-label={showNewPw ? "Ocultar senha" : "Mostrar senha"} tabIndex={-1}>
                  {showNewPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPwUser(null)}>Cancelar</Button>
              <Button type="submit" disabled={pwMut.isPending || newPw.length < 8}>
                {pwMut.isPending ? "Salvando..." : "Salvar senha"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Diálogo: editar usuário */}
      <Dialog open={!!editUser} onOpenChange={(o) => { if (!o) setEditUser(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Editar usuário</DialogTitle>
            <DialogDescription>{editUser?.email}</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); editMut.mutate(); }}>
            <div className="space-y-1.5">
              <Label htmlFor="eu-name">Nome completo</Label>
              <Input id="eu-name" value={editForm.full_name ?? ""} onChange={(e) => setE({ full_name: e.target.value })} />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="eu-phone">WhatsApp</Label>
                <PhoneField id="eu-phone" value={editForm.phone_number ?? ""} onChange={(v) => setE({ phone_number: v ?? "" })} invalid={!!editForm.phone_number && !isValidPhoneNumber(editForm.phone_number)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="eu-cpf">CPF</Label>
                <Input id="eu-cpf" value={editForm.cpf ?? ""} onChange={(e) => setE({ cpf: e.target.value })} />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="eu-birth">Nascimento</Label>
                <Input id="eu-birth" type="date" value={editForm.birth_date ?? ""} onChange={(e) => setE({ birth_date: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label>Status do plano</Label>
                <Select value={editForm.subscription_status} onValueChange={(v) => setE({ subscription_status: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="trial">Trial</SelectItem>
                    <SelectItem value="active">Ativo</SelectItem>
                    <SelectItem value="past_due">Pagamento pendente</SelectItem>
                    <SelectItem value="inactive">Inativo</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="eu-venc">Vigência até</Label>
                <Input id="eu-venc" type="date" value={editForm.next_billing_date ?? ""} onChange={(e) => setE({ next_billing_date: e.target.value })} />
              </div>
            </div>
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setEditUser(null)}>Cancelar</Button>
              <Button type="submit" disabled={editMut.isPending || (!!editForm.phone_number && !isValidPhoneNumber(editForm.phone_number))}>{editMut.isPending ? "Salvando..." : "Salvar"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Diálogo: excluir usuário */}
      <Dialog open={!!delUser} onOpenChange={(o) => { if (!o) setDelUser(null); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Excluir usuário</DialogTitle>
            <DialogDescription>
              Remove permanentemente <strong>{delUser?.full_name || delUser?.email}</strong> e todos os dados dele. Não dá pra desfazer.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDelUser(null)}>Cancelar</Button>
            <Button variant="destructive" disabled={delMut.isPending} onClick={() => delMut.mutate()}>
              {delMut.isPending ? "Excluindo..." : "Excluir definitivamente"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Raio-x do usuário (detalhe + ações manuais + export) */}
      <AdminUserDetail userId={detailId} onClose={() => setDetailId(null)} />
    </div>
  );
}
