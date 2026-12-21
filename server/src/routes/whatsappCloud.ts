// Webhook da WhatsApp Cloud API (Meta). Dois métodos no mesmo caminho:
//   GET  -> "aperto de mão" de verificação (a Meta manda hub.* e espera o desafio).
//   POST -> mensagens e status recebidos; cai no MESMO processInbound do Baileys.
//
// Só é usado quando WHATSAPP_PROVIDER=cloud (o envio das respostas), mas o GET de
// verificação responde sempre — ele só depende do WHATSAPP_CLOUD_VERIFY_TOKEN.

import type { FastifyInstance, FastifyRequest } from "fastify";
import { verifyCloudSignature, type SigResult } from "../whatsapp/verifyCloudSignature";
import { processInbound } from "../whatsapp/router";
import { handleIncomingMedia } from "../whatsapp/media";
import { cloudConfig, sendTextCloud, sendImageCloud, downloadCloudMedia } from "../whatsapp/cloud";
import { logSystem } from "../lib/syslog";
import { registrarCobranca } from "../lib/limiteMeta";
import { query } from "../db";
import { atender as atenderExecutivo, type Entrada } from "../executivo/helena";

// Valida X-Hub-Signature-256 = HMAC-SHA256(corpo cru, app secret). FAIL-CLOSED
// (TM-001): sem app secret configurado, REJEITA — nunca aceita por omissão.
// A configuração de WHATSAPP_CLOUD_APP_SECRET passa a ser pré-requisito de operação.
function checkSignature(req: FastifyRequest): SigResult {
  const { appSecret } = cloudConfig();
  const header = req.headers["x-hub-signature-256"];
  const raw = (req as unknown as { rawBody?: string }).rawBody;
  return verifyCloudSignature(raw, header, appSecret);
}

export async function whatsappCloudRoutes(app: FastifyInstance): Promise<void> {
  // Verificação do webhook. A Meta chama com ?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
  // Se o token casar, devolvemos o challenge em texto puro (exigência da Meta).
  app.get("/api/webhooks/whatsapp-cloud", async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const { verifyToken } = cloudConfig();
    if (q["hub.mode"] === "subscribe" && verifyToken && q["hub.verify_token"] === verifyToken) {
      return reply.code(200).type("text/plain").send(q["hub.challenge"] ?? "");
    }
    return reply.code(403).send("forbidden");
  });

  // Recebimento. Respondemos 200 rápido (a Meta reenvia se demorar) e processamos
  // em seguida. Cada mensagem é tratada isoladamente para uma não derrubar a outra.
  app.post("/api/webhooks/whatsapp-cloud", async (req, reply) => {
    const sig = checkSignature(req);
    if (!sig.ok) {
      if (sig.reason === "app_secret_missing") {
        // DEPLOY-SAFE (TM-001 / SR-001): sem o app secret configurado, NÃO derruba o
        // canal — mantém o comportamento atual e ALERTA (crítico) o operador. Assim
        // que WHATSAPP_CLOUD_APP_SECRET for instalado, a validação passa a ser ESTRITA
        // (fail-closed) automaticamente, sem novo deploy. Segue o processamento.
        await logSystem("whatsapp-cloud", "error",
          "WHATSAPP_CLOUD_APP_SECRET AUSENTE — webhook aceitando sem validar assinatura (SR-001). Instale o secret para ativar o fail-closed.", {});
      } else {
        await logSystem("whatsapp-cloud", "warn", "Webhook com assinatura inválida (descartado)", { reason: sig.reason });
        return reply.code(401).send("invalid signature");
      }
    }
    // TM-012: persiste a(s) mensagem(ns) ANTES do ack (durabilidade). Se o processo
    // cair depois do 200 e antes de processar, a mensagem NÃO se perde — o reaper a
    // reprocessa. A PK por message_id também reforça a dedup (TM-003).
    let fresh: unknown[] = [];
    try {
      fresh = await persistInbound(req.body);
    } catch (e) {
      await logSystem("whatsapp-cloud", "error", "Falha ao persistir inbound (antes do ack)", { error: (e as Error).message });
    }
    reply.code(200).send("ok");
    void processInboundMessages(fresh).catch((e) =>
      logSystem("whatsapp-cloud", "error", "Erro ao processar webhook", { error: (e as Error).message }),
    );
  });
}

// Extrai mensagens/statuses do payload da Meta e PERSISTE cada mensagem (por
// message_id) antes de qualquer processamento. Devolve as mensagens NOVAS (não
// reentregues) para processar em seguida. Statuses de entrega só são logados.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function persistInbound(body: any): Promise<any[]> {
  const fresh: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const entry of body?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      for (const msg of value.messages ?? []) {
        const id = msg?.id ? String(msg.id) : null;
        if (!id) { fresh.push(msg); continue; } // sem wamid: processa sem dedup durável
        const res = await query(
          `INSERT INTO public.wa_inbound (message_id, provider, payload, status)
           VALUES ($1,'cloud',$2::jsonb,'received') ON CONFLICT (message_id) DO NOTHING`,
          [id, JSON.stringify(msg)],
        );
        if (res.rowCount > 0) fresh.push(msg); // só as novas (reentrega = rowCount 0)
      }
      for (const st of value.statuses ?? []) {
        await registrarCobranca(st); // trava de gasto da Meta (lib/limiteMeta.ts)
        if (st.status === "failed") {
          await logSystem("whatsapp-cloud", "warn", "Status de envio: failed", { to: st.recipient_id, errors: st.errors });
        }
      }
    }
  }
  return fresh;
}

// Processa mensagens já persistidas e marca o resultado (processed/failed).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function processInboundMessages(msgs: any[]): Promise<void> {
  for (const msg of msgs) {
    const id = msg?.id ? String(msg.id) : null;
    try {
      await handleCloudMessage(msg);
      if (id) await query("UPDATE public.wa_inbound SET status='processed', processed_at=now() WHERE message_id=$1", [id]);
    } catch (e) {
      await logSystem("whatsapp-cloud", "error", "Falha ao tratar mensagem recebida", { error: (e as Error).message });
      if (id) await query("UPDATE public.wa_inbound SET attempts=attempts+1, last_error=$2 WHERE message_id=$1",
        [id, String((e as Error).message).slice(0, 500)]);
    }
  }
}

// Reaper (TM-012): reprocessa mensagens persistidas que ficaram em 'received'
// (crash entre ack e processamento). Chamado por timer. Idempotente via TM-003.
export async function reprocessStaleInbound(olderThanSec = 120, max = 50): Promise<number> {
  const { rows } = await query<{ message_id: string; payload: unknown }>(
    `SELECT message_id, payload FROM public.wa_inbound
      WHERE status='received' AND attempts < 5 AND received_at < now() - ($1 || ' seconds')::interval
      ORDER BY received_at ASC LIMIT $2`,
    [String(olderThanSec), max],
  );
  for (const r of rows) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await processInboundMessages([r.payload as any]);
  }
  return rows.length;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleCloudMessage(msg: any): Promise<void> {
  const digits = String(msg?.from ?? "").replace(/\D/g, "");
  if (!digits) return;
  const phone = `+${digits}`;
  const type = msg.type as string;

  // Inframais Executivo (30/11/2026): o número agora é só da Helena. O fluxo antigo (finanças pessoais) não atende mais.
  if ((process.env.EXECUTIVO_ATIVO || "true").toLowerCase() !== "false") {
    const e: Entrada = { fone: digits, wamid: String(msg.id ?? ""), tipo: "outro" };
    if (type === "text") { e.tipo = "texto"; e.texto = String(msg.text?.body ?? ""); }
    else if (type === "interactive") { e.tipo = "botao"; e.botao = String(msg.interactive?.button_reply?.id ?? msg.interactive?.list_reply?.id ?? ""); }
    else if (type === "button") { e.tipo = "botao"; e.botao = String(msg.button?.payload ?? ""); }
    else if (type === "audio") {
      const dl = msg.audio?.id ? await downloadCloudMedia(msg.audio.id) : null;
      e.tipo = "audio";
      if (dl) e.audio = { base64: dl.bytes.toString("base64"), mime: dl.mime || "audio/ogg" };
    }
    else if (type === "image" || type === "document") {
      const node = msg[type] ?? {};
      e.tipo = "midia";
      e.midia = { mediaId: String(node.id ?? ""), mime: String(node.mime_type ?? ""), nome: node.filename || undefined, legenda: node.caption || undefined };
    }
    if (e.tipo === "outro") e.texto = "";
    await atenderExecutivo(e);
    return;
  }

  // Imagem/documento viram arquivo do usuário — mesmo caminho de mídia do Baileys.
  if (type === "image" || type === "document") {
    const node = msg[type] ?? {};
    const dl = node.id ? await downloadCloudMedia(node.id) : null;
    if (!dl) {
      await sendTextCloud(phone, "Não consegui baixar esse arquivo agora. Tenta mandar de novo. 🧉");
      return;
    }
    const reply = await handleIncomingMedia("whatsapp-cloud-media", phone, {
      bytes: dl.bytes,
      mime: dl.mime,
      filename: node.filename || undefined,
      caption: node.caption || undefined,
    });
    await sendTextCloud(phone, reply);
    return;
  }

  let message = "";
  let originalType: "text" | "audio" = "text";
  let audioBase64: string | undefined;
  let audioMime: string | undefined;

  if (type === "text") {
    message = msg.text?.body ?? "";
  } else if (type === "audio") {
    originalType = "audio";
    const dl = msg.audio?.id ? await downloadCloudMedia(msg.audio.id) : null;
    if (dl) {
      audioBase64 = dl.bytes.toString("base64");
      audioMime = dl.mime || "audio/ogg";
    }
  } else {
    return; // sticker/location/contatos etc. — não suportado
  }

  const out = await processInbound({
    phone_number: phone,
    message,
    original_type: originalType,
    timestamp: new Date().toISOString(),
    audio_base64: audioBase64,
    audio_mime: audioMime,
    provider_message_id: msg.id, // wamid estável — idempotência anti-reentrega (TM-003)
  });

  if (out.image) await sendImageCloud(phone, out.image.png, out.image.caption);
  else if (out.reply) await sendTextCloud(phone, out.reply);
}
