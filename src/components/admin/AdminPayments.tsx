import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type AdminPayment } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { CreditCard, TrendingUp, AlertCircle } from "lucide-react";

const brl = (v: number) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const STATUS_META: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  approved: { label: "Aprovado", variant: "default" },
  pending: { label: "Pendente", variant: "secondary" },
  in_process: { label: "Em análise", variant: "secondary" },
  rejected: { label: "Rejeitado", variant: "destructive" },
  cancelled: { label: "Cancelado", variant: "outline" },
  refunded: { label: "Estornado", variant: "destructive" },
};

function fmtWhen(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit",
    timeZone: "America/Campo_Grande",
  });
}

/** Pagamentos do Mercado Pago (payment_orders): resumo do mês + últimos 50. */
export function AdminPayments() {
  const [limit, setLimit] = useState(50);
  const { data, isLoading, isFetching } = useQuery({ queryKey: ["admin-payments", limit], queryFn: () => api.adminPayments({ limit }) });

  if (isLoading) return <Skeleton className="h-72 rounded-xl" />;

  const s = data?.summary;
  const payments: AdminPayment[] = data?.payments ?? [];
  const total = data?.total ?? 0;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground"><TrendingUp className="h-4 w-4 text-green-500" /> Receita no mês</div>
            <p className="mt-1 text-2xl font-bold text-foreground">{brl(Number(s?.revenue_month ?? 0))}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground"><CreditCard className="h-4 w-4 text-primary" /> Pagamentos aprovados (mês)</div>
            <p className="mt-1 text-2xl font-bold text-foreground">{Number(s?.approved_month ?? 0)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4 pb-3">
            <div className="flex items-center gap-2 text-xs text-muted-foreground"><AlertCircle className="h-4 w-4 text-amber-500" /> Pendentes/falhos (30d)</div>
            <p className="mt-1 text-2xl font-bold text-foreground">{Number(s?.pending_failed_30d ?? 0)}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <CreditCard className="h-4 w-4 text-primary" />
            Últimos pagamentos
          </CardTitle>
        </CardHeader>
        <CardContent>
          {payments.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Nenhum pagamento registrado ainda.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Cliente</TableHead>
                    <TableHead>Valor</TableHead>
                    <TableHead>Método</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Criado</TableHead>
                    <TableHead>Aprovado</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {payments.map((p) => {
                    const meta = STATUS_META[p.status] ?? { label: p.status, variant: "outline" as const };
                    return (
                      <TableRow key={p.id}>
                        <TableCell>
                          <div className="font-medium">{p.full_name || "—"}</div>
                          <div className="text-xs text-muted-foreground">{p.email}</div>
                        </TableCell>
                        <TableCell className="tabular-nums font-medium">{brl(Number(p.amount))}</TableCell>
                        <TableCell className="text-muted-foreground">{p.payment_method || "—"}</TableCell>
                        <TableCell><Badge variant={meta.variant}>{meta.label}</Badge></TableCell>
                        <TableCell className="tabular-nums text-muted-foreground">{fmtWhen(p.created_at)}</TableCell>
                        <TableCell className="tabular-nums text-muted-foreground">{fmtWhen(p.approved_at)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          {payments.length > 0 && (
            <div className="flex items-center justify-between pt-3 text-xs text-muted-foreground">
              <span>Exibindo {payments.length} de {total}</span>
              {payments.length < total && (
                <Button variant="outline" size="sm" onClick={() => setLimit((l) => l + 50)} disabled={isFetching}>
                  {isFetching ? "Carregando..." : "Carregar mais"}
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
