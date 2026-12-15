// Ponte WhatsApp via Baileys (WhatsApp Web multi-device), EMBUTIDA no serviço.
// Substitui a Evolution API: mesma biblioteca por baixo, sem serviço/Docker extra.
//
// Tudo aqui é OPCIONAL: só liga quando WHATSAPP_ENABLED=true. O import é
// dinâmico (Baileys é ESM e optionalDependency) — se não estiver instalado,
// o serviço sobe normalmente sem WhatsApp.

import { mkdirSync, rmSync } from "node:fs";
import QRCode from "qrcode";
import { config } from "../config";
import { logger } from "../logger";
import { processInbound } from "./router";
import { isCloudProvider, sendTextCloud } from "./cloud";
import { phoneCandidates } from "../lib/phone";
import { handleIncomingMedia } from "./media";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sock: any = null;
let latestQrDataUrl: string | null = null;
let connected = false;
let reconnecting = false;
let retries = 0;

// Imprime o QR como ASCII direto no stdout (→ journalctl -u csa-infra-api -f).
// Vai fora do logger de propósito: o pino serializaria o bloco inteiro em uma
// única linha JSON com \n escapados, e o QR ficaria impossível de escanear.
async function printQrToTerminal(qr: string): Promise<void> {
  try {
    // qrcode-terminal é CJS e optionalDependency — resolve em runtime.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-var-requires
    const qrTerminal = require("qrcode-terminal") as { generate: (t: string, o: { small: boolean }, cb: (a: string) => void) => void };
    await new Promise<void>((resolve) => {
      qrTerminal.generate(qr, { small: true }, (ascii: string) => {
        process.stdout.write(
          "\n===== WhatsApp: escaneie o QR abaixo =====\n" +
            "WhatsApp no celular → Aparelhos conectados → Conectar um aparelho\n\n" +
            ascii +
            "\n(o QR expira em ~20s; um novo é gerado automaticamente)\n" +
            "Também disponível como imagem na página /admin\n\n",
        );
        resolve();
      });
    });
  } catch (err) {
    logger.warn({ err }, "qrcode-terminal indisponível — use o QR da página /admin");
  }
}

export interface WhatsAppStatus {
  enabled: boolean;
  connected: boolean;
  qr: string | null;
  /** Número do chip pareado (E.164). É o número que os clientes acionam. */
  bot_number: string | null;
}

export function getWhatsAppStatus(): WhatsAppStatus {
  return {
    enabled: config.whatsapp.enabled,
    connected,
    qr: connected ? null : latestQrDataUrl,
    bot_number: getBotNumber(),
  };
}

// Número da conta pareada, lido das credenciais vivas do socket.
export function getBotNumber(): string | null {
  const id: string | undefined = sock?.user?.id;
  return id ? jidToPhone(id) : null;
}

function jidToPhone(jid: string): string {
  const num = jid.split("@")[0].split(":")[0];
  return num.startsWith("+") ? num : "+" + num;
}

/**
 * Descobre o telefone de quem mandou a mensagem, ou null se não for uma
 * conversa 1-a-1 com uma pessoa (grupo, canal, status, lista de transmissão).
 *
 * O WhatsApp migrou para LID: o remoteJid pode vir como "<id>@lid", que NÃO é
 * telefone — é um identificador interno. O telefone real chega em key.senderPn.
 * Sem isso, o LID era lido como se fosse número (o "+120363422242936720" que
 * apareceu nos logs) e nenhum perfil batia.
 */
export function resolveSenderPhone(key: {
  remoteJid?: string | null;
  senderPn?: string | null;
  participantPn?: string | null;
}): string | null {
  const jid = key.remoteJid;
  if (!jid) return null;
  // Só conversa direta com pessoa. Grupo/canal/status/broadcast ficam de fora.
  if (jid.endsWith("@g.us") || jid.endsWith("@newsletter") || jid.endsWith("@broadcast")) return null;

  let phoneJid: string | null | undefined;
  if (jid.endsWith("@s.whatsapp.net")) phoneJid = jid;
  else if (jid.endsWith("@lid")) phoneJid = key.senderPn ?? key.participantPn; // telefone real do LID
  if (!phoneJid) return null;

  const num = phoneJid.split("@")[0].split(":")[0];
  return /^\d{10,15}$/.test(num) ? "+" + num : null;
}

// Desconecta a sessão e apaga as credenciais, para parear outro número.
// O logout() avisa o WhatsApp, então o aparelho some sozinho da lista de
// "Aparelhos conectados" do celular — apagar o authDir sem isso deixaria a
// entrada pendurada lá.
export async function logoutWhatsApp(): Promise<void> {
  try {
    if (sock) await sock.logout();
  } catch (err) {
    logger.warn({ err }, "WhatsApp: logout remoto falhou — limpando a sessão local mesmo assim");
  }
  try {
    sock?.end?.(undefined);
  } catch {
    /* ignore */
  }
  sock = null;
  connected = false;
  latestQrDataUrl = null;
  retries = 0;
  rmSync(config.whatsapp.authDir, { recursive: true, force: true });
  logger.warn("WhatsApp: sessão encerrada e credenciais apagadas — reiniciando para gerar novo QR");
  // Sobe de novo: sem credenciais, a ponte emite um QR novo em segundos.
  void startWhatsApp();
}

export async function sendWhatsApp(phone: string, text: string, preferredJid?: string | null): Promise<boolean> {
  // Provedor oficial (Cloud API): ignora Baileys/JID e envia só pelo número.
  // Faz TODOS os envios proativos (boas-vindas, fila, bom dia, lembretes) irem
  // pela Cloud sem precisar tocar em cada chamada.
  if (isCloudProvider()) return sendTextCloud(phone, text);
  // Preferimos o JID da última conversa (geralmente @lid): é onde a sessão de
  // cripto do aparelho está, então descriptografa (sem "Aguardando mensagem").
  if (preferredJid && (preferredJid.endsWith("@lid") || preferredJid.endsWith("@s.whatsapp.net"))) {
    return sendToJid(preferredJid, text);
  }
  const jid = await resolveWhatsAppJid(phone);
  if (!jid) {
    logger.warn({ phone }, "WhatsApp: número não encontrado no WhatsApp — envio abortado");
    return false;
  }
  return sendToJid(jid, text);
}

/**
 * Descobre o JID REAL de um número perguntando ao WhatsApp (onWhatsApp).
 * Resolve a ambiguidade do nono dígito: contas antigas são registradas SEM o 9,
 * então enviar para o número "canônico com 9" não entrega. Testamos as variantes
 * (com/sem 9) e usamos a que o WhatsApp confirma existir.
 */
async function resolveWhatsAppJid(phone: string): Promise<string | null> {
  const fallback = (() => {
    const d = phone.replace(/[^\d]/g, "");
    return d ? `${d}@s.whatsapp.net` : null;
  })();
  if (!sock || !connected) return fallback;

  const digits = [...new Set(phoneCandidates(phone).map((c) => c.replace(/\D/g, "")))];
  for (const d of digits) {
    try {
      const res = await sock.onWhatsApp(d);
      const hit = Array.isArray(res) ? res.find((r: { exists?: boolean; jid?: string }) => r?.exists && r.jid) : null;
      if (hit?.jid) {
        logger.info({ phone, tried: d, jid: hit.jid }, "WhatsApp: JID resolvido via onWhatsApp");
        return hit.jid as string;
      }
    } catch (err) {
      logger.warn({ err, d }, "WhatsApp: onWhatsApp falhou para candidato");
    }
  }
  return fallback;
}

// Envia para um JID específico. Responder no mesmo JID da conversa original
// importa: se a mensagem chegou por @lid, responder no @s.whatsapp.net pode
// cair em outra janela de conversa.
export async function sendToJid(jid: string, text: string): Promise<boolean> {
  if (!sock || !connected) {
    logger.warn({ jid }, "WhatsApp: envio ignorado — ponte desconectada");
    return false;
  }
  try {
    await sock.sendMessage(jid, { text });
    return true;
  } catch (err) {
    logger.error({ err, jid }, "Falha ao enviar WhatsApp");
    return false;
  }
}

// Envia uma imagem (PNG/JPEG) com legenda — usado pelo relatório visual.
export async function sendImageToJid(jid: string, image: Buffer, caption: string): Promise<boolean> {
  if (!sock || !connected) return false;
  try {
    await sock.sendMessage(jid, { image, caption });
    return true;
  } catch (err) {
    logger.error({ err, jid }, "Falha ao enviar imagem WhatsApp");
    return false;
  }
}

export async function startWhatsApp(): Promise<void> {
  if (!config.whatsapp.enabled) {
    logger.info("WhatsApp desabilitado (WHATSAPP_ENABLED=false)");
    return;
  }

  let baileys: Record<string, unknown>;
  try {
    // Import dinâmico do módulo ESM a partir de contexto CommonJS.
    baileys = (await (Function('return import("@whiskeysockets/baileys")')() as Promise<Record<string, unknown>>));
  } catch (err) {
    logger.error({ err }, "Baileys não instalado — WhatsApp indisponível. Rode: npm i @whiskeysockets/baileys");
    return;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const makeWASocket = (baileys.default ?? (baileys as any).makeWASocket) as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { useMultiFileAuthState, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion } = baileys as any;

  mkdirSync(config.whatsapp.authDir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(config.whatsapp.authDir);

  const start = async (): Promise<void> => {
    // A versão do WhatsApp Web embutida no Baileys envelhece e o servidor passa a
    // recusar o handshake com 405 (sem nunca emitir QR). Buscar a versão atual a
    // cada conexão evita isso; se a busca falhar, cai no default da lib.
    let version: number[] | undefined;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest?.version;
      logger.info({ version, isLatest: latest?.isLatest }, "WhatsApp: versão do WA Web");
    } catch (err) {
      logger.warn({ err }, "WhatsApp: não consegui buscar a versão do WA Web — usando a default");
    }

    sock = makeWASocket({
      auth: state,
      ...(version ? { version } : {}),
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      browser: ["CSA-Infra+ Money", "Chrome", "121.0.0"],
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async (u: Record<string, unknown>) => {
      const { connection, lastDisconnect, qr } = u as {
        connection?: string;
        lastDisconnect?: { error?: { output?: { statusCode?: number } } };
        qr?: string;
      };
      if (qr) {
        latestQrDataUrl = await QRCode.toDataURL(qr).catch(() => null);
        logger.warn("WhatsApp: novo QR gerado — escaneie do terminal abaixo ou na página /admin");
        await printQrToTerminal(qr);
      }
      if (connection === "open") {
        connected = true;
        reconnecting = false;
        retries = 0;
        latestQrDataUrl = null;
        logger.info("WhatsApp conectado");
      }
      if (connection === "close") {
        connected = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = code === (DisconnectReason?.loggedOut ?? 401);
        logger.warn({ code, loggedOut }, "WhatsApp desconectado");
        if (loggedOut) {
          // Sessão revogada no celular: as credenciais salvas não valem mais.
          // Reconectar em loop só geraria 401 — exige apagar authDir e parear de novo.
          logger.error(
            { authDir: config.whatsapp.authDir },
            "WhatsApp deslogado no aparelho — apague o authDir e reinicie o serviço para parear de novo",
          );
          return;
        }
        // Guarda: o Baileys pode emitir 'close' mais de uma vez por queda.
        // Sem isso, cada evento agendaria um start() e os sockets se acumulariam.
        if (reconnecting) return;
        reconnecting = true;
        // Backoff exponencial (3s → 60s): reconectar em loop apertado contra uma
        // falha persistente só rende rate limit do lado do WhatsApp.
        const delay = Math.min(3000 * 2 ** retries, 60_000);
        retries += 1;
        logger.warn({ delay_ms: delay, attempt: retries }, "WhatsApp: reconectando");
        setTimeout(() => {
          reconnecting = false;
          void start();
        }, delay);
      }
    });

    sock.ev.on("messages.upsert", async (up: Record<string, unknown>) => {
      const { messages, type } = up as { messages: Array<Record<string, unknown>>; type: string };
      if (type !== "notify") return;
      for (const m of messages) {
        try {
          await handleIncoming(m, downloadMediaMessage);
        } catch (err) {
          logger.error({ err }, "Erro ao processar mensagem WhatsApp");
        }
      }
    });
  };

  await start();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleIncoming(m: any, downloadMediaMessage: any): Promise<void> {
  if (m.key?.fromMe) return;

  const phone = resolveSenderPhone(m.key ?? {});
  if (!phone) {
    // Loga o que foi descartado: sem isso, "o bot não responde" vira um mistério
    // sem nenhum rastro no journal.
    logger.info(
      { remoteJid: m.key?.remoteJid, senderPn: m.key?.senderPn ?? null },
      "WhatsApp: mensagem ignorada (não é conversa 1-a-1 com pessoa)",
    );
    return;
  }
  logger.info({ phone, remoteJid: m.key?.remoteJid }, "WhatsApp: mensagem recebida");
  const msg = m.message ?? {};
  const text: string | undefined = msg.conversation ?? msg.extendedTextMessage?.text;
  const audio = msg.audioMessage;
  // Imagem/PDF/documento viram arquivo do usuário. Áudio não entra aqui: ele é
  // transcrito e roteado como texto logo abaixo.
  const media = msg.imageMessage ?? msg.documentMessage ?? msg.documentWithCaptionMessage?.message?.documentMessage;

  if (media && !text) {
    await handleMediaMessage(m, media, phone, downloadMediaMessage);
    return;
  }

  let payloadMessage = "";
  let originalType: "text" | "audio" = "text";
  let audioBase64: string | undefined;
  let audioMime: string | undefined;

  if (text) {
    payloadMessage = text;
  } else if (audio) {
    originalType = "audio";
    audioMime = audio.mimetype || "audio/ogg";
    try {
      const buf: Buffer = await downloadMediaMessage(m, "buffer", {});
      audioBase64 = buf.toString("base64");
    } catch {
      /* segue sem áudio; router responde amigável */
    }
  } else {
    return; // tipo não suportado
  }

  // "digitando…" enquanto processa — dá sensação humana e tira o "será que travou?".
  try { await sock.sendPresenceUpdate("composing", m.key.remoteJid); } catch { /* best-effort */ }

  const out = await processInbound({
    phone_number: phone,
    message: payloadMessage,
    original_type: originalType,
    timestamp: new Date().toISOString(),
    audio_base64: audioBase64,
    audio_mime: audioMime,
    sender_jid: m.key.remoteJid,
    provider_message_id: m.key.id ?? undefined, // idempotência anti-reentrega (TM-003)
  });

  // Responde na mesma conversa em que a mensagem chegou (pode ser @lid).
  // Relatório visual vem como imagem; o resto, como texto.
  if (out.image) await sendImageToJid(m.key.remoteJid, out.image.png, out.image.caption);
  else if (out.reply) await sendToJid(m.key.remoteJid, out.reply);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleMediaMessage(m: any, media: any, phone: string, downloadMediaMessage: any): Promise<void> {
  let bytes: Buffer;
  try {
    bytes = await downloadMediaMessage(m, "buffer", {});
  } catch (err) {
    logger.error({ err, phone }, "WhatsApp: falha ao baixar mídia");
    await sendToJid(m.key.remoteJid, "Não consegui baixar esse arquivo agora. Tenta mandar de novo. 🧉");
    return;
  }
  const reply = await handleIncomingMedia("whatsapp-media", phone, {
    bytes,
    mime: media.mimetype || "application/octet-stream",
    filename: media.fileName || undefined,
    caption: media.caption || undefined,
  });
  await sendToJid(m.key.remoteJid, reply);
}
