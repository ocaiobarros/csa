import type { FastifyInstance } from "fastify";
import { requireCron } from "../auth/middleware";
import { one } from "../db";
import { sendWelcomeMessage } from "../lib/welcome";
import { provisionAdmin } from "../lib/provisionAdmin";
import { processTransactionQueue, processReminderQueue, runDailySummary, runWeeklySummary, runCleanup, runMorningBriefing, runSubscriptionLifecycle, runWhatsappWatchdog, runOpsDigest, runOpsAlerts } from "../workers/queues";
import { processImportQueue } from "../ingest/importWorker";
import { syncAllConnectedGoogle } from "../lib/googleSync";
import { publishOutbox, reapStaleOutbox } from "../ingest/outbox";
import { reprocessStaleInbound } from "./whatsappCloud";
import { metrics } from "../lib/metrics";
import { rodada as rodadaExecutivo } from "../executivo/helena";
import type { QueueClass } from "../ingest/importQueue";

// Endpoints internos acionados pelos systemd timers.
// Protegidos por CRON_SECRET (fecha o gap de segurança dos workers abertos).
export async function internalRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireCron);

  // Inframais Executivo: avisos, lembretes e resumos da Helena (timer a cada minuto)
  app.post("/api/internal/executivo", async (_req, reply) => reply.send(await rodadaExecutivo()));

  app.post("/api/internal/process-transaction-queue", async (_req, reply) => {
    const tq = await processTransactionQueue();
    // TM-012: reprocessa inbound persistido que ficou preso em 'received' (crash
    // entre ack e processamento). Idempotente (TM-003). Best-effort, não bloqueia.
    const reprocessed = await reprocessStaleInbound(120, 50).catch(() => 0);
    return reply.send({ ...tq, inbound_reprocessed: reprocessed });
  });

  // Gera os lançamentos das recorrências (contas fixas) vencidas. Idempotente.
  app.post("/api/internal/run-recurring", async (_req, reply) => {
    const { runRecurring } = await import("../lib/recurring");
    return reply.send(await runRecurring());
  });

  // Worker de ingestão (WAVE 2). ?class=fast|heavy — timers separados: FAST
  // frequente (barato), HEAVY espaçado (Vision). Drena import_jobs.
  app.post("/api/internal/process-import-queue", async (req, reply) => {
    const raw = (req.query as { class?: string }).class?.toUpperCase();
    const queueClass: QueueClass = raw === "HEAVY" ? "HEAVY" : "FAST";
    return reply.send(await processImportQueue(queueClass));
  });

  // Publisher do transactional outbox (notificações). Idempotente.
  app.post("/api/internal/publish-outbox", async (_req, reply) => {
    await reapStaleOutbox(120);
    return reply.send(await publishOutbox());
  });

  // Snapshot de métricas (counters/gauges/histogramas p50/p95/p99). Baixa cardinalidade.
  app.get("/api/internal/metrics", async (_req, reply) => {
    return reply.send(metrics.snapshot());
  });

  // Condições de alerta operacional (§L): worker parado, backlog, FAILED/REVIEW spike,
  // pool saturado, disco baixo. Consumido pelo ops-digest e/ou monitor externo.
  app.get("/api/internal/ops-alerts", async (_req, reply) => {
    const { checkOpsAlerts } = await import("../lib/opsAlerts");
    return reply.send(await checkOpsAlerts());
  });
  // Versão que NOTIFICA o operador em alertas críticos (acionada por timer 5min).
  app.post("/api/internal/ops-alerts", async (_req, reply) => {
    return reply.send(await runOpsAlerts());
  });

  // BENCHMARK: ingresso HTTP sintético que reproduz o ACCEPT path (doc INSERT +
  // enqueue + NOTIFY + response). OFF em produção; só com BENCH_ENABLED=1 numa
  // instância isolada (§1/§83). Enfileira classe BENCH (o daemon de produção ignora).
  app.post("/api/internal/bench-ingress", async (req, reply) => {
    const { config } = await import("../config");
    if (!config.benchEnabled) return reply.code(404).send({ error: "bench desabilitado" });
    const { randomUUID } = await import("node:crypto");
    const { enqueueImportJob } = await import("../ingest/importQueue");
    const tenant = (req.body as { tenant?: string })?.tenant || "00000000-0000-0000-0000-000000000000";
    const sha = randomUUID();
    const doc = await one<{ id: string }>(
      `INSERT INTO public.documents (user_id, filename, mime, size, storage_path, source, content_sha256)
       VALUES ($1,'bench.pdf','application/pdf',1024,$2,'whatsapp',$3) RETURNING id`,
      [tenant, `${tenant}/${sha}.pdf`, sha]);
    const { id } = await enqueueImportJob({ tenantId: tenant, documentId: doc?.id ?? null, contentSha256: sha,
      filename: "bench.pdf", mime: "application/pdf", queueClass: "BENCH", correlationId: "httpbench" });
    return reply.send({ jobId: id });
  });

  app.post("/api/internal/process-reminder-queue", async (_req, reply) => {
    return reply.send(await processReminderQueue());
  });

  app.post("/api/internal/google-calendar-sync", async (_req, reply) => {
    return reply.send(await syncAllConnectedGoogle());
  });

  app.post("/api/internal/daily-summary", async (req, reply) => {
    const phone = (req.query as { phone?: string }).phone;
    return reply.send(await runDailySummary(phone));
  });

  app.post("/api/internal/weekly-summary", async (req, reply) => {
    const phone = (req.query as { phone?: string }).phone;
    return reply.send(await runWeeklySummary(phone));
  });

  app.post("/api/internal/morning-briefing", async (req, reply) => {
    const phone = (req.query as { phone?: string }).phone;
    return reply.send(await runMorningBriefing(phone));
  });

  app.post("/api/internal/cleanup", async (_req, reply) => {
    return reply.send(await runCleanup());
  });

  // Ciclo de vida da assinatura: alertas de vencimento/carência + apagar dados
  // após 30 dias de carência. Acionado 1x/dia pelo timer.
  app.post("/api/internal/subscription-lifecycle", async (_req, reply) => {
    return reply.send(await runSubscriptionLifecycle());
  });

  // Vigia a conexão do WhatsApp (avisa o operador quando volta de uma queda).
  app.post("/api/internal/whatsapp-watchdog", async (_req, reply) => {
    return reply.send(await runWhatsappWatchdog());
  });

  // Resumo diário de saúde do sistema no WhatsApp do operador.
  app.post("/api/internal/ops-digest", async (_req, reply) => {
    return reply.send(await runOpsDigest());
  });

  // (Re)envia a boas-vindas para um usuário (por email). Útil para testar o texto
  // ou reenviar manualmente. Respeita a trava: só envia se ainda não foi enviada;
  // com ?force=1 zera a trava antes (para reteste).
  app.post("/api/internal/send-welcome", async (req, reply) => {
    const q = req.query as { email?: string; force?: string };
    if (!q.email) return reply.code(400).send({ error: "informe ?email=" });
    const user = await one<{ id: string }>(
      "SELECT id FROM public.users WHERE email = $1", [q.email],
    );
    if (!user) return reply.code(404).send({ error: "usuário não encontrado" });
    if (q.force === "1") {
      const { query } = await import("../db");
      await query("UPDATE public.profiles SET welcome_sent_at = NULL WHERE id = $1", [user.id]);
    }
    await sendWelcomeMessage(user.id);
    return reply.send({ ok: true });
  });

  // Provisiona/atualiza a conta administradora (senha vem do server.env, não da
  // requisição). Torna essa conta a ÚNICA admin. Idempotente.
  app.post("/api/internal/provision-admin", async (_req, reply) => {
    try {
      const result = await provisionAdmin();
      return reply.send({ ok: true, ...result });
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });
}
