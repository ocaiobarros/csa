import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { config } from "./config";
import { logger } from "./logger";
import { randomUUID } from "node:crypto";
import { pool } from "./db";
import { runMigrations } from "./migrate";
import { authRoutes } from "./routes/auth";
import { transactionRoutes } from "./routes/transactions";
import { commitmentRoutes } from "./routes/commitments";
import { recurringRoutes } from "./routes/recurring";
import { peopleRoutes } from "./routes/people";
import { categoryRoutes } from "./routes/categories";
import { accountRoutes } from "./routes/accounts";
import { budgetRoutes } from "./routes/budgets";
import { shareRoutes } from "./routes/shares";
import { noteRoutes } from "./routes/notes";
import { taskRoutes } from "./routes/tasks";
import { projectRoutes } from "./routes/projects";
import { chargeRoutes } from "./routes/charges";
import { cardRoutes } from "./routes/cards";
import { documentRoutes } from "./routes/documents";
import { profileRoutes } from "./routes/profile";
import { integrationsRoutes } from "./routes/integrations";
import { triggerGoogleSync } from "./lib/googleSync";
import { adminRoutes } from "./routes/admin";
import { adminMarketingRoutes } from "./routes/adminMarketing";
import { paymentRoutes } from "./routes/payments";
import { couponRoutes } from "./routes/coupons";
import { webhookRoutes } from "./routes/webhooks";
import { healthRoutes } from "./routes/health";
import { consentRoutes } from "./routes/consent";
import { internalRoutes } from "./routes/internal";
import { whatsappRoutes } from "./routes/whatsapp";
import { whatsappCloudRoutes } from "./routes/whatsappCloud";
import { painelRoutes } from "./executivo/painel";
import { fotosRoutes } from "./executivo/fotos";
import { startWhatsApp } from "./whatsapp/baileys";
import { isCloudProvider } from "./whatsapp/cloud";
import { buildInfo } from "./buildInfo";

async function main(): Promise<void> {
  // Migrations no startup (idempotente). Pode desligar com RUN_MIGRATIONS=false.
  if (process.env.RUN_MIGRATIONS !== "false") {
    await runMigrations();
  }

  const app = Fastify({
    loggerInstance: logger, trustProxy: true, bodyLimit: 6 * 1024 * 1024,
    // TM-019: id de correlação por request (reusa X-Request-Id do proxy se vier).
    genReqId: (req) => {
      const h = req.headers["x-request-id"];
      const v = Array.isArray(h) ? h[0] : h;
      return (v && /^[\w-]{1,64}$/.test(v)) ? v : randomUUID();
    },
  });

  // TM-019: rastreabilidade ponta a ponta no nível HTTP. Devolve o id no header
  // (o usuário/suporte cita numa ocorrência) e loga acesso com reqId+user+status
  // — sem PII/segredos (só método/rota/status/tempo). Erros logam o mesmo reqId.
  app.addHook("onRequest", async (req, reply) => { reply.header("x-request-id", req.id); });
  app.addHook("onResponse", async (req, reply) => {
    const path = req.url.split("?")[0];
    if (path.startsWith("/health")) return; // não polui com health checks
    logger.info({ reqId: req.id, method: req.method, url: path,
      statusCode: reply.statusCode, ms: Math.round(reply.elapsedTime), userId: req.authUser?.id },
      "http");
  });
  app.setErrorHandler((err, req, reply) => {
    logger.error({ reqId: req.id, err, url: req.url.split("?")[0], userId: req.authUser?.id }, "erro no handler");
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    reply.code(status).send({ error: status >= 500 ? "Erro interno" : (err as Error).message, request_id: req.id });
  });

  // Preserva o corpo cru (além do JSON já parseado) para validar assinaturas de
  // webhook que exigem os bytes exatos — ex.: X-Hub-Signature-256 da Meta.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    (req as unknown as { rawBody?: string }).rawBody = body as string;
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch (err) {
      (err as { statusCode?: number }).statusCode = 400;
      done(err as Error, undefined);
    }
  });

  // TM-025: default seguro. Com CORS_ORIGIN definido, usa a allowlist. Sem ele,
  // deriva a origem do PUBLIC_URL (produção) em vez de refletir qualquer origem;
  // só cai em `true` (reflexo) quando não há PUBLIC_URL (dev). Requisições
  // same-origin (SPA servida pelo nginx) não são afetadas.
  const corsOrigin: string[] | boolean = process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(",").map((s) => s.trim())
    : (() => {
        try { return config.publicUrl ? [new URL(config.publicUrl).origin] : true; }
        catch { return true; }
      })();
  await app.register(cors, { origin: corsOrigin });

  // Upload de documentos. O teto real é aplicado por rota (MAX_DOCUMENT_BYTES);
  // aqui fica o limite global do plugin, um pouco acima para o handler poder
  // responder 413 com mensagem em vez de o stream morrer antes.
  await app.register(multipart, { limits: { fileSize: 16 * 1024 * 1024, files: 1 } });

  // Rotas públicas / de infraestrutura.
  await app.register(healthRoutes);
  await app.register(consentRoutes);
  await app.register(webhookRoutes);
  await app.register(whatsappCloudRoutes);
  await app.register(painelRoutes);
  await app.register(fotosRoutes);

  // Auth + dados do usuário.
  await app.register(authRoutes);
  await app.register(transactionRoutes);
  await app.register(commitmentRoutes);
  await app.register(recurringRoutes);
  await app.register(peopleRoutes);
  await app.register(categoryRoutes);
  await app.register(accountRoutes);
  await app.register(budgetRoutes);
  await app.register(shareRoutes);
  await app.register(noteRoutes);
  await app.register(taskRoutes);
  await app.register(projectRoutes);
  await app.register(chargeRoutes);
  await app.register(cardRoutes);
  await app.register(documentRoutes);
  await app.register(profileRoutes);
  await app.register(integrationsRoutes);
  await app.register(paymentRoutes);
  await app.register(couponRoutes);

  // Admin, WhatsApp e workers internos.
  await app.register(adminRoutes);
  await app.register(adminMarketingRoutes);
  await app.register(whatsappRoutes);
  await app.register(internalRoutes);

  // Auto-sync com o Google Agenda: após qualquer mutação bem-sucedida em compromissos/
  // contas/tarefas pela WEB, dispara um sync debounced (só se o usuário conectou). Um
  // único hook cobre create/update/delete. (O WhatsApp chama triggerGoogleSync direto.)
  app.addHook("onResponse", async (req, reply) => {
    if (req.method !== "GET" && req.authUser?.id && reply.statusCode >= 200 && reply.statusCode < 300
        && /^\/api\/(commitments|charges|tasks)\b/.test(req.url.split("?")[0])) {
      triggerGoogleSync(req.authUser.id);
    }
  });

  await app.listen({ host: config.host, port: config.port });
  logger.info({ host: config.host, port: config.port, ...buildInfo() }, "CSA-Infra+ API no ar");

  // Sobe a ponte WhatsApp (se habilitada). Não bloqueia o boot da API.
  // Provedor Cloud API não usa a ponte Baileys — não inicia (evita QR/reconexão à toa).
  if (isCloudProvider()) {
    logger.info("Provedor WhatsApp = cloud; ponte Baileys não iniciada");
  } else {
    startWhatsApp().catch((err) => logger.error({ err }, "Falha ao iniciar WhatsApp"));
  }
}

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, "Encerrando...");
  try {
    await pool.end();
  } catch {
    /* ignore */
  }
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

main().catch((err) => {
  logger.error({ err }, "Falha fatal no boot");
  process.exit(1);
});
