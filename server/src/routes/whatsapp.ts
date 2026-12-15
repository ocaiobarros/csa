import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireBotKey, requireAdmin, authenticate } from "../auth/middleware";
import { processInbound } from "../whatsapp/router";
import { getWhatsAppStatus, logoutWhatsApp } from "../whatsapp/baileys";
import { sendWhatsAppSmart } from "../lib/waSend";
import { isCloudProvider } from "../whatsapp/cloud";

const inboundSchema = z.object({
  phone_number: z.string().trim().regex(/^\+?\d{10,15}$/),
  message: z.string().trim().max(1000).default(""),
  original_type: z.enum(["text", "audio"]),
  timestamp: z.string().datetime({ offset: true }).optional(),
  audio_base64: z.string().optional(),
  audio_mime: z.string().optional(),
});

const testSendSchema = z.object({
  phone: z.string().trim().regex(/^\+?\d{10,15}$/),
  text: z.string().trim().min(1).max(1000),
});

export async function whatsappRoutes(app: FastifyInstance): Promise<void> {
  // Ingestão externa (ex.: bot de terceiros) — autenticada por x-api-key.
  // A ponte Baileys embutida NÃO usa esta rota (chama processInbound direto).
  app.post("/api/whatsapp/inbound", { preHandler: requireBotKey }, async (req, reply) => {
    // TM-029: no provider Cloud (Meta oficial), o inbound legítimo chega pelo
    // webhook assinado. Esta rota auxiliar aceita phone_number arbitrário (só a
    // bot key), então é DESABILITADA em cloud para não permitir impersonação.
    if (isCloudProvider()) {
      return reply.code(403).send({ error: "rota indisponível no provider cloud" });
    }
    const parsed = inboundSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ reply: "Não consegui ler sua mensagem. Tenta de novo." });
    }
    const d = parsed.data;
    if (d.original_type === "text" && !d.message) {
      return reply.code(400).send({ reply: "Mensagem vazia." });
    }
    const out = await processInbound({
      phone_number: d.phone_number,
      message: d.message,
      original_type: d.original_type,
      timestamp: d.timestamp ?? new Date().toISOString(),
      audio_base64: d.audio_base64,
      audio_mime: d.audio_mime,
    });
    // Este endpoint (ingestão externa) só devolve texto — a imagem do relatório
    // é enviada pela ponte Baileys, que tem o socket.
    return reply.send({ reply: out.reply });
  });

  // Status + QR de pareamento (admin) para a ponte Baileys embutida.
  app.get("/api/whatsapp/status", { preHandler: requireAdmin }, async (_req, reply) => {
    return reply.send(getWhatsAppStatus());
  });

  // Desconecta o número pareado e apaga a sessão, para parear outro chip (admin).
  // Sem isso, trocar o número do bot exigiria apagar o authDir por SSH.
  app.post("/api/whatsapp/logout", { preHandler: requireAdmin }, async (_req, reply) => {
    await logoutWhatsApp();
    return reply.send({ ok: true, message: "Sessão encerrada. Um novo QR aparece em instantes." });
  });

  // Envia uma mensagem de teste (admin). Existe para separar "a ponte está
  // quebrada" de "a mensagem não chegou até o bot" sem depender de celular.
  app.post("/api/whatsapp/test-send", { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = testSendSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Informe phone (E.164) e text" });
    }
    const ok = await sendWhatsAppSmart(parsed.data.phone, parsed.data.text);
    return reply.send({ ok, sent_to: parsed.data.phone });
  });

  // Número do bot para o cliente montar o link "Falar com o bot" (wa.me).
  // Qualquer usuário logado: é a informação que faz o bot existir para ele.
  // Não expõe QR nem nada de pareamento — isso é só do admin.
  app.get("/api/whatsapp/bot-info", { preHandler: authenticate }, async (_req, reply) => {
    const s = getWhatsAppStatus();
    return reply.send({ connected: s.connected, bot_number: s.connected ? s.bot_number : null });
  });
}
