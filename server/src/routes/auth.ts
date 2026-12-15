import type { FastifyInstance } from "fastify";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { withTransaction, one, query, isUniqueViolation } from "../db";
import { hashPassword, verifyPassword } from "../auth/password";
import { signToken } from "../auth/jwt";
import { authenticate } from "../auth/middleware";
import { checkRateLimit } from "../lib/ratelimit";
import { logSystem } from "../lib/syslog";
import { normalizeBRPhone, phoneCandidates } from "../lib/phone";
import { normalizeCpf } from "../lib/cpf";
import { titleCaseName } from "../lib/names";
import { sendWhatsApp } from "../whatsapp/baileys";

// Localiza um usuário por e-mail OU telefone (para a recuperação de senha).
async function findUserByIdentifier(identifier: string): Promise<
  { id: string; phone_number: string | null; wa_jid: string | null; full_name: string | null } | null
> {
  if (identifier.includes("@")) {
    return one(
      `SELECT u.id, p.phone_number, p.wa_jid, p.full_name
       FROM public.users u JOIN public.profiles p ON p.id = u.id
       WHERE lower(u.email) = lower($1)`,
      [identifier],
    );
  }
  const e164 = normalizeBRPhone(identifier);
  const candidates = phoneCandidates(e164 || identifier);
  return one(
    `SELECT u.id, p.phone_number, p.wa_jid, p.full_name
     FROM public.users u JOIN public.profiles p ON p.id = u.id
     WHERE p.phone_number = ANY($1) LIMIT 1`,
    [candidates],
  );
}

// Mascara o telefone para dar pista ao usuário sem expor o número inteiro.
function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, "");
  return d.length >= 4 ? `••••••${d.slice(-4)}` : "••••";
}

const registerSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(200),
  full_name: z.string().trim().min(1).max(120),
  cpf: z.string().trim().min(11).max(14),
  birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data de nascimento inválida"),
  phone_number: z
    .string()
    .trim()
    .regex(/^\+?\d{10,15}$/, "phone_number deve ser E.164"),
});

const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(200),
});

interface ProfileRow {
  id: string;
  full_name: string | null;
  assistant_name: string | null;
  phone_number: string | null;
  cpf: string | null;
  birth_date: string | null;
  avatar_url: string | null;
  subscription_status: string;
  next_billing_date: string | null;
  created_at: string;
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  // ---------- Registro ----------
  app.post("/api/auth/register", async (req, reply) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const { email, password, full_name, birth_date } = parsed.data;
    // Canoniza o telefone (E.164 com nono dígito) já no cadastro.
    const phone_number = normalizeBRPhone(parsed.data.phone_number);
    if (!phone_number) {
      return reply.code(400).send({ error: "Número de WhatsApp inválido." });
    }
    // CPF: valida os dígitos verificadores e guarda só os 11 dígitos.
    const cpf = normalizeCpf(parsed.data.cpf);
    if (!cpf) {
      return reply.code(400).send({ error: "CPF inválido." });
    }

    const ip = req.ip || "unknown";
    if (!(await checkRateLimit("register", ip, 10, 3600))) {
      return reply.code(429).send({ error: "Muitas tentativas. Tente mais tarde." });
    }

    const password_hash = await hashPassword(password);

    try {
      const user = await withTransaction(async (client) => {
        const u = await client.query<{ id: string; email: string }>(
          "INSERT INTO public.users (email, password_hash) VALUES ($1, $2) RETURNING id, email",
          [email.toLowerCase(), password_hash],
        );
        const userId = u.rows[0].id;
        // Cria o profile (o trigger seed_default_categories popula categorias).
        await client.query(
          `INSERT INTO public.profiles (id, full_name, phone_number, cpf, birth_date, subscription_status)
           VALUES ($1, $2, $3, $4, $5, 'trial')`,
          [userId, titleCaseName(full_name), phone_number, cpf, birth_date],
        );
        return { id: userId, email: u.rows[0].email };
      });

      await logSystem("auth", "info", "Novo cadastro", { email }, user.id);
      const token = signToken({ sub: user.id, email: user.email });
      return reply.code(201).send({ token, user });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return reply.code(409).send({ error: "E-mail, CPF ou telefone já cadastrado" });
      }
      req.log.error({ err }, "Falha no registro");
      return reply.code(500).send({ error: "Erro ao criar conta" });
    }
  });

  // ---------- Login ----------
  app.post("/api/auth/login", async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos" });
    }
    const { email, password } = parsed.data;

    const ip = req.ip || "unknown";
    if (!(await checkRateLimit("login", ip, 20, 900))) {
      return reply.code(429).send({ error: "Muitas tentativas. Tente mais tarde." });
    }

    const user = await one<{ id: string; email: string; password_hash: string }>(
      "SELECT id, email, password_hash FROM public.users WHERE lower(email) = lower($1)",
      [email],
    );
    // Sempre roda verify (mesmo sem usuário) para não vazar timing de existência.
    const ok = user
      ? await verifyPassword(password, user.password_hash)
      : await verifyPassword(password, "$2a$12$0I3Ey5vreTixGhyqOXws1OTx4td6wPrrx2wCKIrx9y7gOIQgat5RS");
    if (!user || !ok) {
      return reply.code(401).send({ error: "E-mail ou senha inválidos" });
    }

    const token = signToken({ sub: user.id, email: user.email });
    return reply.send({ token, user: { id: user.id, email: user.email } });
  });

  // ---------- Esqueci minha senha: envia um código no WhatsApp ----------
  app.post("/api/auth/forgot-password", async (req, reply) => {
    const parsed = z.object({ identifier: z.string().trim().min(3).max(255) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Informe seu e-mail ou WhatsApp." });

    const ip = req.ip || "unknown";
    if (!(await checkRateLimit("forgot-password", ip, 5, 900))) {
      return reply.code(429).send({ error: "Muitas tentativas. Tente mais tarde." });
    }
    // Resposta genérica sempre (não revela se a conta existe).
    const generic = { ok: true, message: "Se houver uma conta com WhatsApp cadastrado, enviamos um código por lá." };

    const user = await findUserByIdentifier(parsed.data.identifier);
    if (!user || !user.phone_number) {
      await logSystem("forgot-password", "info", "Solicitação sem conta/telefone", {});
      return reply.send(generic);
    }
    // Limita por usuário para não permitir flood de códigos.
    if (!(await checkRateLimit("forgot-password-user", user.id, 3, 900))) {
      return reply.send(generic);
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const codeHash = await hashPassword(code);
    await query(
      "INSERT INTO public.password_resets (user_id, code_hash, expires_at) VALUES ($1, $2, now() + interval '15 minutes')",
      [user.id, codeHash],
    );
    const nome = user.full_name?.trim().split(/\s+/)[0];
    const msg = [
      `🔐 *CSA-Infra+ Money* — recuperação de senha`,
      "",
      `${nome ? nome + ", o" : "O"} seu código é: *${code}*`,
      "Vale por 15 minutos. Se não foi você que pediu, ignore esta mensagem.",
    ].join("\n");
    await sendWhatsApp(user.phone_number, msg, user.wa_jid).catch(() => {});
    await logSystem("forgot-password", "info", "Código de recuperação enviado", {}, user.id);
    return reply.send({ ...generic, sent: true, hint: maskPhone(user.phone_number) });
  });

  // ---------- Redefinir a senha com o código ----------
  app.post("/api/auth/reset-password", async (req, reply) => {
    const parsed = z.object({
      identifier: z.string().trim().min(3).max(255),
      code: z.string().trim().regex(/^\d{6}$/, "Código de 6 dígitos"),
      new_password: z.string().min(8).max(200),
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos" });

    const ip = req.ip || "unknown";
    if (!(await checkRateLimit("reset-password", ip, 10, 900))) {
      return reply.code(429).send({ error: "Muitas tentativas. Tente mais tarde." });
    }
    const invalid = { error: "Código inválido ou expirado." };
    const user = await findUserByIdentifier(parsed.data.identifier);
    if (!user) return reply.code(400).send(invalid);

    const reset = await one<{ id: string; code_hash: string; attempts: number }>(
      `SELECT id, code_hash, attempts FROM public.password_resets
       WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1`,
      [user.id],
    );
    if (!reset) return reply.code(400).send(invalid);
    if (reset.attempts >= 5) {
      await query("UPDATE public.password_resets SET used_at = now() WHERE id = $1", [reset.id]);
      return reply.code(400).send({ error: "Muitas tentativas neste código. Solicite um novo." });
    }
    const ok = await verifyPassword(parsed.data.code, reset.code_hash);
    if (!ok) {
      await query("UPDATE public.password_resets SET attempts = attempts + 1 WHERE id = $1", [reset.id]);
      return reply.code(400).send(invalid);
    }

    const newHash = await hashPassword(parsed.data.new_password);
    await withTransaction(async (client) => {
      await client.query("UPDATE public.users SET password_hash = $2, password_changed_at = now() WHERE id = $1", [user.id, newHash]);
      await client.query("UPDATE public.password_resets SET used_at = now() WHERE id = $1", [reset.id]);
    });
    await logSystem("reset-password", "warn", "Senha redefinida via WhatsApp", {}, user.id);
    return reply.send({ ok: true });
  });

  // ---------- Trocar a senha (autenticado: senha atual → nova) ----------
  app.post("/api/auth/change-password", { preHandler: authenticate }, async (req, reply) => {
    const parsed = z.object({
      current_password: z.string().min(1).max(200),
      new_password: z.string().min(8).max(200),
    }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Dados inválidos" });

    const userId = req.authUser!.id;
    if (!(await checkRateLimit("change-password", userId, 5, 900))) {
      return reply.code(429).send({ error: "Muitas tentativas. Tente mais tarde." });
    }

    const user = await one<{ password_hash: string }>(
      "SELECT password_hash FROM public.users WHERE id = $1",
      [userId],
    );
    if (!user || !(await verifyPassword(parsed.data.current_password, user.password_hash))) {
      return reply.code(401).send({ error: "Senha atual incorreta." });
    }
    if (await verifyPassword(parsed.data.new_password, user.password_hash)) {
      return reply.code(400).send({ error: "A nova senha deve ser diferente da atual." });
    }

    const newHash = await hashPassword(parsed.data.new_password);
    await query(
      "UPDATE public.users SET password_hash = $2, password_changed_at = now() WHERE id = $1",
      [userId, newHash],
    );
    await logSystem("change-password", "warn", "Senha alterada pelo próprio usuário", {}, userId);
    return reply.send({ ok: true });
  });

  // ---------- Sessão atual ----------
  app.get("/api/auth/me", { preHandler: authenticate }, async (req, reply) => {
    const profile = await one<ProfileRow>(
      `SELECT id, full_name, assistant_name, phone_number, cpf,
              to_char(birth_date,'YYYY-MM-DD') AS birth_date,
              avatar_url, subscription_status, next_billing_date, created_at
       FROM public.profiles WHERE id = $1`,
      [req.authUser!.id],
    );
    const isAdmin = await one<{ ok: boolean }>(
      "SELECT public.has_role($1, 'admin') AS ok",
      [req.authUser!.id],
    );
    return reply.send({
      user: req.authUser,
      profile,
      is_admin: Boolean(isAdmin?.ok),
    });
  });
}
