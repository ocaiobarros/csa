// Configuração pública e centralizada do WhatsApp do bot CSA-Infra+ Money.
//
// O número é PÚBLICO (é o mesmo que aparece no perfil do bot e no link wa.me), então
// pode ter um default no código — NÃO é segredo. Sobrescrevível no build por
// `VITE_WHATSAPP_NUMBER` (ver .env.example / install.sh), seguindo o padrão dos demais
// `VITE_*`. Formato: só dígitos, internacional (DDI + DDD + número).
//
// Origem do número: número oficial do bot (WhatsApp Cloud API, verified_name
// "CSA-Infra+ Money"), display_phone_number +55 67 8146-2379 → 556781462379.
// ATENÇÃO: não é o WHATSAPP_CLOUD_PHONE_NUMBER_ID (aquele é um ID interno da Meta).

const RAW = (import.meta.env.VITE_WHATSAPP_NUMBER as string | undefined) ?? "";
const FALLBACK = "556781462379";

/** Número público do bot — só dígitos, formato internacional (DDI+DDD+número). */
export const WHATSAPP_NUMBER: string = RAW.replace(/\D/g, "") || FALLBACK;

/**
 * Mensagem inicial sugerida. NÃO é enviada automaticamente — só deixa o texto
 * pré-preenchido para o usuário apertar Enviar. Ajuda o bot a reconhecer o início
 * do onboarding.
 */
export const WHATSAPP_DEFAULT_MESSAGE =
  "Olá! 🧉 Acabei de criar minha conta no CSA-Infra+ Money.";

/**
 * Monta o deep link oficial do WhatsApp (wa.me) com mensagem opcional (URL-encoded).
 * No celular abre o app; no desktop abre o WhatsApp Web/app compatível — sempre na
 * conversa do número oficial. Passe "" para abrir sem texto pré-preenchido.
 */
export function whatsappUrl(message: string = WHATSAPP_DEFAULT_MESSAGE): string {
  const base = `https://wa.me/${WHATSAPP_NUMBER}`;
  const text = (message ?? "").trim();
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}
