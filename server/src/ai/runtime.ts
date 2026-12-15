// Resolve a configuração de IA em runtime: junta as CHAVES (env, uma por provedor)
// com o setting editável no /admin (ligado / provedor / modelo). Tem cache curto
// porque o roteador chama a IA várias vezes por mensagem — sem cache seria um
// SELECT por chamada no caminho quente.
//
// 2 provedores, ambos no formato chat/completions: Gemini e um alternativo.

import { getSetting, setSetting } from "../lib/settings";
import { config } from "../config";

export type AiProvider = "gemini" | "alternativa";

export interface AiRuntime {
  enabled: boolean;
  provider: AiProvider;
  model: string;
  apiKey: string;  // chave do provedor ativo (vazia se não configurado)
  baseUrl: string; // endpoint chat/completions do provedor
}

interface AiSetting { enabled?: boolean; provider?: AiProvider; model?: string }
// Chaves salvas pelo /admin (têm prioridade sobre o env). Guardadas em
// app_settings["ai_keys"]. Env continua como fallback/default.
export interface AiKeys { gemini?: string; alternativa?: string }
export type KeySource = "painel" | "env" | null;

// Normaliza qualquer valor guardado para um provedor válido (default: gemini).
function normProvider(p: unknown): AiProvider {
  return p === "alternativa" ? "alternativa" : "gemini";
}
function envKeyFor(p: AiProvider): string {
  return p === "alternativa" ? config.ai.altKey : config.ai.geminiKey;
}
function defaultModelFor(p: AiProvider): string {
  return p === "alternativa" ? config.ai.altModel : config.ai.geminiModel;
}
function baseUrlFor(p: AiProvider): string {
  return p === "alternativa" ? config.ai.altBaseUrl : config.ai.geminiBaseUrl;
}

async function storedKeys(): Promise<AiKeys> {
  return (await getSetting<AiKeys>("ai_keys").catch(() => null)) ?? {};
}
function pickStored(keys: AiKeys, p: AiProvider): string {
  return (p === "alternativa" ? keys.alternativa : keys.gemini)?.trim() || "";
}

// Chave efetiva do provedor: a salva no painel tem prioridade; senão, a do env.
export async function resolveKey(p: AiProvider): Promise<string> {
  return pickStored(await storedKeys(), p) || envKeyFor(p);
}
// STT usa sempre o Gemini — atalho para resolver a chave dele (painel → env).
export async function resolveGeminiKey(): Promise<string> {
  return resolveKey("gemini");
}
async function keySource(p: AiProvider): Promise<KeySource> {
  if (pickStored(await storedKeys(), p)) return "painel";
  if (envKeyFor(p)) return "env";
  return null;
}

export async function providerConfigured(p: AiProvider): Promise<boolean> {
  return !!(await resolveKey(p));
}

// invalid=true só quando o provedor rejeita a credencial (401/403). Timeout,
// 429 e erro de conexão NÃO marcam invalid — a chave pode estar correta.
export interface KeyTestResult { ok: boolean; error?: string; models?: number; invalid?: boolean }

// Valida uma chave fazendo uma chamada real e barata ao provedor (GET /models,
// não consome tokens). rawKey testa a chave colada (antes de salvar); vazio testa
// a chave ativa (painel → env). Nunca loga/retorna o valor da chave.
export async function testProviderKey(p: AiProvider, rawKey?: string): Promise<KeyTestResult> {
  const key = rawKey?.trim() || (await resolveKey(p));
  if (!key) return { ok: false, error: "Nenhuma chave para testar. Cole a chave ou configure o env." };
  const url = `${baseUrlFor(p).replace(/\/$/, "")}/models`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: ctrl.signal });
    if (res.ok) {
      let models: number | undefined;
      try {
        const j = (await res.json()) as { data?: unknown[] };
        if (Array.isArray(j.data)) models = j.data.length;
      } catch { /* corpo não-JSON: tudo bem, 2xx já valida a chave */ }
      return { ok: true, models };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, invalid: true, error: "Chave inválida ou sem permissão (401/403)." };
    if (res.status === 429) return { ok: false, error: "Sem crédito ou limite atingido (429)." };
    return { ok: false, error: `O provedor respondeu ${res.status}.` };
  } catch (e) {
    const aborted = e instanceof Error && e.name === "AbortError";
    return { ok: false, error: aborted ? "Tempo esgotado ao conectar no provedor." : "Não consegui conectar ao provedor." };
  } finally {
    clearTimeout(timer);
  }
}

let cache: { at: number; val: AiRuntime } | null = null;
const TTL_MS = 15_000;

export async function getAiRuntime(): Promise<AiRuntime> {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache.val;

  const s = (await getSetting<AiSetting>("ai_config").catch(() => null)) ?? {};
  const provider = normProvider(s.provider);
  const apiKey = await resolveKey(provider);
  // Só fica "ligado" se o provedor escolhido realmente tem chave (painel ou env).
  const enabled = (s.enabled ?? config.ai.enabled) && !!apiKey;
  const model = s.model?.trim() || defaultModelFor(provider);
  const val: AiRuntime = { enabled, provider, model, apiKey, baseUrl: baseUrlFor(provider) };
  cache = { at: now, val };
  return val;
}

export function invalidateAiRuntime(): void {
  cache = null;
}

// Estado para o /admin: config atual + quais provedores têm chave e de onde
// (painel ou env). NUNCA expõe o valor da chave — só se está configurada.
export async function aiConfigStatus() {
  const s = (await getSetting<AiSetting>("ai_config").catch(() => null)) ?? {};
  const provider = normProvider(s.provider);
  const [gemSrc, openSrc] = await Promise.all([keySource("gemini"), keySource("alternativa")]);
  return {
    enabled: s.enabled ?? config.ai.enabled,
    provider,
    model: s.model?.trim() || defaultModelFor(provider),
    providers: {
      gemini: { configured: gemSrc !== null, source: gemSrc, default_model: config.ai.geminiModel },
      alternativa: { configured: openSrc !== null, source: openSrc, default_model: config.ai.altModel },
    },
    // STT (áudio) é sempre via Gemini nativo, independentemente do provedor de chat.
    stt: { provider: "gemini", configured: gemSrc !== null },
  };
}

export async function setAiConfig(patch: AiSetting): Promise<void> {
  const cur = (await getSetting<AiSetting>("ai_config").catch(() => null)) ?? {};
  await setSetting("ai_config", { ...cur, ...patch });
  invalidateAiRuntime();
}

// Grava/atualiza chaves pelo /admin. Para cada provedor: string não-vazia define
// a chave; string vazia ("") LIMPA (volta a usar o env); undefined não mexe.
export async function setAiKeys(patch: AiKeys): Promise<void> {
  const next = await storedKeys();
  if (patch.gemini !== undefined) {
    const v = patch.gemini.trim();
    if (v) next.gemini = v; else delete next.gemini;
  }
  if (patch.alternativa !== undefined) {
    const v = patch.alternativa.trim();
    if (v) next.alternativa = v; else delete next.alternativa;
  }
  await setSetting("ai_keys", next);
  invalidateAiRuntime();
}
