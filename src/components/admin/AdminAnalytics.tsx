import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis } from "recharts";
import { api, type AnalyticsResponse } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { BarChart3, Users, Eye, ExternalLink } from "lucide-react";

const num = (v?: { value: number }) => (v?.value ?? 0).toLocaleString("pt-BR");
const dur = (s?: { value: number }) => {
  const t = Math.round(s?.value ?? 0);
  return t >= 60 ? `${Math.floor(t / 60)}m${String(t % 60).padStart(2, "0")}s` : `${t}s`;
};

function Metric({ label, visitors, pageviews }: { label: string; visitors: string; pageviews: string }) {
  return (
    <div className="surface p-4">
      <p className="eyebrow">{label}</p>
      <p className="mt-2 flex items-baseline gap-1.5 font-display text-2xl font-bold tabular-nums text-foreground">
        <Users className="h-4 w-4 text-primary" /> {visitors}
      </p>
      <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Eye className="h-3.5 w-3.5" /> {pageviews} pageviews
      </p>
    </div>
  );
}

/**
 * Resumo de audiência (Plausible auto-hospedado). Leitura via backend (a API key
 * fica no servidor). Só aparece se o Plausible estiver configurado.
 */
export function AdminAnalytics() {
  const { data, isLoading } = useQuery<AnalyticsResponse>({
    queryKey: ["admin-analytics"],
    queryFn: () => api.adminAnalytics(),
    staleTime: 60_000,
  });

  if (isLoading) return <Skeleton className="h-72 rounded-xl" />;
  if (!data?.configured) return null; // sem Plausible configurado → não mostra

  const series = (data.series ?? []).map((d) => ({ ...d, label: d.date.slice(5) }));
  const d30 = data.last30 ?? {};

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <BarChart3 className="h-4 w-4 text-primary" />
          Audiência (Plausible)
        </CardTitle>
        <a
          href=""
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
        >
          Painel completo <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </CardHeader>
      <CardContent className="space-y-4">
        {data.error ? (
          <p className="text-sm text-muted-foreground">{data.error}</p>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Metric label="Hoje" visitors={num(data.today?.visitors)} pageviews={num(data.today?.pageviews)} />
              <Metric label="7 dias" visitors={num(data.last7?.visitors)} pageviews={num(data.last7?.pageviews)} />
              <Metric label="30 dias" visitors={num(data.last30?.visitors)} pageviews={num(data.last30?.pageviews)} />
            </div>

            {/* Extras 30d */}
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
              <span>Visitas: <b className="tabular-nums text-foreground">{num(d30.visits)}</b></span>
              <span>Rejeição: <b className="tabular-nums text-foreground">{Math.round(d30.bounce_rate?.value ?? 0)}%</b></span>
              <span>Duração média: <b className="tabular-nums text-foreground">{dur(d30.visit_duration)}</b></span>
            </div>

            {/* Série de visitantes (30d) */}
            <div className="h-40">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={series} margin={{ top: 5, right: 5, left: 5, bottom: 0 }}>
                  <defs>
                    <linearGradient id="anGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} interval="preserveStartEnd" />
                  <Tooltip
                    contentStyle={{ backgroundColor: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: "0.75rem", fontSize: "12px" }}
                    formatter={(v: number) => [`${v} visitantes`, ""]}
                    labelFormatter={(l) => `Dia ${l}`}
                  />
                  <Area type="monotone" dataKey="visitors" stroke="hsl(var(--primary))" strokeWidth={2} fill="url(#anGrad)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            {/* Top páginas + fontes */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <p className="mb-2 eyebrow">Páginas (30d)</p>
                <div className="space-y-1.5">
                  {(data.topPages ?? []).slice(0, 6).map((p) => (
                    <div key={p.page} className="flex items-center justify-between gap-3 text-sm">
                      <span className="truncate text-foreground">{p.page}</span>
                      <span className="tabular-nums text-muted-foreground">{p.visitors}</span>
                    </div>
                  ))}
                  {!(data.topPages ?? []).length && <p className="text-sm text-muted-foreground">Sem dados ainda.</p>}
                </div>
              </div>
              <div>
                <p className="mb-2 eyebrow">Origens (30d)</p>
                <div className="space-y-1.5">
                  {(data.topSources ?? []).slice(0, 6).map((s) => (
                    <div key={s.source} className="flex items-center justify-between gap-3 text-sm">
                      <span className="truncate text-foreground">{s.source || "Direto"}</span>
                      <span className="tabular-nums text-muted-foreground">{s.visitors}</span>
                    </div>
                  ))}
                  {!(data.topSources ?? []).length && <p className="text-sm text-muted-foreground">Sem dados ainda.</p>}
                </div>
              </div>
            </div>

            <p className="text-xs text-muted-foreground">
              Dados do seu Plausible auto-hospedado — só de visitantes que consentiram “Analytics”.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
