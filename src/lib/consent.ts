// Consentimento de cookies (LGPD — Lei 13.709/2018).
// Guarda a escolha do usuário por categoria, com VERSÃO e TIMESTAMP, para servir
// de registro do consentimento (livre, informado, granular e revogável).
//
// Categorias:
//  - necessary: essenciais (login/sessão, segurança, preferências). Base legal:
//    legítimo interesse/execução do serviço — NÃO exigem consentimento e ficam
//    sempre ativas.
//  - analytics: medição de uso (opcional).
//  - marketing: anúncios/remarketing (opcional).
//
// Como usar para liberar um script no futuro:
//   if (hasConsent("analytics")) { /* carrega o gtag/etc. */ }
//   window.addEventListener("cookie-consent-change", () => { /* recarrega */ });

export type ConsentCategory = "necessary" | "analytics" | "marketing";
export type ConsentChoices = Record<ConsentCategory, boolean>;

export interface ConsentRecord {
  version: number;
  timestamp: string; // ISO 8601 — quando o consentimento foi registrado
  choices: ConsentChoices;
}

// Suba a versão quando a política/categorias mudarem: força novo consentimento.
export const CONSENT_VERSION = 1;
const STORAGE_KEY = "csa-infra-cookie-consent";

export const ALL_ACCEPTED: ConsentChoices = { necessary: true, analytics: true, marketing: true };
export const ONLY_NECESSARY: ConsentChoices = { necessary: true, analytics: false, marketing: false };

/** Registro atual, ou null se ainda não houve escolha (ou a política mudou). */
export function getConsent(): ConsentRecord | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const rec = JSON.parse(raw) as ConsentRecord;
    if (rec?.version !== CONSENT_VERSION || !rec.choices) return null;
    return rec;
  } catch {
    return null;
  }
}

/** Grava a escolha (necessary é sempre true) e avisa quem estiver ouvindo. */
export function saveConsent(choices: ConsentChoices): ConsentRecord {
  const rec: ConsentRecord = {
    version: CONSENT_VERSION,
    timestamp: new Date().toISOString(),
    choices: { ...choices, necessary: true },
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rec));
  } catch {
    /* storage indisponível (modo privado): mantém a escolha só na sessão atual */
  }
  window.dispatchEvent(new CustomEvent<ConsentRecord>("cookie-consent-change", { detail: rec }));
  return rec;
}

/** Uma categoria está liberada? (necessary sempre; demais só com consentimento.) */
export function hasConsent(category: ConsentCategory): boolean {
  if (category === "necessary") return true;
  return getConsent()?.choices[category] === true;
}

/** Reabre o painel de preferências (revogar/alterar a qualquer momento). */
export function openCookiePreferences(): void {
  window.dispatchEvent(new Event("cookie-consent-open"));
}

/**
 * Id anônimo e estável do navegador (não identifica a pessoa) — só correlaciona
 * as mudanças de consentimento do mesmo dispositivo na trilha de auditoria.
 */
export function getAnonId(): string {
  try {
    let id = localStorage.getItem("csa-infra-anon-id");
    if (!id) {
      id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem("csa-infra-anon-id", id);
    }
    return id;
  } catch {
    return "anon";
  }
}
