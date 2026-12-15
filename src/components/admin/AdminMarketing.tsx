import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AdminCoupons } from "./AdminCoupons";
import { AdminInfluencers } from "./AdminInfluencers";

function Kpi({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold tabular-nums text-primary">{value}</p>
    </div>
  );
}

export function AdminMarketing() {
  const { data } = useQuery({ queryKey: ["admin-marketing-overview"], queryFn: () => api.adminMarketingOverview() });
  const k = data?.kpis;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label="Cupons ativos" value={k?.active_coupons ?? 0} />
        <Kpi label="Ativações (total)" value={k?.total_redemptions ?? 0} />
        <Kpi label="Trials ativos" value={k?.trials_active ?? 0} />
        <Kpi label="Influenciadores ativos" value={k?.active_influencers ?? 0} />
      </div>
      {(data?.anomalies?.length ?? 0) > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-400">
          ⚠️ {data!.anomalies.length} padrão(ões) de ativação incomum detectado(s) para revisão manual.
        </div>
      )}
      <Tabs defaultValue="coupons" className="space-y-4">
        <TabsList>
          <TabsTrigger value="coupons">Cupons</TabsTrigger>
          <TabsTrigger value="influencers">Influenciadores</TabsTrigger>
        </TabsList>
        <TabsContent value="coupons" className="mt-0"><AdminCoupons /></TabsContent>
        <TabsContent value="influencers" className="mt-0"><AdminInfluencers /></TabsContent>
      </Tabs>
    </div>
  );
}
