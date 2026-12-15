// Fase 3 — métricas do dashboard calculadas NO SERVIDOR (nada de soma no cliente).
// Recebe o período (from/to) e busca /api/dashboard. React Query cuida do cache.
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { api, type DashboardData } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";

function iso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function useDashboard(from?: Date, to?: Date, accountId?: string) {
  const { user } = useAuth();
  const f = from ? iso(from) : undefined;
  const t = to ? iso(to) : undefined;
  return useQuery<DashboardData>({
    queryKey: ["dashboard", f ?? "all", t ?? "all", accountId ?? "all"],
    queryFn: () => api.dashboard(f, t, accountId),
    enabled: !!user,
    placeholderData: keepPreviousData,
  });
}
