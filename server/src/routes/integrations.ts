// Integrações externas. Hoje: Google Agenda (push app → Google). O connect devolve a
// URL de consentimento (o front navega o browser pra ela); o callback (público, sem
// header de auth — vem do redirect do Google) troca o código, guarda os tokens e
// dispara a 1ª sincronização. Sem GOOGLE_CLIENT_ID/SECRET → "não configurado".
import type { FastifyInstance } from "fastify";
import jwt from "jsonwebtoken";
import { config } from "../config";
import { query, one } from "../db";
import { authenticate } from "../auth/middleware";
import { logSystem } from "../lib/syslog";
import { consentUrl, exchangeCode, getUserEmail, googleConfigured, revokeToken } from "../lib/googleCalendar";
import { syncUserToGoogle } from "../lib/googleSync";

export async function integrationsRoutes(app: FastifyInstance): Promise<void> {
  // Status de todas as integrações do usuário.
  app.get("/api/integrations", { preHandler: authenticate }, async (req, reply) => {
    const g = await one<{ calendar_email: string | null; last_sync_at: string | null; connected_at: string }>(
      "SELECT calendar_email, last_sync_at, connected_at FROM public.google_integration WHERE user_id=$1", [req.authUser!.id]);
    return reply.send({
      google: {
        configured: googleConfigured(),
        connected: !!g,
        email: g?.calendar_email ?? null,
        last_sync_at: g?.last_sync_at ?? null,
        connected_at: g?.connected_at ?? null,
      },
    });
  });

  // Início do OAuth: devolve a URL de consentimento (state = JWT curto com o user).
  app.get("/api/integrations/google/connect", { preHandler: authenticate }, async (req, reply) => {
    if (!googleConfigured()) return reply.code(503).send({ error: "Integração do Google não configurada no servidor." });
    const state = jwt.sign({ sub: req.authUser!.id, p: "gcal" }, config.jwtSecret, { expiresIn: "10m" });
    return reply.send({ url: consentUrl(state) });
  });

  // Callback do Google (browser redirect — SEM auth header; identidade vem do state).
  app.get("/api/integrations/google/callback", async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string };
    const back = (s: string) => reply.redirect(`${config.publicUrl.replace(/\/$/, "")}/integracoes?google=${s}`);
    if (q.error || !q.code || !q.state) return back("erro");
    let userId: string;
    try {
      const dec = jwt.verify(q.state, config.jwtSecret) as { sub?: string; p?: string };
      if (dec.p !== "gcal" || !dec.sub) throw new Error("state inválido");
      userId = dec.sub;
    } catch { return back("erro"); }
    try {
      const t = await exchangeCode(q.code);
      const accessToken = t.access_token as string;
      const refreshToken = t.refresh_token as string | undefined;
      if (!refreshToken) return back("sem_refresh"); // reconsentir (prompt=consent garante)
      const email = await getUserEmail(accessToken).catch(() => null);
      const expiry = new Date(Date.now() + (Number(t.expires_in) || 3500) * 1000).toISOString();
      await query(
        `INSERT INTO public.google_integration (user_id, refresh_token, access_token, token_expiry, calendar_email, connected_at)
         VALUES ($1,$2,$3,$4,$5, now())
         ON CONFLICT (user_id) DO UPDATE SET refresh_token=EXCLUDED.refresh_token, access_token=EXCLUDED.access_token,
           token_expiry=EXCLUDED.token_expiry, calendar_email=EXCLUDED.calendar_email, connected_at=now()`,
        [userId, refreshToken, accessToken, expiry, email]);
      void syncUserToGoogle(userId).catch(() => {}); // 1ª sync em background
      await logSystem("integrations", "info", "Google Agenda conectado", { email }, userId);
      return back("connected");
    } catch (e) {
      await logSystem("integrations", "error", "Falha no callback Google", { error: (e as Error).message }, userId);
      return back("erro");
    }
  });

  // Sincroniza agora (botão).
  app.post("/api/integrations/google/sync", { preHandler: authenticate }, async (req, reply) => {
    const connected = await one("SELECT 1 FROM public.google_integration WHERE user_id=$1", [req.authUser!.id]);
    if (!connected) return reply.code(400).send({ error: "Google Agenda não conectado." });
    const r = await syncUserToGoogle(req.authUser!.id);
    return reply.send({ ok: true, ...r });
  });

  // Desconectar (revoga no Google + apaga tokens e o mapa de eventos).
  app.delete("/api/integrations/google", { preHandler: authenticate }, async (req, reply) => {
    const row = await one<{ refresh_token: string }>("SELECT refresh_token FROM public.google_integration WHERE user_id=$1", [req.authUser!.id]);
    if (row) await revokeToken(row.refresh_token).catch(() => {});
    await query("DELETE FROM public.google_synced_events WHERE user_id=$1", [req.authUser!.id]);
    await query("DELETE FROM public.google_integration WHERE user_id=$1", [req.authUser!.id]);
    return reply.send({ ok: true });
  });
}
