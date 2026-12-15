import type { FastifyReply, FastifyRequest } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { verifyToken } from "./jwt";
import { one } from "../db";
import { config } from "../config";

// Usuário autenticado anexado à request.
export interface AuthUser {
  id: string;
  email: string;
}

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

function bearer(req: FastifyRequest): string | null {
  const h = req.headers["authorization"];
  if (!h || Array.isArray(h)) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

// Comparação de segredo em tempo constante (evita timing attacks).
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

// preHandler: exige JWT válido. Popula req.authUser.
export async function authenticate(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = bearer(req);
  if (!token) {
    return reply.code(401).send({ error: "Não autenticado" });
  }
  const payload = verifyToken(token);
  if (!payload) {
    return reply.code(401).send({ error: "Token inválido ou expirado" });
  }
  // Confirma que o usuário ainda existe. TM-028: revoga tokens emitidos ANTES da
  // última troca de senha (reset/alteração invalidam sessões antigas).
  const user = await one<{ id: string; email: string; password_changed_at: Date | null }>(
    "SELECT id, email, password_changed_at FROM public.users WHERE id = $1",
    [payload.sub],
  );
  if (!user) {
    return reply.code(401).send({ error: "Usuário não encontrado" });
  }
  if (user.password_changed_at && payload.iat && payload.iat * 1000 < user.password_changed_at.getTime()) {
    return reply.code(401).send({ error: "Sessão expirada por troca de senha" });
  }
  req.authUser = { id: user.id, email: user.email };
}

// preHandler: exige autenticação + papel admin.
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  await authenticate(req, reply);
  if (reply.sent) return;
  const row = await one<{ ok: boolean }>(
    "SELECT public.has_role($1, 'admin') AS ok",
    [req.authUser!.id],
  );
  if (!row?.ok) {
    return reply.code(403).send({ error: "Acesso restrito a administradores" });
  }
}

// preHandler: exige assinatura ATIVA (recurso pago). Roda depois do
// `authenticate` (que popula req.authUser); confere o status no perfil.
export async function requireActiveSubscription(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.authUser) {
    return reply.code(401).send({ error: "Não autenticado" });
  }
  const row = await one<{ subscription_status: string }>(
    "SELECT subscription_status FROM public.profiles WHERE id = $1",
    [req.authUser.id],
  );
  if (row?.subscription_status !== "active") {
    return reply.code(403).send({
      error: "Este recurso é exclusivo para assinantes com plano ativo.",
      code: "subscription_required",
    });
  }
}

// preHandler: exige plano ativo apenas em MUTAÇÕES (POST/PATCH/DELETE).
// Leituras (GET) seguem livres — a página renderiza e mostra o aviso de upgrade;
// criar/editar/excluir exige assinatura ativa (recurso pago).
export async function requireActiveForMutations(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return;
  await requireActiveSubscription(req, reply);
}

// preHandler: endpoints internos (workers) acionados pelos systemd timers.
export async function requireCron(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const provided = req.headers["x-cron-secret"];
  const value = Array.isArray(provided) ? provided[0] : provided;
  if (!value || !config.cronSecret || !safeEqual(value, config.cronSecret)) {
    return reply.code(401).send({ error: "Não autorizado" });
  }
}

// preHandler: ingestão do bot WhatsApp (x-api-key).
export async function requireBotKey(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const provided = req.headers["x-api-key"];
  const value = Array.isArray(provided) ? provided[0] : provided;
  if (!config.botApiKey || !value || !safeEqual(value, config.botApiKey)) {
    return reply.code(401).send({ error: "Não autorizado" });
  }
}
