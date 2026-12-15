// Cliente do Google Agenda: OAuth (consentimento, troca de código, refresh) + API de
// eventos (criar/atualizar/apagar). Push app → Google. Sem credencial (GOOGLE_CLIENT_ID/
// SECRET) a integração fica "não configurada" e nada disto é chamado.
import { config } from "../config";
import { query, one } from "../db";

const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const REVOKE = "https://oauth2.googleapis.com/revoke";
const USERINFO = "https://www.googleapis.com/oauth2/v3/userinfo";
const CAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const SCOPES = "openid email https://www.googleapis.com/auth/calendar.events";

export function googleConfigured(): boolean {
  return !!(config.google.clientId && config.google.clientSecret && config.publicUrl);
}
export function redirectUri(): string {
  return `${config.publicUrl.replace(/\/$/, "")}/api/integrations/google/callback`;
}
export function consentUrl(state: string): string {
  const p = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPES,
    access_type: "offline", // devolve refresh_token
    prompt: "consent",       // garante o refresh_token
    include_granted_scopes: "true",
    state,
  });
  return `${AUTH}?${p.toString()}`;
}

async function tokenReq(body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(TOKEN, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() });
  if (!res.ok) throw new Error(`google token ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<Record<string, unknown>>;
}
export async function exchangeCode(code: string): Promise<Record<string, unknown>> {
  return tokenReq({ code, client_id: config.google.clientId, client_secret: config.google.clientSecret, redirect_uri: redirectUri(), grant_type: "authorization_code" });
}
export async function getUserEmail(accessToken: string): Promise<string | null> {
  const res = await fetch(USERINFO, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) return null;
  const j = (await res.json()) as { email?: string };
  return j.email ?? null;
}

/** access_token válido (renova pelo refresh_token se expirou). null = não conectado. */
export async function getAccessToken(userId: string): Promise<string | null> {
  const row = await one<{ refresh_token: string; access_token: string | null; token_expiry: string | null }>(
    "SELECT refresh_token, access_token, token_expiry FROM public.google_integration WHERE user_id=$1", [userId]);
  if (!row) return null;
  if (row.access_token && row.token_expiry && new Date(row.token_expiry).getTime() > Date.now() + 60_000) return row.access_token;
  const t = await tokenReq({ refresh_token: row.refresh_token, client_id: config.google.clientId, client_secret: config.google.clientSecret, grant_type: "refresh_token" });
  const expiry = new Date(Date.now() + (Number(t.expires_in) || 3500) * 1000).toISOString();
  await query("UPDATE public.google_integration SET access_token=$2, token_expiry=$3 WHERE user_id=$1", [userId, t.access_token as string, expiry]);
  return t.access_token as string;
}

export async function revokeToken(refreshToken: string): Promise<void> {
  await fetch(`${REVOKE}?token=${encodeURIComponent(refreshToken)}`, { method: "POST" }).catch(() => {});
}

export interface CalEvent {
  summary: string;
  description?: string;
  start: { date?: string; dateTime?: string; timeZone?: string };
  end: { date?: string; dateTime?: string; timeZone?: string };
}

/** Cria (eventId=null) ou atualiza um evento; devolve o id do evento no Google. Se o
 *  evento sumiu no Google (404), recria. */
export async function upsertEvent(accessToken: string, eventId: string | null, ev: CalEvent): Promise<string | null> {
  const url = eventId ? `${CAL}/${eventId}` : CAL;
  const res = await fetch(url, { method: eventId ? "PATCH" : "POST", headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, body: JSON.stringify(ev) });
  if (res.status === 404 && eventId) return upsertEvent(accessToken, null, ev);
  if (!res.ok) throw new Error(`google event ${res.status}: ${(await res.text()).slice(0, 160)}`);
  const j = (await res.json()) as { id?: string };
  return j.id ?? null;
}
export async function deleteEvent(accessToken: string, eventId: string): Promise<void> {
  await fetch(`${CAL}/${eventId}`, { method: "DELETE", headers: { Authorization: `Bearer ${accessToken}` } }).catch(() => {});
}

export interface GoogleEvent {
  id: string;
  status?: string;             // 'confirmed' | 'cancelled' | ...
  summary?: string;
  description?: string;
  start?: { date?: string; dateTime?: string; timeZone?: string };
  end?: { date?: string; dateTime?: string; timeZone?: string };
}

/** Lista eventos do calendário primário na janela [timeMin, timeMax] (RFC3339). Expande
 *  recorrências (singleEvents) e pagina. Usado no PULL Google → app. */
export async function listEvents(accessToken: string, timeMin: string, timeMax: string): Promise<GoogleEvent[]> {
  const out: GoogleEvent[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < 10; i++) { // teto de páginas (segurança)
    const p = new URLSearchParams({
      timeMin, timeMax, singleEvents: "true", orderBy: "startTime", maxResults: "250", showDeleted: "false",
    });
    if (pageToken) p.set("pageToken", pageToken);
    const res = await fetch(`${CAL}?${p.toString()}`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!res.ok) throw new Error(`google list ${res.status}: ${(await res.text()).slice(0, 160)}`);
    const j = (await res.json()) as { items?: GoogleEvent[]; nextPageToken?: string };
    for (const ev of j.items ?? []) if (ev.id) out.push(ev);
    if (!j.nextPageToken) break;
    pageToken = j.nextPageToken;
  }
  return out;
}
