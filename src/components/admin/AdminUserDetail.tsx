import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type UserDetail } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { CalendarPlus, HandCoins, Send, FileDown, Loader2 } from "lucide-react";

const brl = (v: number | null) => (v == null ? "—" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Campo_Grande" });
}

const STATUS_META: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  active: { label: "Ativo", variant: "default" }, trial: { label: "Não pago", variant: "secondary" },
  past_due: { label: "Pagamento pendente", variant: "destructive" }, inactive: { label: "Inativo", variant: "outline" },
};

export function AdminUserDetail({ userId, onClose }: { userId: string | null; onClose: () => void }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const open = !!userId;
  const { data, isLoading } = useQuery({
    queryKey: ["admin-user-detail", userId],
    queryFn: () => api.adminUserDetail(userId!),
    enabled: open,
  });

  const [extendDays, setExtendDays] = useState("30");
  const [payAmount, setPayAmount] = useState("");
  const [payDays, setPayDays] = useState("30");
  const [exporting, setExporting] = useState(false);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["admin-user-detail", userId] });
    void qc.invalidateQueries({ queryKey: ["admin-users"] });
  };

  const extend = useMutation({
    mutationFn: () => api.adminExtend(userId!, Number(extendDays) || 30),
    onSuccess: (r) => { invalidate(); toast({ title: "Vigência estendida", description: `Nova validade: ${fmtDate(r.next_billing_date)}.` }); },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Falha", description: e instanceof Error ? e.message : "Erro" }),
  });
  const pay = useMutation({
    mutationFn: () => api.adminRegisterPayment(userId!, { amount: Number(payAmount), days: Number(payDays) || 30, method: "pix" }),
    onSuccess: (r) => { invalidate(); setPayAmount(""); toast({ title: "Pagamento registrado", description: `Ativo até ${fmtDate(r.next_billing_date)}.` }); },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Falha", description: e instanceof Error ? e.message : "Erro" }),
  });
  const welcome = useMutation({
    mutationFn: () => api.adminResendWelcome(userId!),
    onSuccess: (r) => toast(r.ok ? { title: "Boas-vindas reenviada" } : { variant: "destructive", title: "Não enviou", description: "Cliente sem telefone, ou o template de ativação ainda está em aprovação na Meta. Tente de novo em alguns minutos." }),
    onError: (e: unknown) => toast({ variant: "destructive", title: "Falha", description: e instanceof Error ? e.message : "Erro" }),
  });

  const doExport = async () => {
    if (!userId) return;
    setExporting(true);
    try {
      const dump = await api.adminUserExport(userId);
      const blob = new Blob([JSON.stringify(dump, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `usuario-${data?.profile.full_name?.replace(/\s+/g, "-").toLowerCase() || userId}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast({ title: "Dados exportados", description: "O arquivo JSON foi baixado." });
    } catch (e) {
      toast({ variant: "destructive", title: "Falha ao exportar", description: e instanceof Error ? e.message : "Erro" });
    } finally { setExporting(false); }
  };

  const p = data?.profile;
  const meta = p ? STATUS_META[p.subscription_status] ?? { label: p.subscription_status, variant: "outline" as const } : null;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {p?.full_name || "Usuário"}
            {meta && <Badge variant={meta.variant}>{meta.label}</Badge>}
          </DialogTitle>
          <DialogDescription>{p?.email}</DialogDescription>
        </DialogHeader>

        {isLoading || !data ? (
          <div className="space-y-2"><Skeleton className="h-24 w-full" /><Skeleton className="h-32 w-full" /></div>
        ) : (
          <div className="space-y-5">
            {/* Cabeçalho de dados */}
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm sm:grid-cols-3">
              <Info label="WhatsApp" value={p!.phone_number || "—"} />
              <Info label="Vigência" value={fmtDate(p!.next_billing_date)} />
              <Info label="Cadastro" value={fmtDate(p!.created_at)} />
              <Info label="Última conversa" value={data.last_conversation ? fmtDate(data.last_conversation) : "nunca"} />
              <Info label="CPF" value={p!.cpf || "—"} />
              <Info label="Nascimento" value={fmtDate(p!.birth_date)} />
            </div>

            {/* Contadores */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Count label="Transações" value={data.counts.transactions} />
              <Count label="Tarefas abertas" value={data.counts.open_tasks} />
              <Count label="Cobranças abertas" value={data.counts.open_charges} />
              <Count label="Documentos" value={data.counts.documents} />
            </div>

            {/* Ações manuais */}
            <div className="rounded-lg border p-3 space-y-3">
              <p className="text-sm font-medium text-foreground">Ações</p>
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1">
                  <Label htmlFor="ext-days" className="text-xs">Estender (dias)</Label>
                  <Input id="ext-days" type="number" min={1} className="h-9 w-24" value={extendDays} onChange={(e) => setExtendDays(e.target.value)} />
                </div>
                <Button size="sm" variant="outline" onClick={() => extend.mutate()} disabled={extend.isPending}>
                  {extend.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <CalendarPlus className="mr-1.5 h-4 w-4" />} Estender vigência
                </Button>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1">
                  <Label htmlFor="pay-amt" className="text-xs">Pagamento (R$)</Label>
                  <Input id="pay-amt" inputMode="decimal" placeholder="9,99" className="h-9 w-28" value={payAmount} onChange={(e) => setPayAmount(e.target.value.replace(",", "."))} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="pay-days" className="text-xs">Dias</Label>
                  <Input id="pay-days" type="number" min={1} className="h-9 w-20" value={payDays} onChange={(e) => setPayDays(e.target.value)} />
                </div>
                <Button size="sm" variant="outline" onClick={() => pay.mutate()} disabled={pay.isPending || !(Number(payAmount) > 0)}>
                  {pay.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <HandCoins className="mr-1.5 h-4 w-4" />} Registrar pagamento
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={() => welcome.mutate()} disabled={welcome.isPending}>
                  {welcome.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />} Reenviar boas-vindas
                </Button>
                <Button size="sm" variant="ghost" onClick={doExport} disabled={exporting}>
                  {exporting ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FileDown className="mr-1.5 h-4 w-4" />} Exportar dados (LGPD)
                </Button>
              </div>
            </div>

            {/* Transações recentes */}
            <Section title="Últimas transações">
              {data.transactions.length === 0 ? <Empty /> : data.transactions.map((t) => (
                <Row key={t.id} left={<><span className={t.type === "income" ? "text-green-600 dark:text-green-500" : "text-foreground"}>{t.type === "income" ? "+" : "−"}{brl(t.amount)}</span> <span className="text-muted-foreground">{t.category}{t.description ? ` · ${t.description}` : ""}</span></>} right={fmtDate(t.transaction_date)} />
              ))}
            </Section>

            {/* Pagamentos */}
            <Section title="Pagamentos">
              {data.payments.length === 0 ? <Empty /> : data.payments.map((pay2) => (
                <Row key={pay2.id} left={<><span className="tabular-nums font-medium">{brl(pay2.amount)}</span> <span className="text-muted-foreground">{pay2.payment_method || "—"} · {pay2.status}</span></>} right={fmtDate(pay2.approved_at || pay2.created_at)} />
              ))}
            </Section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return <div><p className="text-xs text-muted-foreground">{label}</p><p className="text-foreground">{value}</p></div>;
}
function Count({ label, value }: { label: string; value: number }) {
  return <div className="rounded-lg border bg-card p-2.5 text-center"><p className="text-lg font-bold tabular-nums text-foreground">{value}</p><p className="text-xs text-muted-foreground">{label}</p></div>;
}
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><p className="mb-1.5 text-sm font-medium text-foreground">{title}</p><div className="space-y-1">{children}</div></div>;
}
function Row({ left, right }: { left: React.ReactNode; right: string }) {
  return <div className="flex items-center justify-between gap-2 rounded-md border bg-card/50 px-2.5 py-1.5 text-sm"><div className="min-w-0 truncate">{left}</div><span className="shrink-0 text-xs tabular-nums text-muted-foreground">{right}</span></div>;
}
function Empty() { return <p className="text-sm text-muted-foreground">Nada por aqui.</p>; }
