import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query } from "../db";
import { checkRateLimit } from "../lib/ratelimit";
import { verifyToken } from "../auth/jwt";
import { logSystem } from "../lib/syslog";

const schema = z.object({
  policy_version: z.number().int().min(0).max(100000),
  anon_id: z.string().trim().max(64).optional(),
  choices: z.object({
    necessary: z.literal(true),
    analytics: z.boolean(),
    marketing: z.boolean(),
  }),
});

// Registro de consentimento de cookies (LGPD). PÚBLICO — a escolha acontece antes
// do login. Guarda data, versão, escolhas, IP e user-agent como prova. Se houver
// um JWT válido no cabeçalho, associa ao usuário (best-effort, sem exigir login).
export async function consentRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/consent", async (req, reply) => {
    const ip = req.ip || "unknown";
    if (!(await checkRateLimit("consent", ip, 20, 60))) {
      return reply.code(429).send({ error: "Muitas requisições. Tente em instantes." });
    }
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos" });

    let userId: string | null = null;
    const auth = req.headers.authorization;
    if (auth?.startsWith("Bearer ")) {
      const payload = verifyToken(auth.slice(7));
      if (payload?.sub) userId = payload.sub;
    }
    const ua = String(req.headers["user-agent"] ?? "").slice(0, 400);

    try {
      await query(
        `INSERT INTO public.consent_logs (user_id, anon_id, policy_version, choices, ip, user_agent)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
        [userId, parsed.data.anon_id ?? null, parsed.data.policy_version, JSON.stringify(parsed.data.choices), ip, ua],
      );
    } catch (err) {
      // FK inválida (usuário excluído) ou banco fora: grava sem vínculo para não perder a prova.
      try {
        await query(
          `INSERT INTO public.consent_logs (anon_id, policy_version, choices, ip, user_agent)
           VALUES ($1, $2, $3::jsonb, $4, $5)`,
          [parsed.data.anon_id ?? null, parsed.data.policy_version, JSON.stringify(parsed.data.choices), ip, ua],
        );
      } catch (err2) {
        await logSystem("consent", "error", "Falha ao registrar consentimento", { error: (err2 as Error).message });
        return reply.code(500).send({ error: "Não consegui registrar agora" });
      }
    }
    return reply.send({ ok: true });
  });
}
