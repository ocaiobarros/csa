// Agenda / Compromissos (paridade MF-010/MF-014). Lista por data com criação, edição,
// conclusão, cancelamento e filtros. Vínculo opcional a pessoa/tarefa/cobrança. Histórico
// de lembretes WhatsApp (agendado/enviado/falhou). Ligado ao domínio real (/api/commitments).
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
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useToast } from "@/hooks/use-toast";
import { ShareDialog } from "@/components/shared/ShareDialog";
import { api, type Commitment, type CommitmentStatus } from "@/lib/api";
import { CalendarClock, Plus, Loader2, Check, X, Trash2, Bell, CheckCheck, AlertCircle, Clock, Share2, Users, Eye } from "lucide-react";

const TYPE_LABEL: Record<string, string> = { appointment: "Compromisso", task: "Tarefa", bill: "Conta" };
const fmtDateTime = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
const REMINDER_META: Record<string, { label: string; icon: typeof Bell; cls: string }> = {
  pending: { label: "Agendado", icon: Clock, cls: "text-muted-foreground" },
  sending: { label: "Enviando", icon: Bell, cls: "text-sky-600" },
  sent: { label: "Enviado", icon: CheckCheck, cls: "text-success" },
  failed: { label: "Falhou", icon: AlertCircle, cls: "text-destructive" },
  skipped: { label: "Pulado", icon: X, cls: "text-muted-foreground" },
};

const Agenda = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [statusF, setStatusF] = useState<string>("pending");
  const [title, setTitle] = useState("");
  const [type, setType] = useState<"appointment" | "task" | "bill">("appointment");
  const [dueAt, setDueAt] = useState("");
  const [remindersOf, setRemindersOf] = useState<Commitment | null>(null);
  const [sharingCommitment, setSharingCommitment] = useState<Commitment | null>(null);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["commitments", statusF],
    queryFn: () => api.listCommitments(statusF === "all" ? undefined : statusF),
    enabled: !!user,
  });
  const invalidate = () => void qc.invalidateQueries({ queryKey: ["commitments"] });
  const fail = (e: unknown) => toast({ variant: "destructive", title: "Deu ruim", description: e instanceof Error ? e.message : "Tente de novo." });

  const create = useMutation({
    mutationFn: () => api.createCommitment({ title: title.trim(), commitment_type: type, due_at: new Date(dueAt).toISOString() }),
    onSuccess: () => { setTitle(""); setDueAt(""); invalidate(); toast({ title: "Compromisso criado", description: "Aviso no WhatsApp 30 min antes e na hora." }); },
    onError: fail,
  });
  const setStatus = useMutation({ mutationFn: ({ id, status }: { id: string; status: CommitmentStatus }) => api.updateCommitment(id, { status }), onSuccess: invalidate, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteCommitment(id), onSuccess: () => { invalidate(); toast({ title: "Compromisso removido" }); }, onError: fail });
  const { confirm, dialog } = useConfirm();

  if (!user) return <Navigate to="/login" replace />;
  const items = data?.commitments ?? [];
  const valid = title.trim() && dueAt;

  return (
    <AppShell icon={CalendarClock} eyebrow="Organização" title="Agenda"
      subtitle="Seus compromissos com lembrete no WhatsApp — 30 minutos antes e na hora."
      banner={<SubscriptionBanner />}
      actions={
        <Select value={statusF} onValueChange={setStatusF}>
          <SelectTrigger className="w-[150px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="pending">Agendados</SelectItem>
            <SelectItem value="done">Concluídos</SelectItem>
            <SelectItem value="canceled">Cancelados</SelectItem>
            <SelectItem value="all">Todos</SelectItem>
          </SelectContent>
        </Select>
      }>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Novo compromisso</CardTitle></CardHeader>
        <CardContent>
          <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_auto_auto_auto]"
            onSubmit={(e) => { e.preventDefault(); if (valid) create.mutate(); }}>
            <Input placeholder="O que / com quem?" value={title} onChange={(e) => setTitle(e.target.value)} />
            <Select value={type} onValueChange={(v) => setType(v as "appointment" | "task" | "bill")}>
              <SelectTrigger className="lg:w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="appointment">Compromisso</SelectItem>
                <SelectItem value="task">Tarefa</SelectItem>
                <SelectItem value="bill">Conta</SelectItem>
              </SelectContent>
            </Select>
            <Input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className="lg:w-52" />
            <Button type="submit" disabled={!valid || create.isPending}>
              {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="mr-1.5 h-4 w-4" />Criar</>}
            </Button>
          </form>
          <p className="mt-2 text-xs text-muted-foreground">O horário é o seu horário local. O bot te lembra no WhatsApp.</p>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[4.25rem] rounded-xl" />)}</div>
      ) : isError ? (
        <EmptyState icon={CalendarClock} title="Não consegui carregar" description="Houve um erro ao buscar sua agenda."
          action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
      ) : items.length === 0 ? (
        <EmptyState icon={CalendarClock} title="Nada por aqui" description={statusF === "pending" ? "Cadastre um compromisso — o CSA-Infra+ lembra você no WhatsApp." : "Sem itens neste filtro."} />
      ) : (
        <div className="stagger space-y-2">
          {items.map((c) => <Row key={c.id} c={c}
            onDone={() => setStatus.mutate({ id: c.id, status: "done" })}
            onCancel={() => setStatus.mutate({ id: c.id, status: "canceled" })}
            onReopen={() => setStatus.mutate({ id: c.id, status: "pending" })}
            onRemove={() => confirm({ title: "Excluir este compromisso?", description: "Os lembretes pendentes são cancelados.", onConfirm: () => remove.mutate(c.id) })}
            onReminders={() => setRemindersOf(c)}
            onShare={() => setSharingCommitment(c)} />)}
        </div>
      )}

      <RemindersSheet commitment={remindersOf} onClose={() => setRemindersOf(null)} />
      {sharingCommitment && <ShareDialog resourceType="commitment" resourceId={sharingCommitment.id} resourceLabel={sharingCommitment.title} open onClose={() => setSharingCommitment(null)} />}
      {dialog}
    </AppShell>
  );
};

function Row({ c, onDone, onCancel, onReopen, onRemove, onReminders, onShare }: {
  c: Commitment; onDone: () => void; onCancel: () => void; onReopen: () => void; onRemove: () => void; onReminders: () => void; onShare: () => void;
}) {
  const done = c.status === "done", canceled = c.status === "canceled";
  const late = c.status === "pending" && new Date(c.due_at).getTime() < Date.now();
  const shared = c.is_owner === false; // compartilhado comigo (só leitura nesta fase)
  return (
    <div className={`surface surface-hover flex items-center justify-between gap-3 p-3 ${done || canceled ? "opacity-60" : ""}`}>
      <div className="flex min-w-0 items-center gap-3">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${late ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-primary"}`}>
          <CalendarClock className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className={`truncate font-medium ${done ? "text-muted-foreground line-through" : "text-foreground"}`}>{c.title}</p>
            <Badge variant="outline" className="h-4 px-1.5 text-[10px]">{TYPE_LABEL[c.commitment_type]}</Badge>
            {done && <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">Concluído</Badge>}
            {canceled && <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">Cancelado</Badge>}
            {late && <Badge variant="destructive" className="h-4 px-1.5 text-[10px]">Atrasado</Badge>}
            {shared && <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary"><Eye className="h-3 w-3" /> {c.owner_name || "compartilhado"}</span>}
          </div>
          <p className="text-xs text-muted-foreground">{fmtDateTime(c.due_at)}</p>
        </div>
      </div>
      {shared ? (
        <span className="shrink-0 text-[10px] text-muted-foreground">somente leitura</span>
      ) : (
        <div className="flex shrink-0 items-center gap-1">
          <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-primary" title="Compartilhar" aria-label="Compartilhar compromisso" onClick={onShare}><Share2 className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" className="h-8 w-8" title="Lembretes" onClick={onReminders}><Bell className="h-4 w-4 text-muted-foreground" /></Button>
          {c.status === "pending" ? (
            <>
              <Button size="icon" variant="ghost" className="h-8 w-8" title="Concluir" onClick={onDone}><Check className="h-4 w-4 text-success" /></Button>
              <Button size="icon" variant="ghost" className="h-8 w-8" title="Cancelar" onClick={onCancel}><X className="h-4 w-4 text-muted-foreground" /></Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" className="h-8" onClick={onReopen}>Reabrir</Button>
          )}
          <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-destructive" title="Excluir" onClick={onRemove}><Trash2 className="h-4 w-4" /></Button>
        </div>
      )}
    </div>
  );
}

function RemindersSheet({ commitment, onClose }: { commitment: Commitment | null; onClose: () => void }) {
  const { data, isLoading } = useQuery({
    queryKey: ["commitment-reminders", commitment?.id],
    queryFn: () => api.commitmentReminders(commitment!.id),
    enabled: !!commitment,
  });
  return (
    <Sheet open={commitment !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full sm:max-w-md">
        <SheetHeader><SheetTitle>Lembretes — {commitment?.title}</SheetTitle></SheetHeader>
        <div className="mt-4 space-y-2">
          {isLoading ? <Skeleton className="h-20 w-full" /> : (data?.reminders ?? []).length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Sem lembretes (compromisso já passou, concluído ou cancelado).</p>
          ) : data!.reminders.map((r, i) => {
            const meta = REMINDER_META[r.status] ?? REMINDER_META.pending;
            const Icon = meta.icon;
            return (
              <div key={i} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 p-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{r.reminder_kind === "commitment_30min" ? "30 min antes" : "Na hora"}</p>
                  <p className="text-xs text-muted-foreground">
                    {r.sent_at ? `Enviado ${fmtDateTime(r.sent_at)}` : `Previsto ${fmtDateTime(r.next_attempt_at)}`}
                    {r.attempts > 0 && ` · ${r.attempts} tentativa(s)`}
                  </p>
                </div>
                <span className={`inline-flex shrink-0 items-center gap-1 text-xs font-medium ${meta.cls}`}><Icon className="h-3.5 w-3.5" />{meta.label}</span>
              </div>
            );
          })}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default Agenda;
