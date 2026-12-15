import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type AdminCoupon, type CouponFormInput, type CouponStatus, type AdminInfluencer } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Ticket, Plus, MoreHorizontal, Loader2, Search } from "lucide-react";
import { CouponDetail } from "./CouponDetail";

const STATUS_BADGE: Record<CouponStatus, { label: string; cls: string }> = {
  draft: { label: "Rascunho", cls: "bg-muted text-muted-foreground" },
  scheduled: { label: "Agendado", cls: "bg-blue-500/15 text-blue-600 dark:text-blue-400" },
  active: { label: "Ativo", cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" },
  paused: { label: "Pausado", cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  expired: { label: "Expirado", cls: "bg-muted text-muted-foreground" },
  revoked: { label: "Revogado", cls: "bg-destructive/15 text-destructive" },
  archived: { label: "Arquivado", cls: "bg-muted text-muted-foreground" },
};
export function StatusBadge({ status }: { status: CouponStatus }) {
  const s = STATUS_BADGE[status] ?? STATUS_BADGE.draft;
  return <Badge variant="outline" className={`border-0 ${s.cls}`}>{s.label}</Badge>;
}
const benefitLabel = (c: { benefit_amount: number; benefit_unit: string }) =>
  `${c.benefit_amount} ${c.benefit_unit === "month" ? (c.benefit_amount === 1 ? "mês" : "meses") : c.benefit_amount === 1 ? "dia" : "dias"} grátis`;

const EMPTY: CouponFormInput = { code: "", name: "", benefit_unit: "month", benefit_amount: 2, new_users_only: true, status: "active" };

export function AdminCoupons() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [statusF, setStatusF] = useState<string>("");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [form, setForm] = useState<{ open: boolean; editing?: AdminCoupon | null; data: CouponFormInput }>({ open: false, data: EMPTY });

  const { data, isLoading } = useQuery({
    queryKey: ["admin-coupons", q, statusF],
    queryFn: () => api.adminCoupons({ q: q || undefined, status: statusF || undefined, limit: 200 }),
  });
  const { data: infs } = useQuery({ queryKey: ["admin-influencers-lite"], queryFn: () => api.adminInfluencers() });
  const influencers: AdminInfluencer[] = infs?.influencers ?? [];

  const invalidate = () => { void qc.invalidateQueries({ queryKey: ["admin-coupons"] }); void qc.invalidateQueries({ queryKey: ["admin-marketing-overview"] }); };

  const save = useMutation({
    mutationFn: async (): Promise<unknown> => {
      const d = form.data;
      const body: CouponFormInput = { ...d, code: d.code.trim().toUpperCase(),
        usage_limit_total: d.usage_limit_total || null, influencer_id: d.influencer_id || null };
      if (form.editing) { const { code: _c, ...rest } = body; void _c; return api.adminUpdateCoupon(form.editing.id, rest); }
      return api.adminCreateCoupon(body);
    },
    onSuccess: () => { setForm({ open: false, data: EMPTY }); invalidate(); toast({ title: form.editing ? "Cupom atualizado" : "Cupom criado" }); },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Não salvou", description: e instanceof Error ? e.message : "Erro" }),
  });

  const action = useMutation({
    mutationFn: (v: { id: string; action: "pause" | "resume" | "revoke" | "archive"; reason?: string }) => api.adminCouponAction(v.id, v.action, v.reason),
    onSuccess: () => { invalidate(); toast({ title: "Feito" }); },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Falhou", description: e instanceof Error ? e.message : "Erro" }),
  });
  const duplicate = useMutation({
    mutationFn: (v: { id: string; code: string }) => api.adminDuplicateCoupon(v.id, v.code),
    onSuccess: () => { invalidate(); toast({ title: "Cupom duplicado (rascunho)" }); },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Não duplicou", description: e instanceof Error ? e.message : "Erro" }),
  });
  const del = useMutation({
    mutationFn: (id: string) => api.adminDeleteCoupon(id),
    onSuccess: (r) => { invalidate(); toast({ title: r.deleted ? "Cupom excluído" : "Cupom arquivado", description: r.archived ? "Possui histórico — arquivado para preservar auditoria." : undefined }); },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Não excluiu", description: e instanceof Error ? e.message : "Erro" }),
  });

  const openNew = () => setForm({ open: true, editing: null, data: EMPTY });
  const openEdit = (c: AdminCoupon) => setForm({ open: true, editing: c, data: {
    code: c.code, name: c.name ?? "", benefit_unit: c.benefit_unit, benefit_amount: c.benefit_amount,
    new_users_only: c.new_users_only, activation_starts_at: c.activation_starts_at, activation_ends_at: c.activation_ends_at,
    usage_limit_total: c.usage_limit_total, influencer_id: c.influencer_id, internal_notes: c.internal_notes ?? null,
    status: (["draft", "scheduled", "active", "paused"].includes(c.status) ? c.status : "active") as CouponFormInput["status"],
  } });

  if (detailId) return <CouponDetail id={detailId} onBack={() => setDetailId(null)} />;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><Ticket className="h-4 w-4 text-primary" /> Cupons</CardTitle>
        <Button size="sm" onClick={openNew}><Plus className="mr-1 h-4 w-4" /> Novo cupom</Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar código ou campanha" className="pl-8" />
          </div>
          <Select value={statusF || "all"} onValueChange={(v) => setStatusF(v === "all" ? "" : v)}>
            <SelectTrigger className="w-[160px]"><SelectValue placeholder="Status" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os status</SelectItem>
              {(["active", "paused", "scheduled", "expired", "revoked", "archived", "draft"] as CouponStatus[]).map((s) =>
                <SelectItem key={s} value={s}>{STATUS_BADGE[s].label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        {isLoading ? <Skeleton className="h-64 rounded-xl" /> : (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Código</TableHead><TableHead>Campanha</TableHead><TableHead>Benefício</TableHead>
                  <TableHead>Canal</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Ativações</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.coupons ?? []).map((c) => (
                  <TableRow key={c.id} className="cursor-pointer" onClick={() => setDetailId(c.id)}>
                    <TableCell className="font-mono font-medium">{c.code}</TableCell>
                    <TableCell>{c.name}</TableCell>
                    <TableCell>{benefitLabel(c)}</TableCell>
                    <TableCell>{c.channel === "influencer" ? (c.influencer_name ?? "Influenciador") : "Campanha própria"}</TableCell>
                    <TableCell><StatusBadge status={(c.effective_status ?? c.status)} /></TableCell>
                    <TableCell className="text-right tabular-nums">{c.activations ?? 0}</TableCell>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="h-8 w-8"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => setDetailId(c.id)}>Ver detalhes</DropdownMenuItem>
                          <DropdownMenuItem onClick={() => openEdit(c)}>Editar</DropdownMenuItem>
                          <DropdownMenuItem onClick={() => { const code = prompt("Novo código para a cópia:"); if (code) duplicate.mutate({ id: c.id, code }); }}>Duplicar</DropdownMenuItem>
                          {c.status === "paused"
                            ? <DropdownMenuItem onClick={() => action.mutate({ id: c.id, action: "resume" })}>Retomar</DropdownMenuItem>
                            : <DropdownMenuItem onClick={() => action.mutate({ id: c.id, action: "pause" })}>Pausar</DropdownMenuItem>}
                          <DropdownMenuItem className="text-destructive"
                            onClick={() => { if (confirm(`Revogar ${c.code}?\nNovas ativações serão bloqueadas. Benefícios já concedidos NÃO serão removidos.`)) { const reason = prompt("Motivo (opcional):") ?? undefined; action.mutate({ id: c.id, action: "revoke", reason }); } }}>Revogar</DropdownMenuItem>
                          <DropdownMenuItem className="text-destructive"
                            onClick={() => { if (confirm(`Excluir ${c.code}?\nSe houver histórico, será arquivado para preservar a auditoria.`)) del.mutate(c.id); }}>Excluir / Arquivar</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
                {(data?.coupons?.length ?? 0) === 0 && <TableRow><TableCell colSpan={7} className="text-center text-sm text-muted-foreground py-8">Nenhum cupom.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      <CouponFormDialog form={form} setForm={setForm} influencers={influencers} onSave={() => save.mutate()} saving={save.isPending} />
    </Card>
  );
}

function CouponFormDialog({ form, setForm, influencers, onSave, saving }: {
  form: { open: boolean; editing?: AdminCoupon | null; data: CouponFormInput };
  setForm: (f: { open: boolean; editing?: AdminCoupon | null; data: CouponFormInput }) => void;
  influencers: AdminInfluencer[]; onSave: () => void; saving: boolean;
}) {
  const d = form.data;
  const set = (patch: Partial<CouponFormInput>) => setForm({ ...form, data: { ...d, ...patch } });
  const dateVal = (v?: string | null) => (v ? String(v).slice(0, 10) : "");
  return (
    <Dialog open={form.open} onOpenChange={(o) => setForm({ ...form, open: o })}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{form.editing ? "Editar cupom" : "Novo cupom"}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Código</Label><Input value={d.code} disabled={!!form.editing} onChange={(e) => set({ code: e.target.value.toUpperCase() })} placeholder="EX: JOAO2MESES" className="font-mono uppercase" /></div>
            <div><Label>Status</Label>
              <Select value={d.status ?? "active"} onValueChange={(v) => set({ status: v as CouponFormInput["status"] })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{["draft", "scheduled", "active", "paused"].map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
              </Select></div>
          </div>
          <div><Label>Nome da campanha</Label><Input value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="Ex: 2 meses grátis" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Duração</Label><Input type="number" min={1} value={d.benefit_amount} onChange={(e) => set({ benefit_amount: Number(e.target.value) })} /></div>
            <div><Label>Unidade</Label>
              <Select value={d.benefit_unit} onValueChange={(v) => set({ benefit_unit: v as "day" | "month" })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="day">dias</SelectItem><SelectItem value="month">meses</SelectItem></SelectContent>
              </Select></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Ativação começa em</Label><Input type="date" value={dateVal(d.activation_starts_at)} onChange={(e) => set({ activation_starts_at: e.target.value || null })} /></div>
            <div><Label>Ativação termina em</Label><Input type="date" value={dateVal(d.activation_ends_at)} onChange={(e) => set({ activation_ends_at: e.target.value || null })} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Limite total (vazio = ilimitado)</Label><Input type="number" min={1} value={d.usage_limit_total ?? ""} onChange={(e) => set({ usage_limit_total: e.target.value ? Number(e.target.value) : null })} /></div>
            <div><Label>Influenciador</Label>
              <Select value={d.influencer_id ?? "none"} onValueChange={(v) => set({ influencer_id: v === "none" ? null : v })}>
                <SelectTrigger><SelectValue placeholder="Campanha própria" /></SelectTrigger>
                <SelectContent><SelectItem value="none">Campanha própria</SelectItem>{influencers.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent>
              </Select></div>
          </div>
          <div className="flex items-center justify-between rounded-lg border p-3">
            <div><p className="text-sm font-medium">Somente novos usuários</p><p className="text-xs text-muted-foreground">Exige conta sem pagamento/cortesia ativa.</p></div>
            <Switch checked={d.new_users_only ?? true} onCheckedChange={(v) => set({ new_users_only: v })} />
          </div>
          <div><Label>Observações internas</Label><Textarea value={d.internal_notes ?? ""} onChange={(e) => set({ internal_notes: e.target.value || null })} rows={2} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setForm({ ...form, open: false })}>Cancelar</Button>
          <Button onClick={onSave} disabled={saving || !d.code.trim() || !d.name.trim()}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Salvar"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
