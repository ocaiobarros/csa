// Envio de WhatsApp "inteligente": antes de mandar, busca o wa_jid (@lid) do
// destinatário quando ele é um contato conhecido (perfil com wa_jid salvo) e
// passa esse JID ao sendWhatsApp. É onde está a sessão de cripto do aparelho —
// sem isso o envio cai em @s.whatsapp.net e o destinatário vê "Aguardando
// mensagem". Fonte ÚNICA desse padrão (usada por alertas de operador e teste).

import { one } from "../db";
import { phoneCandidates } from "./phone";
import { sendWhatsApp } from "../whatsapp/baileys";
import { isCloudProvider, sendTextCloud } from "../whatsapp/cloud";

export async function sendWhatsAppSmart(phone: string, text: string): Promise<boolean> {
  if (!phone) return false;
  // Provedor oficial (Cloud API): endereça só pelo número, sem wa_jid/@lid.
  if (isCloudProvider()) return sendTextCloud(phone, text);
  const row = await one<{ wa_jid: string | null }>(
    "SELECT wa_jid FROM public.profiles WHERE phone_number = ANY($1) LIMIT 1",
    [phoneCandidates(phone)],
  );
  return sendWhatsApp(phone, text, row?.wa_jid ?? null);
}
