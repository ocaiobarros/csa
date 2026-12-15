import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, onAuthChange, getToken, type AuthUser, type Profile } from "@/lib/api";

interface AuthContextType {
  user: AuthUser | null;
  profile: Profile | null;
  isAdmin: boolean;
  loading: boolean;
  profileLoading: boolean;
  profileError: string | null;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  profile: null,
  isAdmin: false,
  loading: true,
  profileLoading: false,
  profileError: null,
  signOut: async () => {},
  refreshProfile: async () => {},
});

export const useAuth = () => useContext(AuthContext);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  // Carrega a sessão atual a partir do token (se houver).
  const loadSession = useCallback(async () => {
    if (!getToken()) {
      setUser(null);
      setProfile(null);
      setIsAdmin(false);
      setProfileError(null);
      setLoading(false);
      return;
    }
    setProfileLoading(true);
    setProfileError(null);
    try {
      const me = await api.me();
      setUser(me.user);
      setProfile(me.profile);
      setIsAdmin(me.is_admin);
    } catch (err) {
      // Token inválido/expirado (o cliente já limpa o token em 401).
      setUser(null);
      setProfile(null);
      setIsAdmin(false);
      const message = err instanceof Error ? err.message : "Não foi possível carregar seu perfil.";
      // 401 não é erro de perfil — é sessão ausente; não mostra tela de erro.
      setProfileError(getToken() ? message : null);
    } finally {
      setProfileLoading(false);
      setLoading(false);
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    await loadSession();
  }, [loadSession]);

  const signOut = useCallback(async () => {
    api.logout(); // dispara onAuthChange → recarrega estado vazio
  }, []);

  useEffect(() => {
    void loadSession();
    // Reage a login/logout (token alterado em qualquer parte do app).
    const unsub = onAuthChange(() => {
      setLoading(true);
      void loadSession();
    });
    return unsub;
  }, [loadSession]);

  return (
    <AuthContext.Provider
      value={{ user, profile, isAdmin, loading, profileLoading, profileError, signOut, refreshProfile }}
    >
      {children}
    </AuthContext.Provider>
  );
};
