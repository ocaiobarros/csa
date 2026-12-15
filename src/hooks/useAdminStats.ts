import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

interface SubscriptionStats {
  active_count: number;
  paying_count?: number;   // TM-021: ativos NÃO-cortesia (base do MRR contratado)
  courtesy_count?: number; // ativos cortesia/manual sem pagamento
  trial_count: number;
  past_due_count: number;
  inactive_count: number;
  total_users: number;
}

interface ChurnStats {
  churned_30d: number;
  past_due_30d: number;
}

interface SystemHealth {
  service_name: string;
  last_ping: string;
  online?: boolean;
  metadata: Record<string, unknown>;
}

export interface AdminStats {
  subscription_stats: SubscriptionStats;
  churn_stats: ChurnStats;
  system_health: SystemHealth[];
}

export function useAdminStats() {
  return useQuery<AdminStats>({
    queryKey: ["admin-stats"],
    queryFn: () => api.adminStats<AdminStats>(),
    refetchInterval: 30000,
  });
}
