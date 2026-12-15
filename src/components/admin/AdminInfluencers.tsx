import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type AdminInfluencer, type InfluencerFormInput } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Megaphone, Plus, ArrowLeft, Loader2 } from "lucide-react";

const brl = (v: number | null) => (v == null ? "N/A" : (v ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
const pct = (v: number | null) => (v == null ? "N/A" : `${(v * 100).toFixed(1)}%`);
const roiFmt = (v: number | null) => (v == null ? "N/A" : `${v.toFixed(0)}%`);
const MODELS = ["none", "fixed", "cpa", "revshare", "hybrid"] as const;
const MODEL_LABEL: Record<string, string> = { none: "Sem remuneração", fixed: "Valor fixo", cpa: "CPA", revshare: "Revenue share", hybrid: "Híbrido" };
const EMPTY: InfluencerFormInput = { name: "", platform: "instagram", commercial_model: "none", status: "active" };

export function AdminInfluencers() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [detailId, setDetailId] = useState<string | null>(null);
  const [form, setForm] = useState<{ open: boolean; editing?: AdminInfluencer | null; data: InfluencerFormInput }>({ open: false, data: EMPTY });
  const { data, isLoading } = useQuery({ queryKey: ["admin-influencers"], queryFn: () => api.adminInfluencers() });
  const invalidate = () => void qc.invalidateQueries({ queryKey: ["admin-influencers"] });

  const save = useMutation({
    mutationFn: (): Promise<unknown> => {
      const d = form.data;
      const body = { ...d, fixed_cost: d.fixed_cost ?? null, cpa_amount: d.cpa_amount ?? null, revshare_percent: d.revshare_percent ?? null };
      return form.editing ? api.adminUpdateInfluencer(form.editing.id, body) : api.adminCreateInfluencer(body);
    },
    onSuccess: () => { setForm({ open: false, data: EMPTY }); invalidate(); toast({ title: form.editing ? "Influenciador atualizado" : "Influenciador cadastrado" }); },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Não salvou", description: e instanceof Error ? e.message : "Erro" }),
  });

  if (detailId) return <InfluencerDetail id={detailId} onBack={() => setDetailId(null)} onEdit={(i) => setForm({ open: true, editing: i, data: toForm(i) })} />;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><Megaphone className="h-4 w-4 text-primary" /> Influenciadores</CardTitle>
        <Button size="sm" onClick={() => setForm({ open: true, editing: null, data: EMPTY })}><Plus className="mr-1 h-4 w-4" /> Novo influenciador</Button>
      </CardHeader>
      <CardContent>
        {isLoading ? <Skeleton className="h-48 rounded-xl" /> : (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Nome</TableHead><TableHead>@</TableHead><TableHead>Plataforma</TableHead>
                <TableHead>Modelo</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Cupons</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {(data?.influencers ?? []).map((i) => (
                  <TableRow key={i.id} className="cursor-pointer" onClick={() => setDetailId(i.id)}>
                    <TableCell className="font-medium">{i.name}</TableCell>
                    <TableCell className="text-muted-foreground">{i.handle ?? "—"}</TableCell>
                    <TableCell className="capitalize">{i.platform}</TableCell>
                    <TableCell>{MODEL_LABEL[i.commercial_model] ?? i.commercial_model}</TableCell>
                    <TableCell><Badge variant="outline" className={i.status === "active" ? "border-0 bg-emerald-500/15 text-emerald-600" : "border-0 bg-muted text-muted-foreground"}>{i.status}</Badge></TableCell>
                    <TableCell className="text-right tabular-nums">{i.coupons_count ?? 0}</TableCell>
                  </TableRow>
                ))}
                {(data?.influencers?.length ?? 0) === 0 && <TableRow><TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">Nenhum influenciador cadastrado.</TableCell></TableRow>}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
      <InfluencerFormDialog form={form} setForm={setForm} onSave={() => save.mutate()} saving={save.isPending} />
    </Card>
  );
}

function toForm(i: AdminInfluencer): InfluencerFormInput {
  return { name: i.name, public_name: i.public_name, handle: i.handle, platform: i.platform, contact: i.contact,
    status: i.status, partnership_start: i.partnership_start, partnership_end: i.partnership_end, notes: i.notes,
    commercial_model: i.commercial_model, fixed_cost: i.fixed_cost, cpa_amount: i.cpa_amount,
    revshare_percent: i.revshare_percent, commission_period: i.commission_period };
}

function InfluencerFormDialog({ form, setForm, onSave, saving }: {
  form: { open: boolean; editing?: AdminInfluencer | null; data: InfluencerFormInput };
  setForm: (f: { open: boolean; editing?: AdminInfluencer | null; data: InfluencerFormInput }) => void;
  onSave: () => void; saving: boolean;
}) {
  const d = form.data;
  const set = (p: Partial<InfluencerFormInput>) => setForm({ ...form, data: { ...d, ...p } });
  const m = d.commercial_model ?? "none";
  return (
    <Dialog open={form.open} onOpenChange={(o) => setForm({ ...form, open: o })}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{form.editing ? "Editar influenciador" : "Novo influenciador"}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Nome</Label><Input value={d.name} onChange={(e) => set({ name: e.target.value })} /></div>
            <div><Label>Nome público</Label><Input value={d.public_name ?? ""} onChange={(e) => set({ public_name: e.target.value || null })} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>@handle</Label><Input value={d.handle ?? ""} onChange={(e) => set({ handle: e.target.value || null })} /></div>
            <div><Label>Plataforma</Label>
              <Select value={d.platform ?? "instagram"} onValueChange={(v) => set({ platform: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{["instagram", "tiktok", "youtube", "whatsapp", "other"].map((p) => <SelectItem key={p} value={p} className="capitalize">{p}</SelectItem>)}</SelectContent>
              </Select></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Contato</Label><Input value={d.contact ?? ""} onChange={(e) => set({ contact: e.target.value || null })} /></div>
            <div><Label>Status</Label>
              <Select value={d.status ?? "active"} onValueChange={(v) => set({ status: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{["active", "paused", "archived"].map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
              </Select></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Início da parceria</Label><Input type="date" value={d.partnership_start?.slice(0, 10) ?? ""} onChange={(e) => set({ partnership_start: e.target.value || null })} /></div>
            <div><Label>Fim (opcional)</Label><Input type="date" value={d.partnership_end?.slice(0, 10) ?? ""} onChange={(e) => set({ partnership_end: e.target.value || null })} /></div>
          </div>
          <div><Label>Modelo comercial</Label>
            <Select value={m} onValueChange={(v) => set({ commercial_model: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{MODELS.map((x) => <SelectItem key={x} value={x}>{MODEL_LABEL[x]}</SelectItem>)}</SelectContent>
            </Select></div>
          {(m === "fixed" || m === "hybrid") && <div><Label>Custo fixo (R$)</Label><Input type="number" min={0} step="0.01" value={d.fixed_cost ?? ""} onChange={(e) => set({ fixed_cost: e.target.value ? Number(e.target.value) : null })} /></div>}
          {(m === "cpa" || m === "hybrid") && <div><Label>Valor por aquisição paga — CPA (R$)</Label><Input type="number" min={0} step="0.01" value={d.cpa_amount ?? ""} onChange={(e) => set({ cpa_amount: e.target.value ? Number(e.target.value) : null })} /></div>}
          {(m === "revshare" || m === "hybrid") && <div><Label>Revenue share (%)</Label><Input type="number" min={0} max={100} step="0.1" value={d.revshare_percent ?? ""} onChange={(e) => set({ revshare_percent: e.target.value ? Number(e.target.value) : null })} /></div>}
          <div><Label>Observações</Label><Textarea rows={2} value={d.notes ?? ""} onChange={(e) => set({ notes: e.target.value || null })} /></div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setForm({ ...form, open: false })}>Cancelar</Button>
          <Button onClick={onSave} disabled={saving || !d.name.trim()}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Salvar"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return <div className="rounded-lg border p-3"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 font-display text-xl font-semibold tabular-nums">{value}</p>{hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}</div>;
}

function InfluencerDetail({ id, onBack, onEdit }: { id: string; onBack: () => void; onEdit: (i: AdminInfluencer) => void }) {
  const { data, isLoading } = useQuery({ queryKey: ["admin-influencer", id], queryFn: () => api.adminInfluencer(id) });
  if (isLoading || !data) return <Skeleton className="h-96 rounded-xl" />;
  const i = data.influencer, m = data.metrics;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="mr-1 h-4 w-4" /> Voltar</Button>
        <Button variant="outline" size="sm" onClick={() => onEdit(i)}>Editar</Button>
      </div>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">{i.name} {i.handle && <span className="text-sm font-normal text-muted-foreground">{i.handle}</span>}</CardTitle>
          <p className="text-sm text-muted-foreground capitalize">{i.platform} · {MODEL_LABEL[i.commercial_model] ?? i.commercial_model}</p>
        </CardHeader>
        <CardContent className="space-y-5">
          <div><p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">Aquisição</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Kpi label="Ativações" value={String(m.activations)} />
              <Kpi label="Usuários únicos" value={String(m.unique_users)} />
              <Kpi label="Trials ativos" value={String(m.trials_active)} hint={`${m.trials_ended} encerrados`} />
              <Kpi label="Pagantes" value={String(m.paid_conversions)} />
            </div></div>
          <div><p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">Conversão & Financeiro</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Kpi label="Conversão paga" value={pct(m.conversion_rate)} hint={`${m.conversion_numerator}/${m.conversion_denominator}`} />
              <Kpi label="Receita líquida" value={brl(m.net_revenue)} hint="atribuída (lifetime)" />
              <Kpi label="Custo da parceria" value={brl(m.cost)} hint={MODEL_LABEL[m.cost_model] ?? m.cost_model} />
              <Kpi label="Resultado" value={brl(m.result)} />
              <Kpi label="ROI" value={roiFmt(m.roi)} hint={m.roi == null ? "sem custo → N/A" : undefined} />
              <Kpi label="Refunds / Chargebacks" value={`${brl(m.refunds)} / ${brl(m.chargebacks)}`} />
            </div></div>
          <div><p className="mb-2 text-sm font-medium">Cupons</p>
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader><TableRow><TableHead>Código</TableHead><TableHead>Campanha</TableHead><TableHead>Status</TableHead><TableHead className="text-right">Ativações</TableHead></TableRow></TableHeader>
                <TableBody>
                  {data.coupons.map((c) => <TableRow key={c.id}><TableCell className="font-mono">{c.code}</TableCell><TableCell>{c.name}</TableCell><TableCell>{c.status}</TableCell><TableCell className="text-right tabular-nums">{c.activations ?? 0}</TableCell></TableRow>)}
                  {data.coupons.length === 0 && <TableRow><TableCell colSpan={4} className="py-6 text-center text-sm text-muted-foreground">Nenhum cupom associado.</TableCell></TableRow>}
                </TableBody>
              </Table>
            </div></div>
        </CardContent>
      </Card>
    </div>
  );
}
