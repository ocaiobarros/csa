// Integrações — hoje: Google Agenda (mão dupla: app ↔ Google). Conectar (OAuth),
// sincronizar agora e desconectar. Sem configuração no servidor → estado "em breve".
import { useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api";
import { GoogleCalendarIcon } from "@/components/icons/GoogleCalendarIcon";
import { Plug, RefreshCw, Check, Loader2, CalendarClock, Receipt, ListChecks } from "lucide-react";

const fmtWhen = (s: string | null) => (s ? new Date(s).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—");

const Integrations = () => {
  const { user } = useAuth();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const { data, isLoading } = useQuery({ queryKey: ["integrations"], queryFn: () => api.getIntegrations(), enabled: !!user });
  const g = data?.google;

  // Mensagem de retorno do OAuth (?google=connected|erro|sem_refresh).
  useEffect(() => {
    const s = params.get("google");
    if (!s) return;
    if (s === "connected") toast({ title: "✅ Google Agenda conectado!", description: "Sincronizando nos dois sentidos — o assistente já pode te lembrar dos eventos do Google." });
    else if (s === "sem_refresh") toast({ title: "Reconecte, por favor", description: "Precisei de acesso offline — conecte de novo.", variant: "destructive" });
    else toast({ title: "Não consegui conectar", description: "Tente de novo em instantes.", variant: "destructive" });
    params.delete("google"); setParams(params, { replace: true });
    void qc.invalidateQueries({ queryKey: ["integrations"] });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const connect = useMutation({
    mutationFn: () => api.googleConnect(),
    onSuccess: (r) => { window.location.href = r.url; },
    onError: (e: Error) => toast({ title: "Integração indisponível", description: e.message, variant: "destructive" }),
  });
  const sync = useMutation({
    mutationFn: () => api.googleSync(),
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ["integrations"] }); toast({ title: `Sincronizado ✅`, description: `${r.created} criados, ${r.updated} atualizados${r.deleted ? `, ${r.deleted} removidos` : ""}, ${r.skipped} sem mudança.` }); },
    onError: (e: Error) => toast({ title: "Falha ao sincronizar", description: e.message, variant: "destructive" }),
  });
  const disconnect = useMutation({
    mutationFn: () => api.googleDisconnect(),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["integrations"] }); toast({ title: "Google Agenda desconectado." }); },
  });

  if (!user) return <Navigate to="/login" replace />;

  return (
    <AppShell icon={Plug} eyebrow="Conexões" title="Integrações" subtitle="Conecte o CSA-Infra+ aos apps que você já usa.">
      <div className="max-w-2xl space-y-4">
        <div className="surface p-5">
          <div className="flex flex-wrap items-start gap-4">
            <GoogleCalendarIcon className="h-12 w-12 shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-lg font-bold text-foreground">Google Agenda</h3>
                {g?.connected
                  ? <span className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-xs font-semibold text-success"><Check className="h-3 w-3" />Conectado</span>
                  : g?.configured && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Não conectado</span>}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">Sincronização em <span className="font-medium text-foreground">mão dupla</span>: seus compromissos, contas e tarefas viram eventos no Google — e os eventos que você cria direto no Google Agenda entram no CSA-Infra+, para o assistente <span className="font-medium text-foreground">te lembrar</span> deles no WhatsApp.</p>

              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5"><CalendarClock className="h-3.5 w-3.5" />Compromissos (nos dois sentidos)</span>
                <span className="flex items-center gap-1.5"><Receipt className="h-3.5 w-3.5" />Vencimentos de contas</span>
                <span className="flex items-center gap-1.5"><ListChecks className="h-3.5 w-3.5" />Tarefas com prazo</span>
              </div>

              {isLoading ? (
                <div className="mt-4 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Carregando…</div>
              ) : !g?.configured ? (
                <div className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-sm text-amber-700 dark:text-amber-400">
                  Integração em configuração no servidor. Assim que estiver liberada, o botão de conectar aparece aqui.
                </div>
              ) : g.connected ? (
                <div className="mt-4 space-y-3">
                  <p className="text-sm text-muted-foreground">Conta: <span className="font-medium text-foreground">{g.email ?? "—"}</span> · última sincronização: {fmtWhen(g.last_sync_at)}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" className="h-9" disabled={sync.isPending} onClick={() => sync.mutate()}>
                      {sync.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}{sync.isPending ? "Sincronizando…" : "Sincronizar agora"}
                    </Button>
                    <Button size="sm" variant="outline" className="h-9" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>Desconectar</Button>
                  </div>
                </div>
              ) : (
                <div className="mt-4">
                  <Button size="sm" className="h-9" disabled={connect.isPending} onClick={() => connect.mutate()}>
                    {connect.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <GoogleCalendarIcon className="h-4 w-4" />}Conectar Google Agenda
                  </Button>
                  <p className="mt-2 text-xs text-muted-foreground">Você será levado ao Google para autorizar. Só pedimos acesso à sua agenda — nada mais.</p>
                </div>
              )}
            </div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Mais integrações em breve. Sugestões? É só falar com o CSA-Infra+. 🧉</p>
      </div>
    </AppShell>
  );
};

export default Integrations;
