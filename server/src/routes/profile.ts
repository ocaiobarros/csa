import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { one, query, isUniqueViolation } from "../db";
import { authenticate } from "../auth/middleware";
import { verifyPassword } from "../auth/password";
import { normalizeBRPhone } from "../lib/phone";
import { normalizeCpf } from "../lib/cpf";
import { titleCaseName } from "../lib/names";
import { deleteAllUserDocuments } from "../lib/storage";
import { logSystem } from "../lib/syslog";

const updateSchema = z.object({
  full_name: z.string().trim().min(1).max(120).optional(),
  // Nome do assistente (ex.: "Valquíria"). Opcional; null limpa. Só letras/espaços,
  // curto — é um vocativo, não texto livre.
  assistant_name: z.string().trim().min(1).max(30).regex(/^\p{L}[\p{L} '-]*$/u, "Nome inválido").nullable().optional(),
  cpf: z.string().trim().min(11).max(14).optional(),
  birth_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida").nullable().optional(),
  phone_number: z
    .string()
    .trim()
    .regex(/^\+?\d{10,15}$/, "phone_number deve ser E.164")
    .nullable()
    .optional(),
  avatar_url: z.string().url().max(500).nullable().optional(),
  opening_balance: z.number().min(-1_000_000_000).max(1_000_000_000).optional(),
  timezone: z.string().trim().max(60).optional(), // IANA (ex.: America/Sao_Paulo) — para lembretes na hora local
});

const RETURNING = `id, full_name, assistant_name, phone_number, cpf,
  to_char(birth_date,'YYYY-MM-DD') AS birth_date,
  avatar_url, subscription_status, next_billing_date, opening_balance::float AS opening_balance, timezone, created_at`;

export async function profileRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);

  app.get("/api/profile", async (req, reply) => {
    const row = await one(
      `SELECT id, full_name, assistant_name, phone_number, cpf,
              to_char(birth_date,'YYYY-MM-DD') AS birth_date,
              avatar_url, subscription_status, next_billing_date, mp_subscription_id,
              opening_balance::float AS opening_balance, created_at
       FROM public.profiles WHERE id = $1`,
      [req.authUser!.id],
    );
    if (!row) return reply.code(404).send({ error: "Perfil não encontrado" });
    return reply.send({ profile: row });
  });

  app.patch("/api/profile", async (req, reply) => {
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const fields = parsed.data as Record<string, unknown>;
    // Telefone canônico (E.164 com o nono dígito).
    if (typeof fields.phone_number === "string") {
      const norm = normalizeBRPhone(fields.phone_number);
      if (!norm) return reply.code(400).send({ error: "Telefone inválido. Use DDD + número." });
      fields.phone_number = norm;
    }
    // CPF: valida os dígitos verificadores e guarda só os 11 dígitos.
    if (typeof fields.cpf === "string") {
      const cpf = normalizeCpf(fields.cpf);
      if (!cpf) return reply.code(400).send({ error: "CPF inválido." });
      fields.cpf = cpf;
    }
    // Nome: Title Case, independente de como foi digitado.
    if (typeof fields.full_name === "string") {
      fields.full_name = titleCaseName(fields.full_name);
    }
    const keys = Object.keys(fields);
    if (keys.length === 0) return reply.code(400).send({ error: "Nada para atualizar" });

    const sets: string[] = [];
    const params: unknown[] = [];
    for (const k of keys) {
      params.push(fields[k]);
      sets.push(`${k} = $${params.length}`);
    }
    params.push(req.authUser!.id);
    try {
      const row = await one(
        `UPDATE public.profiles SET ${sets.join(", ")}
         WHERE id = $${params.length}
         RETURNING ${RETURNING}`,
        params,
      );
      return reply.send({ profile: row });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return reply.code(409).send({ error: "CPF ou telefone já utilizado por outra conta" });
      }
      throw err;
    }
  });

  // Exclusão da própria conta (LGPD — direito à eliminação). Apaga TUDO: login,
  // perfil, dados e arquivos. Exige a senha atual como confirmação.
  app.delete("/api/profile", async (req, reply) => {
    const parsed = z.object({ password: z.string().min(1).max(200) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "Confirme com sua senha." });

    const userId = req.authUser!.id;
    const user = await one<{ password_hash: string }>(
      "SELECT password_hash FROM public.users WHERE id = $1",
      [userId],
    );
    if (!user || !(await verifyPassword(parsed.data.password, user.password_hash))) {
      return reply.code(401).send({ error: "Senha incorreta." });
    }
    try { deleteAllUserDocuments(userId); } catch { /* best-effort */ }
    // ON DELETE CASCADE em users remove profile + todos os dados do usuário.
    await query("DELETE FROM public.users WHERE id = $1", [userId]);
    await logSystem("profile", "warn", "Conta excluída pelo próprio usuário", {}, userId);
    return reply.send({ ok: true });
  });
}
