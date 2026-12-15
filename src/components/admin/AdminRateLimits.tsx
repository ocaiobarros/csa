import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type RateLimitRow } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Gauge, Trash2 } from "lucide-react";

function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Campo_Grande" });
}

/** Flood/rate limit por identificador (última hora), com ação de limpar. */
export function AdminRateLimits() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ["admin-rate-limits"], queryFn: () => api.adminRateLimits(), refetchInterval: 60_000 });

  const clear = useMutation({
    mutationFn: (identifier: string) => api.adminClearRateLimit(identifier),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["admin-rate-limits"] });
      toast({ title: "Limite liberado", description: `${r.cleared} registro(s) removido(s).` });
    },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Falha ao limpar", description: e instanceof Error ? e.message : "Tente de novo." }),
  });

  const rows: RateLimitRow[] = data?.rate_limits ?? [];

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><Gauge className="h-4 w-4 text-primary" /> Rate limit (última hora)</CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
        ) : isError ? (
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            Não consegui carregar. <button onClick={() => refetch()} className="text-primary hover:underline">tentar de novo</button>
          </div>
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nenhum acesso limitado na última hora. 🧉</p>
        ) : (
          <div className="space-y-1.5">
            {rows.map((r) => (
              <div key={r.identifier} className="flex items-center justify-between gap-2 rounded-md border bg-card/50 px-2.5 py-1.5 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-mono text-foreground">{r.identifier}</p>
                  <p className="text-xs text-muted-foreground"><span className="tabular-nums font-bold">{r.hits}</span> acesso(s) · último {fmtWhen(r.last_hit)}</p>
                </div>
                <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={() => clear.mutate(r.identifier)} disabled={clear.isPending}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
