import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type QueueCount, type QueueFailure } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ListChecks, AlertTriangle, RotateCw, Loader2 } from "lucide-react";

// Cores por status: o que importa é destacar pendências/falhas.
const TONE: Record<string, string> = {
  pending: "text-amber-600 dark:text-amber-500",
  processing: "text-blue-600 dark:text-blue-500",
  failed: "text-destructive",
  error: "text-destructive",
  dead: "text-destructive",
  sent: "text-green-600 dark:text-green-500",
  done: "text-green-600 dark:text-green-500",
  skipped: "text-muted-foreground",
};

function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    timeZone: "America/Campo_Grande",
  });
}

function QueueBlock({ title, counts }: { title: string; counts: QueueCount[] }) {
  const total = counts.reduce((s, c) => s + c.n, 0);
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="text-xs text-muted-foreground">{title} <span className="tabular-nums">({total})</span></p>
      {counts.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">vazia</p>
      ) : (
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
          {counts.map((c) => (
            <span key={c.status} className="text-sm">
              <span className="tabular-nums font-bold text-foreground">{c.n}</span>{" "}
              <span className={TONE[c.status] ?? "text-muted-foreground"}>{c.status}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Saúde das filas de lembretes e transações + últimas falhas + reprocessar. */
export function AdminQueues() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["admin-queues"],
    queryFn: () => api.adminQueues(),
    refetchInterval: 30_000,
  });

  const reprocess = useMutation({
    mutationFn: () => api.adminReprocessQueues(),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["admin-queues"] });
      toast({
        title: "Itens reenfileirados",
        description: `${r.transactions} transação(ões) e ${r.reminders} lembrete(s) voltaram para a fila.`,
      });
    },
    onError: (err: unknown) =>
      toast({ variant: "destructive", title: "Não consegui reprocessar", description: err instanceof Error ? err.message : "Tente de novo." }),
  });

  if (isLoading) return <Skeleton className="h-40 rounded-xl" />;
  if (isError || !data) {
    return (
      <Card><CardContent className="flex items-center justify-between py-6 text-sm text-muted-foreground">
        Não consegui carregar as filas.
        <button onClick={() => refetch()} className="text-primary hover:underline">tentar de novo</button>
      </CardContent></Card>
    );
  }

  const stuck = data?.stuck;
  const failures: QueueFailure[] = data?.transaction_failures ?? [];
  const isStuck = (stuck?.total ?? 0) > 0;
  const canReprocess = (stuck?.tx_failed ?? 0) > 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2">
            <ListChecks className="h-4 w-4 text-primary" />
            Filas
            {isStuck
              ? <Badge variant="destructive" className="font-normal">⚠️ {stuck?.total} travado(s)</Badge>
              : <Badge variant="secondary" className="font-normal">ok</Badge>}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2.5 text-xs"
            onClick={() => reprocess.mutate()}
            disabled={reprocess.isPending || !canReprocess}
            title={canReprocess ? "Reenvia os itens com falha para a fila" : "Nada para reprocessar"}
          >
            {reprocess.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RotateCw className="mr-1.5 h-3.5 w-3.5" />}
            Reprocessar
          </Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <QueueBlock title="Lembretes" counts={data?.reminder ?? []} />
          <QueueBlock title="Transações" counts={data?.transaction ?? []} />
        </div>

        {isStuck && (
          <p className="text-xs text-muted-foreground">
            Travados: {stuck?.tx_failed ? `${stuck.tx_failed} transação(ões) com falha · ` : ""}
            {stuck?.tx_overdue ? `${stuck.tx_overdue} transação(ões) atrasada(s) · ` : ""}
            {stuck?.tx_stuck_lock ? `${stuck.tx_stuck_lock} lock preso · ` : ""}
            {stuck?.reminder_overdue ? `${stuck.reminder_overdue} lembrete(s) atrasado(s)` : ""}
          </p>
        )}

        {failures.length > 0 && (
          <div className="space-y-1.5">
            <p className="flex items-center gap-1.5 text-xs font-medium text-destructive">
              <AlertTriangle className="h-3.5 w-3.5" /> Últimas falhas (fila de transações)
            </p>
            {failures.map((f) => (
              <div key={f.id} className="rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="destructive">{f.status}</Badge>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    tentativa {f.attempts}/{f.max_attempts} · {fmtWhen(f.updated_at)}
                  </span>
                </div>
                {f.last_error && <p className="mt-1 break-words text-xs text-muted-foreground">{f.last_error}</p>}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
