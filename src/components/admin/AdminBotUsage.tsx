import { useQuery } from "@tanstack/react-query";
import { api, type BotUsage } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { MessagesSquare, Bot } from "lucide-react";

const ROUTE_LABEL: Record<string, string> = {
  transaction: "Transações", commitment: "Compromissos", task: "Tarefas",
  charge: "Cobranças", query: "Perguntas", fallback: "Não entendidas",
};

export function AdminBotUsage() {
  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ["admin-bot-usage"], queryFn: () => api.adminBotUsage(), refetchInterval: 60_000 });

  if (isLoading) return <Skeleton className="h-52 rounded-xl" />;
  if (isError || !data) {
    return (
      <Card><CardContent className="flex items-center justify-between py-6 text-sm text-muted-foreground">
        Não consegui carregar o uso do bot.
        <button onClick={() => refetch()} className="text-primary hover:underline">tentar de novo</button>
      </CardContent></Card>
    );
  }

  const t: BotUsage["totals"] = data.totals;
  const routed = t.routed_30d || 0;
  const fallbackPct = routed > 0 ? Math.round((t.fallback_30d / routed) * 100) : 0;
  const peak = Math.max(1, ...data.daily.map((d) => d.n));

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2"><MessagesSquare className="h-4 w-4 text-primary" /> Uso do bot (30 dias)</span>
          <span className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
            <Bot className="h-3.5 w-3.5" /> IA:
            {data.ai.enabled
              ? <Badge variant="default" className="font-normal">{data.ai.model}</Badge>
              : <Badge variant="secondary" className="font-normal">desligada</Badge>}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Mensagens roteadas" value={routed} />
          <Stat label="Não entendidas" value={`${t.fallback_30d} (${fallbackPct}%)`} tone={fallbackPct > 25 ? "warn" : undefined} />
          <Stat label="Números desconhecidos" value={t.unknown_30d} />
          <Stat label="Normalizadas por IA" value={t.ai_normalized_30d} />
        </div>

        {/* Volume diário (mini barras) */}
        <div>
          <p className="mb-1.5 text-xs text-muted-foreground">Mensagens por dia (14 dias)</p>
          {data.daily.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sem mensagens recentes.</p>
          ) : (
            <div className="flex h-16 items-end gap-1">
              {data.daily.map((d) => (
                <div key={d.day} className="flex-1 rounded-t bg-primary/70" style={{ height: `${Math.max(6, (d.n / peak) * 100)}%` }} title={`${d.day}: ${d.n}`} />
              ))}
            </div>
          )}
        </div>

        {/* Mix de intents */}
        {data.intents.length > 0 && (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {data.intents.map((i) => (
              <span key={i.route} className="text-sm">
                <span className="tabular-nums font-bold text-foreground">{i.n}</span>{" "}
                <span className="text-muted-foreground">{ROUTE_LABEL[i.route] ?? i.route}</span>
              </span>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: "warn" }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1 text-xl font-bold tabular-nums ${tone === "warn" ? "text-amber-600 dark:text-amber-500" : "text-foreground"}`}>{value}</p>
    </div>
  );
}
