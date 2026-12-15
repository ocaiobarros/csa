// Condições de alerta operacional (§L) — sem plataforma pesada. Consultas baratas
// sobre o estado já persistido (import_jobs, outbox, pool, disco). Consumido por um
// endpoint interno e pelo ops-digest (WhatsApp do operador).

import { statfs } from "node:fs/promises";
import { one, pool } from "../db";
import { config } from "../config";

export type AlertLevel = "warning" | "critical";
export interface OpsAlert { level: AlertLevel; condition: string; value: string }
export interface OpsReport { alerts: OpsAlert[]; metrics: Record<string, number | string> }

/** Fração livre do filesystem de documentos (0..1) + status. */
export async function diskStatus(): Promise<{ freePct: number; status: "ok" | "warning" | "critical" }> {
  try {
    const st = await statfs(config.documents.dir);
    const freePct = st.blocks > 0 ? (Number(st.bavail) / Number(st.blocks)) * 100 : 100;
    const status = freePct < 5 ? "critical" : freePct < 15 ? "warning" : "ok";
    return { freePct: Math.round(freePct * 10) / 10, status };
  } catch {
    return { freePct: 100, status: "ok" };
  }
}

export async function checkOpsAlerts(): Promise<OpsReport> {
  const alerts: OpsAlert[] = [];
  const metrics: Record<string, number | string> = {};

  // 1) Job mais antigo na fila (worker parado? backlog?).
  const oldest = await one<{ age: number | null }>(
    "SELECT extract(epoch from (now()-min(queued_at)))::int age FROM public.import_jobs WHERE status='QUEUED'");
  const oldestAge = oldest?.age ?? 0;
  metrics.oldest_queued_s = oldestAge;
  if (oldestAge > 900) alerts.push({ level: "critical", condition: "oldest_job_age", value: `${oldestAge}s` });
  else if (oldestAge > 300) alerts.push({ level: "warning", condition: "oldest_job_age", value: `${oldestAge}s` });

  // 2) Pico de FAILED / REVIEW na última hora.
  const spikes = await one<{ failed: number; review: number }>(
    `SELECT count(*) FILTER (WHERE status='FAILED')::int failed,
            count(*) FILTER (WHERE status='REVIEW_REQUIRED')::int review
     FROM public.import_jobs WHERE finished_at > now() - interval '1 hour'`);
  metrics.failed_1h = spikes?.failed ?? 0; metrics.review_1h = spikes?.review ?? 0;
  if ((spikes?.failed ?? 0) > 10) alerts.push({ level: "warning", condition: "failed_spike_1h", value: String(spikes?.failed) });
  if ((spikes?.review ?? 0) > 20) alerts.push({ level: "warning", condition: "review_spike_1h", value: String(spikes?.review) });

  // 3) Backlog do outbox (notificações não entregues).
  const backlog = await one<{ c: number }>(
    "SELECT count(*)::int c FROM public.outbox_events WHERE status='pending' AND next_attempt_at < now()");
  metrics.outbox_backlog = backlog?.c ?? 0;
  if ((backlog?.c ?? 0) > 50) alerts.push({ level: "warning", condition: "outbox_backlog", value: String(backlog?.c) });

  // 4) Pool de conexões perto do limite (espera = saturação).
  metrics.pool_total = pool.totalCount; metrics.pool_idle = pool.idleCount; metrics.pool_waiting = pool.waitingCount;
  if (pool.waitingCount > 0) alerts.push({ level: "warning", condition: "db_pool_waiting", value: String(pool.waitingCount) });

  // 5) Disco.
  const disk = await diskStatus();
  metrics.disk_free_pct = disk.freePct;
  if (disk.status === "critical") alerts.push({ level: "critical", condition: "disk_low", value: `${disk.freePct}% livre` });
  else if (disk.status === "warning") alerts.push({ level: "warning", condition: "disk_low", value: `${disk.freePct}% livre` });

  return { alerts, metrics };
}
