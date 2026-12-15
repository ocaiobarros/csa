import { ReactNode, useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { AlertTriangle, LogOut, RefreshCw } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { LoadingScreen } from "@/components/LoadingScreen";
import { Button } from "@/components/ui/button";

const AUTH_REDIRECT_TIMEOUT_MS = 3000;

interface ProtectedRouteProps {
  children: ReactNode;
  /** Só admin acessa (usuário comum é mandado ao painel dele). */
  adminOnly?: boolean;
  /** Tela de usuário: admin NÃO acessa (é mandado para a administração). */
  userOnly?: boolean;
}

export function ProtectedRoute({ children, adminOnly, userOnly }: ProtectedRouteProps) {
  const { user, isAdmin, loading, profile, profileLoading, profileError, refreshProfile, signOut } = useAuth();
  const [authTimedOut, setAuthTimedOut] = useState(false);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (!loading) {
      setAuthTimedOut(false);
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setAuthTimedOut(true);
    }, AUTH_REDIRECT_TIMEOUT_MS);

    return () => window.clearTimeout(timeoutId);
  }, [loading]);

  if (loading && !authTimedOut) {
    return <LoadingScreen />;
  }

  if (!user || authTimedOut) {
    return <Navigate to="/login" replace />;
  }

  if (profileError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background px-4">
        <div className="w-full max-w-md border rounded-lg bg-card p-6 shadow-sm">
          <div className="flex items-start gap-3">
            <div className="rounded-md bg-destructive/10 p-2 text-destructive">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="space-y-2">
              <h1 className="font-display text-xl font-bold text-foreground">Não foi possível carregar seu perfil</h1>
              <p className="text-sm text-muted-foreground">{profileError}</p>
            </div>
          </div>

          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            <Button
              onClick={async () => {
                setRetrying(true);
                try {
                  await refreshProfile();
                } finally {
                  setRetrying(false);
                }
              }}
              disabled={retrying || profileLoading}
              className="flex-1"
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              {retrying || profileLoading ? "Tentando..." : "Tentar novamente"}
            </Button>
            <Button onClick={signOut} variant="outline" className="flex-1">
              <LogOut className="mr-2 h-4 w-4" />
              Sair
            </Button>
          </div>
        </div>
      </div>
    );
  }

  if (profileLoading && !profile) {
    return <LoadingScreen />;
  }

  // Separação de mundos: o admin só administra; o usuário só usa o app.
  if (adminOnly && !isAdmin) {
    return <Navigate to="/dashboard" replace />;
  }
  if (userOnly && isAdmin) {
    return <Navigate to="/admin" replace />;
  }

  return <>{children}</>;
}