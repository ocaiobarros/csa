// Plausible Analytics — privacy-first, SEM cookies de rastreamento.
// Carregado APENAS com consentimento de "analytics" (ver lib/consent). Usa o
// script MANUAL: nada é enviado a menos que a gente chame trackPageview(), então
// o consentimento é respeitado de verdade (se revogar, paramos de disparar).
//
// Config por env (opcional):
//   VITE_PLAUSIBLE_DOMAIN  (default: )
//   VITE_PLAUSIBLE_SRC     (default: cloud plausible.io; troque se auto-hospedar)

declare global {
  interface Window {
    plausible?: ((event: string, opts?: Record<string, unknown>) => void) & { q?: unknown[] };
  }
}

const DOMAIN = (import.meta.env.VITE_PLAUSIBLE_DOMAIN as string | undefined) || "";
const SRC = (import.meta.env.VITE_PLAUSIBLE_SRC as string | undefined) || "";

let injected = false;

/** Injeta o script do Plausible uma única vez. Chame só com consentimento. */
export function ensurePlausible(): void {
  if (injected || typeof document === "undefined") return;
  injected = true;
  // Fila para chamadas feitas antes do script terminar de carregar.
  window.plausible =
    window.plausible ||
    function (...args: unknown[]) {
      (window.plausible!.q = window.plausible!.q || []).push(args);
    };
  const s = document.createElement("script");
  s.defer = true;
  s.setAttribute("data-domain", DOMAIN);
  s.src = SRC;
  document.head.appendChild(s);
}

/** Registra um pageview (só o que dispararmos, por ser o script manual). */
export function trackPageview(): void {
  window.plausible?.("pageview");
}

/**
 * Dispara um evento custom no Plausible (ex.: "whatsapp_cta_clicked").
 *
 * Só tem efeito se o Plausible foi carregado — o que ocorre APENAS com consentimento
 * de "analytics" (ver components/Analytics.tsx + lib/consent). Sem consentimento,
 * `window.plausible` é undefined e a chamada vira no-op (LGPD respeitada).
 *
 * NUNCA passe PII em `props` (e-mail, telefone, id de usuário, valores financeiros):
 * use rótulos genéricos como { source: "payment_success" }.
 */
export function trackEvent(
  name: string,
  props?: Record<string, string | number | boolean>,
): void {
  window.plausible?.(name, props ? { props } : undefined);
}

/**
 * Como trackEvent, mas dispara no MÁXIMO uma vez por sessão para uma dada chave —
 * evita inflar contagens de eventos de "exibição" (ex.: whatsapp_onboarding_shown)
 * quando o componente remonta ou o usuário revisita a página. Se sessionStorage
 * estiver indisponível, dispara normalmente (sem dedupe).
 */
export function trackEventOncePerSession(
  name: string,
  props: Record<string, string | number | boolean> | undefined,
  dedupeKey: string,
): void {
  try {
    const k = `tm_evt_${dedupeKey}`;
    if (sessionStorage.getItem(k)) return;
    sessionStorage.setItem(k, "1");
  } catch {
    /* sessionStorage indisponível — segue e dispara mesmo assim */
  }
  trackEvent(name, props);
}
