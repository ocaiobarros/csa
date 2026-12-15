import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type SystemLog } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollText } from "lucide-react";

const LEVEL_META: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  error: { label: "erro", variant: "destructive" },
  warn: { label: "aviso", variant: "secondary" },
  info: { label: "info", variant: "outline" },
};

function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    timeZone: "America/Campo_Grande",
  });
}

/** Eventos recentes do sistema (system_logs), com filtro por nível. */
export function AdminLogs() {
  const [level, setLevel] = useState<string>("all");
  const [limit, setLimit] = useState(50);
  useEffect(() => { setLimit(50); }, [level]);
  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ["admin-logs", level, limit],
    queryFn: () => api.adminLogs({ level: level === "all" ? undefined : (level as "info" | "warn" | "error"), limit }),
    refetchInterval: 60_000,
  });
  const logs: SystemLog[] = data?.logs ?? [];
  const total = data?.total ?? 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center justify-between gap-3 text-base">
          <span className="flex items-center gap-2">
            <ScrollText className="h-4 w-4 text-primary" />
            Eventos do sistema
          </span>
          <Select value={level} onValueChange={setLevel}>
            <SelectTrigger className="w-36"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos</SelectItem>
              <SelectItem value="error">Só erros</SelectItem>
              <SelectItem value="warn">Só avisos</SelectItem>
              <SelectItem value="info">Só info</SelectItem>
            </SelectContent>
          </Select>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
          </div>
        ) : isError ? (
          <div className="flex items-center justify-between py-6 text-sm text-muted-foreground">
            Não consegui carregar os eventos.
            <button onClick={() => refetch()} className="text-primary hover:underline">tentar de novo</button>
          </div>
        ) : logs.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Nenhum evento registrado.</p>
        ) : (
          <>
            <div className="max-h-96 space-y-1.5 overflow-y-auto">
              {logs.map((l) => {
                const meta = LEVEL_META[l.level] ?? { label: l.level, variant: "outline" as const };
                return (
                  <div key={l.id} className="flex items-start gap-2 rounded-md border bg-card/50 px-2.5 py-1.5 text-sm">
                    <Badge variant={meta.variant} className="mt-0.5 shrink-0">{meta.label}</Badge>
                    <div className="min-w-0 flex-1">
                      <p className="text-foreground">{l.message}</p>
                      <p className="text-xs text-muted-foreground">
                        <span className="font-mono">{l.source}</span> · {fmtWhen(l.created_at)}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
              <span>Exibindo {logs.length} de {total}</span>
              {logs.length < total && (
                <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + 50)} disabled={isFetching}>
                  {isFetching ? "Carregando..." : "Carregar mais"}
                </Button>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
