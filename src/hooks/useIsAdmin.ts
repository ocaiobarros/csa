import { useAuth } from "@/contexts/AuthContext";

// O papel de admin já vem resolvido do /api/auth/me (via AuthContext).
export function useIsAdmin() {
  const { isAdmin, loading, profileLoading } = useAuth();
  return { isAdmin, loading: loading || profileLoading };
}
