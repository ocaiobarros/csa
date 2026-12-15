// E2E das rotas de Integrações (Google Agenda). Sem GOOGLE_CLIENT_ID → "não
// configurado". Exige DATABASE_URL de teste. Não chama o Google (offline-safe).
import Fastify from "fastify";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { config } from "../src/config";
import { query, one, pool } from "../src/db";
import { integrationsRoutes } from "../src/routes/integrations";

let fail = 0;
const ck = (c: boolean, m: string) => { console.log(`${c ? "PASS" : "FAIL"}: ${m}`); if (!c) fail++; };

(async () => {
  const app = Fastify();
  await app.register(integrationsRoutes);
  await app.ready();
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`ig-${randomUUID().slice(0, 8)}@example.invalid`]);
  await query(`INSERT INTO profiles (id,full_name,subscription_status) VALUES ($1,'A','active')`, [u!.id]);
  const auth = { authorization: `Bearer ${jwt.sign({ sub: u!.id, email: "x" }, config.jwtSecret, { expiresIn: "5m" })}` };
  try {
    const st = await app.inject({ method: "GET", url: "/api/integrations", headers: auth });
    const g = st.json().google;
    ck(st.statusCode === 200 && g.configured === false && g.connected === false, `status: configured=${g.configured} connected=${g.connected}`);
    ck((await app.inject({ method: "GET", url: "/api/integrations/google/connect", headers: auth })).statusCode === 503, "connect sem credencial → 503");
    ck((await app.inject({ method: "POST", url: "/api/integrations/google/sync", headers: auth, payload: {} })).statusCode === 400, "sync sem conectar → 400");
    ck((await app.inject({ method: "GET", url: "/api/integrations" })).statusCode === 401, "sem token → 401");
    // callback com state inválido → redireciona pra /integracoes?google=erro (não explode).
    const cb = await app.inject({ method: "GET", url: "/api/integrations/google/callback?code=x&state=invalido" });
    ck(cb.statusCode === 302 && (cb.headers.location as string).includes("google=erro"), "callback state inválido → redirect erro");
  } finally {
    await query(`DELETE FROM google_integration WHERE user_id=$1`, [u!.id]).catch(() => {});
    await query(`DELETE FROM profiles WHERE id=$1`, [u!.id]).catch(() => {});
    await query(`DELETE FROM users WHERE id=$1`, [u!.id]).catch(() => {});
    await app.close();
  }
  console.log(fail === 0 ? "\nINTEGRAÇÕES (Google Agenda): TODOS PASSARAM ✅" : `\n${fail} FALHA(S) ❌`);
  await pool.end();
  process.exit(fail === 0 ? 0 : 1);
})();
