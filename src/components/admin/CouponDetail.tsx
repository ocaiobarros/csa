import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ArrowLeft } from "lucide-react";
import { StatusBadge } from "./AdminCoupons";

const brl = (v: number) => (v ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const pct = (v: number | null) => (v == null ? "N/A" : `${(v * 100).toFixed(1)}%`);
const dt = (s?: string) => (s ? new Date(s).toLocaleDateString("pt-BR") : "—");

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function CouponDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const { data, isLoading } = useQuery({ queryKey: ["admin-coupon", id], queryFn: () => api.adminCoupon(id) });
  const { data: reds } = useQuery({ queryKey: ["admin-coupon-redemptions", id], queryFn: () => api.adminCouponRedemptions(id, 50, 0) });

  if (isLoading || !data) return <Skeleton className="h-96 rounded-xl" />;
  const c = data.coupon, m = data.metrics;

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft className="mr-1 h-4 w-4" /> Voltar aos cupons</Button>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center gap-3">
            <CardTitle className="font-mono text-lg">{c.code}</CardTitle>
            <StatusBadge status={c.effective_status ?? c.status} />
            <Badge variant="outline" className="border-0 bg-muted">{c.channel === "influencer" ? (c.influencer_name ?? "Influenciador") : "Campanha própria"}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">{c.name} · {c.benefit_amount} {c.benefit_unit === "month" ? "meses" : "dias"} grátis · {dt(c.activation_starts_at)} → {dt(c.activation_ends_at)}</p>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Kpi label="Ativações" value={String(m.activations)} hint={`hoje ${m.activations_today} · 7d ${m.activations_7d} · 30d ${m.activations_30d}`} />
            <Kpi label="Usuários únicos" value={String(m.unique_users)} />
            <Kpi label="Trials ativos" value={String(m.trials_active)} hint={`${m.trials_ended} encerrados`} />
            <Kpi label="Conversão paga" value={pct(m.conversion_rate)} hint={`${m.conversion_numerator}/${m.conversion_denominator}`} />
            <Kpi label="Pagantes" value={String(m.paid_conversions)} />
            <Kpi label="Receita bruta" value={brl(m.gross_revenue)} hint="pagamentos aprovados (MP)" />
            <Kpi label="Receita líquida" value={brl(m.net_revenue)} hint="realizada (approved)" />
            <Kpi label="Refunds / Chargebacks" value={`${brl(m.refunds)} / ${brl(m.chargebacks)}`} />
          </div>

          <div>
            <p className="mb-2 text-sm font-medium">Ativações recentes</p>
            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Data</TableHead><TableHead>Benefício até</TableHead><TableHead>Estado</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {(reds?.rows ?? []).map((r) => (
                    <TableRow key={r.id}>
                      <TableCell>{new Date(r.activated_at).toLocaleString("pt-BR")}</TableCell>
                      <TableCell>{dt(r.benefit_ends_at)}</TableCell>
                      <TableCell>{r.converted ? <Badge className="border-0 bg-emerald-500/15 text-emerald-600">Pagante</Badge> : r.trial_active ? <Badge variant="outline">Trial ativo</Badge> : <Badge variant="outline" className="text-muted-foreground">Trial encerrado</Badge>}</TableCell>
                    </TableRow>
                  ))}
                  {(reds?.rows?.length ?? 0) === 0 && <TableRow><TableCell colSpan={3} className="py-6 text-center text-sm text-muted-foreground">Sem ativações ainda.</TableCell></TableRow>}
                </TableBody>
              </Table>
            </div>
            {(reds?.total ?? 0) > (reds?.rows?.length ?? 0) && <p className="mt-2 text-xs text-muted-foreground">Mostrando {reds?.rows?.length} de {reds?.total}.</p>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
