import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ConsentLog } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Cookie, FileDown, ShieldCheck } from "lucide-react";

const PAGE = 100;

function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function pct(part: number, total: number): string {
  return total > 0 ? `${Math.round((part / total) * 100)}%` : "—";
}
function yesNo(v: boolean) {
  return v
    ? <Badge className="bg-success/10 text-success">sim</Badge>
    : <Badge variant="secondary">não</Badge>;
}

// Exporta os registros carregados em CSV (aspas + escape), aberto no Excel/Sheets.
function toCsv(rows: ConsentLog[]): string {
  const head = ["data_hora", "email", "anon_id", "versao_politica", "necessary", "analytics", "marketing", "ip", "user_agent"];
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = rows.map((r) => [
    new Date(r.created_at).toISOString(), r.email ?? "", r.anon_id ?? "", r.policy_version,
    r.choices.necessary, r.choices.analytics, r.choices.marketing, r.ip ?? "", r.user_agent ?? "",
  ].map(esc).join(","));
  return [head.join(","), ...lines].join("\n");
}

/**
 * Auditoria LGPD: mostra os registros de consentimento de cookies (quem/quando/o
 * quê/IP), com resumo de opt-in e exportação em CSV. Somente leitura.
 */
export function AdminConsentLogs() {
  const [page, setPage] = useState(0);
  const { data, isLoading } = useQuery({
    queryKey: ["admin-consent-logs", page],
    queryFn: () => api.adminConsentLogs({ limit: PAGE, offset: page * PAGE }),
  });

  const exportCsv = () => {
    if (!data?.rows.length) return;
    const blob = new Blob(["﻿" + toCsv(data.rows)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `consentimentos-lgpd-p${page + 1}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  };

  const s = data?.summary;
  const total = s?.total ?? 0;

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Cookie className="h-4 w-4 text-primary" />
          Consentimento de cookies (LGPD)
        </CardTitle>
        <Button variant="outline" size="sm" onClick={exportCsv} disabled={!data?.rows.length}>
          <FileDown className="mr-1.5 h-4 w-4" />
          Exportar CSV
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? (
          <Skeleton className="h-64 rounded-lg" />
        ) : (
          <>
            {/* Resumo de opt-in */}
            <div className="stagger grid gap-3 sm:grid-cols-3">
              <div className="surface p-4">
                <p className="text-sm text-muted-foreground">Registros</p>
                <p className="mt-1 font-display text-2xl font-bold tabular-nums text-foreground">{total}</p>
                <p className="text-xs text-muted-foreground">{s?.last_30d ?? 0} nos últimos 30 dias</p>
              </div>
              <div className="surface p-4">
                <p className="text-sm text-muted-foreground">Opt-in Analytics</p>
                <p className="mt-1 font-display text-2xl font-bold tabular-nums text-foreground">{pct(s?.analytics_yes ?? 0, total)}</p>
                <p className="text-xs text-muted-foreground">{s?.analytics_yes ?? 0} autorizaram</p>
              </div>
              <div className="surface p-4">
                <p className="text-sm text-muted-foreground">Opt-in Marketing</p>
                <p className="mt-1 font-display text-2xl font-bold tabular-nums text-foreground">{pct(s?.marketing_yes ?? 0, total)}</p>
                <p className="text-xs text-muted-foreground">{s?.marketing_yes ?? 0} autorizaram</p>
              </div>
            </div>

            {total === 0 ? (
              <div className="surface flex flex-col items-center gap-2 py-10 text-center text-muted-foreground">
                <ShieldCheck className="h-8 w-8 opacity-50" />
                <p className="text-sm">Nenhum registro de consentimento ainda.</p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-border/70">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Data</TableHead>
                      <TableHead>Usuário</TableHead>
                      <TableHead>Analytics</TableHead>
                      <TableHead>Marketing</TableHead>
                      <TableHead>IP</TableHead>
                      <TableHead>Versão</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data!.rows.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="whitespace-nowrap tabular-nums text-muted-foreground">{fmtDateTime(r.created_at)}</TableCell>
                        <TableCell className="max-w-[220px] truncate">
                          {r.email ? (
                            <span className="text-foreground">{r.email}</span>
                          ) : (
                            <span className="text-muted-foreground" title={r.anon_id ?? ""}>anônimo · {(r.anon_id ?? "").slice(0, 8) || "—"}</span>
                          )}
                        </TableCell>
                        <TableCell>{yesNo(r.choices.analytics)}</TableCell>
                        <TableCell>{yesNo(r.choices.marketing)}</TableCell>
                        <TableCell className="tabular-nums text-muted-foreground">{r.ip ?? "—"}</TableCell>
                        <TableCell className="tabular-nums text-muted-foreground">v{r.policy_version}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            {/* Paginação */}
            {total > PAGE && (
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  Página {page + 1} de {Math.ceil(total / PAGE)}
                </span>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0}>
                    Anterior
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setPage((p) => p + 1)} disabled={(page + 1) * PAGE >= total}>
                    Próxima
                  </Button>
                </div>
              </div>
            )}

            <p className="text-xs text-muted-foreground">
              Registro de consentimento (LGPD): o quê, quando, versão da política, IP e navegador. Exporte em CSV para auditoria.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
