// Adaptador da WhatsApp Cloud API (Graph API oficial da Meta). Coexiste com o
// Baileys: quando WHATSAPP_PROVIDER=cloud, os envios saem por aqui e as mensagens
// recebidas chegam pelo webhook (routes/whatsappCloud.ts). Ambos caem no MESMO
// processInbound do Baileys — a lógica de negócio é 100% compartilhada.
//
// Segredos SEMPRE no server.env (nunca em chat/URL):
//   WHATSAPP_PROVIDER=baileys|cloud
//   WHATSAPP_CLOUD_TOKEN            (token permanente do "Usuário do sistema")
//   WHATSAPP_CLOUD_PHONE_NUMBER_ID  (o do número registrado na Etapa 2)
//   WHATSAPP_CLOUD_VERIFY_TOKEN     (senha que você inventa; casa com o painel)
//   WHATSAPP_CLOUD_APP_SECRET       (App Secret do app; valida a assinatura)

import { logSystem } from "../lib/syslog";
import { podeEnviarModelo } from "../lib/limiteMeta";

const GRAPH = "https://graph.facebook.com/v21.0";

export interface CloudConfig {
  token: string;
  phoneNumberId: string;
  verifyToken: string;
  appSecret: string;
}

export function cloudConfig(): CloudConfig {
  return {
    token: process.env.WHATSAPP_CLOUD_TOKEN || "",
    phoneNumberId: process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID || "",
    verifyToken: process.env.WHATSAPP_CLOUD_VERIFY_TOKEN || "",
    appSecret: process.env.WHATSAPP_CLOUD_APP_SECRET || "",
  };
}

export function isCloudProvider(): boolean {
  return (process.env.WHATSAPP_PROVIDER || "baileys").toLowerCase() === "cloud";
}

// E.164 só com dígitos (a Graph API aceita assim). Ex.: "+55 67 9..." -> "5567...".
function toDigits(phone: string): string {
  return phone.replace(/\D/g, "");
}

async function graphPost(path: string, body: unknown): Promise<Response> {
  const { token } = cloudConfig();
  return fetch(`${GRAPH}/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// Envia texto e informa se a falha foi por JANELA de 24h fechada (aí só template
// pode iniciar a conversa). Base do envio session-aware dos lembretes.
export async function sendTextCloudEx(phone: string, text: string): Promise<{ ok: boolean; windowClosed: boolean }> {
  const { phoneNumberId, token } = cloudConfig();
  if (!token || !phoneNumberId) {
    await logSystem("whatsapp-cloud", "warn", "Envio abortado: falta WHATSAPP_CLOUD_TOKEN/PHONE_NUMBER_ID", {});
    return { ok: false, windowClosed: false };
  }
  try {
    const res = await graphPost(`${phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: toDigits(phone),
      type: "text",
      text: { preview_url: false, body: text },
    });
    if (res.ok) return { ok: true, windowClosed: false };
    const body = (await res.json().catch(() => null)) as { error?: { code?: number } } | null;
    const code = body?.error?.code;
    // 131047/131051/131026: fora da janela de 24h — só um template pode iniciar.
    const windowClosed = code === 131047 || code === 131051 || code === 131026;
    if (!windowClosed) await logSystem("whatsapp-cloud", "warn", "Falha no envio de texto", { code });
    return { ok: false, windowClosed };
  } catch (e) {
    await logSystem("whatsapp-cloud", "error", "Erro de rede no envio de texto", { error: (e as Error).message });
    return { ok: false, windowClosed: false };
  }
}

// Texto simples (mensagem de sessão, dentro da janela de 24h). Wrapper booleano.
export async function sendTextCloud(phone: string, text: string): Promise<boolean> {
  return (await sendTextCloudEx(phone, text)).ok;
}

// Envia um template APROVADO (para iniciar conversa fora da janela de 24h).
export async function sendTemplateCloud(phone: string, name: string, lang: string, bodyParams: string[]): Promise<boolean> {
  const { phoneNumberId, token } = cloudConfig();
  if (!token || !phoneNumberId) return false;
  if (!(await podeEnviarModelo(name, toDigits(phone)))) return false; // trava de gasto (lib/limiteMeta.ts)
  try {
    const res = await graphPost(`${phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: toDigits(phone),
      type: "template",
      template: {
        name,
        language: { code: lang },
        components: bodyParams.length
          ? [{ type: "body", parameters: bodyParams.map((t) => ({ type: "text", text: t })) }]
          : [],
      },
    });
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      await logSystem("whatsapp-cloud", "warn", "Falha no envio de template", { name, status: res.status, err: err.slice(0, 300) });
      return false;
    }
    return true;
  } catch (e) {
    await logSystem("whatsapp-cloud", "error", "Erro no envio de template", { error: (e as Error).message });
    return false;
  }
}

// Lembrete "session-aware": tenta texto livre (grátis, dentro da janela de 24h);
// se a janela fechou, cai no modelo aprovado da Meta (WHATSAPP_TEMPLATE_LEMBRETE; sem ele, não envia).
export async function sendReminderCloud(phone: string, fullName: string, message: string): Promise<boolean> {
  const r = await sendTextCloudEx(phone, message);
  if (r.ok) return true;
  if (!r.windowClosed) return false;
  const first = (fullName || "").trim().split(/\s+/)[0] || "por aqui";
  // Parâmetro de template não aceita quebras de linha; normaliza e limita.
  const body = message.replace(/\s+/g, " ").trim().slice(0, 300);
  const modelo = process.env.WHATSAPP_TEMPLATE_LEMBRETE?.trim();
  return modelo ? sendTemplateCloud(phone, modelo, "pt_BR", [first, body]) : false;
}

// Envia imagem (relatório gráfico): faz upload da mídia e manda com legenda.
export async function sendImageCloud(phone: string, png: Buffer, caption: string): Promise<boolean> {
  const { phoneNumberId, token } = cloudConfig();
  if (!token || !phoneNumberId) return false;
  try {
    // 1) upload da mídia -> media id
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("file", new Blob([new Uint8Array(png)], { type: "image/png" }), "relatorio.png");
    const up = await fetch(`${GRAPH}/${phoneNumberId}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    if (!up.ok) {
      const err = await up.text().catch(() => "");
      await logSystem("whatsapp-cloud", "warn", "Falha no upload de imagem", { status: up.status, err: err.slice(0, 300) });
      return false;
    }
    const { id: mediaId } = (await up.json()) as { id: string };
    // 2) envia a imagem já hospedada
    const res = await graphPost(`${phoneNumberId}/messages`, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: toDigits(phone),
      type: "image",
      image: { id: mediaId, caption },
    });
    if (!res.ok) {
      const err = await res.text().catch(() => "");
      await logSystem("whatsapp-cloud", "warn", "Falha no envio de imagem", { status: res.status, err: err.slice(0, 300) });
      return false;
    }
    return true;
  } catch (e) {
    await logSystem("whatsapp-cloud", "error", "Erro no envio de imagem", { error: (e as Error).message });
    return false;
  }
}

// Baixa mídia recebida (áudio/imagem/documento) a partir do media id: primeiro
// resolve a URL temporária, depois baixa os bytes (ambos exigem o token).
export async function downloadCloudMedia(mediaId: string): Promise<{ bytes: Buffer; mime: string } | null> {
  const { token } = cloudConfig();
  try {
    const meta = await fetch(`${GRAPH}/${mediaId}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!meta.ok) return null;
    const { url, mime_type } = (await meta.json()) as { url: string; mime_type: string };
    const bin = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!bin.ok) return null;
    const buf = Buffer.from(await bin.arrayBuffer());
    return { bytes: buf, mime: mime_type || "application/octet-stream" };
  } catch {
    return null;
  }
}
