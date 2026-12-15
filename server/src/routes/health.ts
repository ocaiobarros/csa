import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { execFile } from "node:child_process";
import { query, one } from "../db";
import { requireBotKey } from "../auth/middleware";
import { getPricing } from "../lib/settings";
import { config } from "../config";
import { buildInfo } from "../buildInfo";

function hasBinary(cmd: string): Promise<boolean> {
  return new Promise((resolve) => execFile(cmd, ["-v"], { timeout: 3000 }, (err) => resolve(!err || (err as { code?: number }).code === undefined ? true : false)));
}

// Liveness (público) + readiness + capability health + heartbeat do bot.
export async function healthRoutes(app: FastifyInstance): Promise<void> {
  // Backward-compat: readiness com banco.
  app.get("/health", async (_req, reply) => {
    try {
      await one("SELECT 1 AS ok");
      return reply.send({ status: "ok" });
    } catch {
      return reply.code(503).send({ status: "degraded" });
    }
  });

  // Liveness (§43): processo vivo, SEM dependências. Nunca toca o banco.
  app.get("/health/live", async (_req, reply) => reply.send({ status: "alive" }));

  // Identidade do BUILD carregado por ESTE processo (não pelo disco). Público e
  // inofensivo (só o git SHA). O gate de deploy (install.sh) compara isto com o
  // BUILD_SHA esperado para provar que a API não ficou stale (Incidente #2).
  app.get("/api/internal/build", async (_req, reply) => reply.send(buildInfo()));

  // Readiness (§43): pronto para receber tráfego = banco alcançável (query barata).
  app.get("/health/ready", async (_req, reply) => {
    try {
      await one("SELECT 1 AS ok");
      return reply.send({ status: "ready" });
    } catch {
      return reply.code(503).send({ status: "not_ready", reason: "database" });
    }
  });

  // Capability health (§44): disponibilidade dos recursos de ingestão. A ausência
  // de um opcional (Vision) NÃO derruba a API — PDFs textuais seguem funcionando.
  app.get("/health/capabilities", async (_req, reply) => {
    const textExtractor = await hasBinary("pdftotext");
    const { diskStatus } = await import("../lib/opsAlerts");
    const disk = await diskStatus();
    return reply.send({
      text_extractor: textExtractor,          // FAST worker (parsers determinísticos)
      vision_ai: !!config.ai.geminiKey,       // HEAVY worker (imagem/scan CAIXA)
      disk_free_pct: disk.freePct,            // §L1: espaço em disco
      disk_status: disk.status,               // ok | warning | critical
      degraded: !textExtractor || disk.status === "critical",
    });
  });

  // Preço da assinatura, PÚBLICO (a landing exibe sem exigir login). Só o valor —
  // nenhuma informação sensível. A versão autenticada (/api/payments/pricing) segue existindo.
  app.get("/api/public/pricing", async (_req, reply) => {
    const { price } = await getPricing();
    return reply.send({ price });
  });

  // Heartbeat do bot WhatsApp (substitui a Edge Function heartbeat).
  const schema = z.object({
    service_name: z.string().trim().min(1).max(80),
    metadata: z.record(z.unknown()).optional(),
  });
  app.post("/api/heartbeat", { preHandler: requireBotKey }, async (req, reply) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos" });
    const { service_name, metadata } = parsed.data;
    await query(
      `INSERT INTO public.system_health (service_name, last_ping, metadata)
       VALUES ($1, now(), $2::jsonb)
       ON CONFLICT (service_name)
       DO UPDATE SET last_ping = now(), metadata = EXCLUDED.metadata`,
      [service_name, JSON.stringify(metadata ?? {})],
    );
    return reply.send({ ok: true });
  });
}
