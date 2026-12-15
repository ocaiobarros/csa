import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { hasConsent } from "@/lib/consent";
import { ensurePlausible, trackPageview } from "@/lib/analytics";

/**
 * Carrega o Plausible e registra pageviews — SOMENTE com consentimento de
 * "analytics". Reage à mudança de consentimento: se o usuário autorizar depois,
 * começa a rastrear a partir da página atual; se revogar, para de disparar.
 */
export function Analytics() {
  const loc = useLocation();

  // Um pageview por rota (SPA), só se autorizado.
  useEffect(() => {
    if (hasConsent("analytics")) {
      ensurePlausible();
      trackPageview();
    }
  }, [loc.pathname, loc.search]);

  // Consentimento concedido/alterado durante a sessão.
  useEffect(() => {
    const onChange = () => {
      if (hasConsent("analytics")) {
        ensurePlausible();
        trackPageview();
      }
    };
    window.addEventListener("cookie-consent-change", onChange);
    return () => window.removeEventListener("cookie-consent-change", onChange);
  }, []);

  return null;
}
