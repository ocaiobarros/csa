// Configuração central. Lê apenas de variáveis de ambiente (12-factor).
// Falha cedo e com mensagem clara quando um segredo obrigatório falta.

function req(name: string): string {
  const v = process.env[name];
  if (!v || v.trim() === "") {
    throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  }
  return v.trim();
}

function opt(name: string, fallback = ""): string {
  const v = process.env[name];
  return v && v.trim() !== "" ? v.trim() : fallback;
}

function bool(name: string, fallback = false): boolean {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());
}

function int(name: string, fallback: number): number {
  const v = process.env[name];
  if (!v) return fallback;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  env: opt("NODE_ENV", "production"),
  host: opt("HOST", "127.0.0.1"),
  port: int("PORT", 8080),

  // Banco
  databaseUrl: req("DATABASE_URL"),

  // Auth
  jwtSecret: req("JWT_SECRET"),
  jwtExpiresIn: opt("JWT_EXPIRES_IN", "7d"),

  // Segredo compartilhado para endpoints internos (workers acionados por systemd timers)
  cronSecret: req("CRON_SECRET"),

  // Chave do bot WhatsApp (dispatch/ingest autenticado)
  botApiKey: opt("BOT_API_KEY", ""),

  // Endpoints de BENCHMARK (ingresso HTTP sintético). OFF em produção (§83/§84):
  // só habilitados quando BENCH_ENABLED=1 numa instância isolada de teste.
  benchEnabled: opt("BENCH_ENABLED", "") === "1",

  // Fuso do produto (Campo Grande/MS, UTC-4) — usado nos relatórios
  tzOffsetHours: int("TZ_OFFSET_HOURS", -4),

  // URL pública (usada para montar notification_url do Mercado Pago)
  publicUrl: opt("PUBLIC_URL", ""),

  // Integração Google Agenda (OAuth). Vazio = integração "não configurada" (a UI
  // mostra o passo a passo). O redirect_uri é <publicUrl>/api/integrations/google/callback.
  google: {
    clientId: opt("GOOGLE_CLIENT_ID", ""),
    clientSecret: opt("GOOGLE_CLIENT_SECRET", ""),
  },

  // Telefone do operador (E.164) que recebe alertas de saúde do sistema
  // (WhatsApp caiu/voltou, resumo diário de falhas). Vazio = alertas só no log.
  operatorPhone: opt("OPERATOR_PHONE", ""),

  // Mercado Pago
  mp: {
    accessToken: opt("MERCADOPAGO_ACCESS_TOKEN", ""),
    webhookSecret: opt("MERCADOPAGO_WEBHOOK_SECRET", ""),
    subscriptionPrice: Number(opt("SUBSCRIPTION_PRICE", "9.99")),
  },

  // Camada de IA (plugin opcional — sistema funciona sem ela, via regex).
  // 2 provedores, ambos no formato chat/completions: Gemini e
  // um alternativo. As CHAVES ficam sempre no env (uma por provedor); o /admin só
  // liga/desliga, escolhe o provedor e o modelo. STT (áudio) é desacoplado do
  // chat: sempre via Gemini nativo (aceita OGG/Opus do WhatsApp).
  ai: {
    enabled: bool("AI_ENABLED", false), // default do sistema; o setting do /admin sobrepõe

    // Gemini (mantém as envs antigas AI_API_KEY/AI_BASE_URL/AI_MODEL por compat).
    geminiKey: opt("AI_API_KEY", ""),
    geminiBaseUrl: opt("AI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta/openai"),
    geminiModel: opt("AI_MODEL", "gemini-flash-lite-latest"),
    // STT: o "-lite" e os aliases "-latest" retornam 500 em áudio nesta conta;
    // gemini-3.5-flash transcreve de forma estável via generateContent.
    sttModel: opt("AI_STT_MODEL", "gemini-3.5-flash"),

    // Provedor alternativo (formato chat/completions nativo).
    altKey: opt("AI_ALT_KEY", ""),
    altBaseUrl: opt("AI_ALT_BASE_URL", "https://api.openai.com/v1"),
    altModel: opt("AI_ALT_MODEL", ""),
  },

  // Documentos (arquivos do usuário em disco)
  documents: {
    dir: opt("DOCUMENTS_DIR", "/var/lib/csa-infra/documents"),
  },

  // WhatsApp (Baileys, embutido)
  whatsapp: {
    enabled: bool("WHATSAPP_ENABLED", false),
    // Diretório onde a sessão do WhatsApp (credenciais multi-device) é persistida
    authDir: opt("WHATSAPP_AUTH_DIR", "/var/lib/csa-infra/whatsapp"),
  },
} as const;

export type AppConfig = typeof config;
