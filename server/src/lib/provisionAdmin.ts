// Provisiona a conta administradora do sistema a partir de variáveis de ambiente
// (a senha NUNCA transita por chat/URL — vem do server.env, via nano). Torna essa
// conta a ÚNICA admin: concede o papel a ela e o remove de qualquer outra.
//
// Lê do ambiente:
//   ADMIN_EMAIL              (padrão: )
//   ADMIN_BOOTSTRAP_PASSWORD (obrigatória; mín. 8 caracteres)

import { withTransaction } from "../db";
import { hashPassword } from "../auth/password";
import { logSystem } from "./syslog";

export interface ProvisionResult {
  admin_email: string;
  admin_id: string;
  created: boolean;
  demoted_count: number;
}

export async function provisionAdmin(): Promise<ProvisionResult> {
  const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = process.env.ADMIN_BOOTSTRAP_PASSWORD || "";
  if (password.length < 8) {
    throw new Error("ADMIN_BOOTSTRAP_PASSWORD ausente ou curta (defina no server.env, mín. 8 caracteres, e reinicie).");
  }
  const passwordHash = await hashPassword(password);

  const result = await withTransaction(async (client) => {
    // Upsert do usuário admin (cria ou apenas atualiza a senha).
    const existing = await client.query<{ id: string }>(
      "SELECT id FROM public.users WHERE lower(email) = $1",
      [email],
    );
    let adminId: string;
    let created = false;
    if (existing.rows[0]) {
      adminId = existing.rows[0].id;
      await client.query("UPDATE public.users SET password_hash = $2 WHERE id = $1", [adminId, passwordHash]);
      // Garante o profile (conta de sistema: sem CPF/telefone, assinatura inativa).
      await client.query(
        `INSERT INTO public.profiles (id, full_name, subscription_status)
         VALUES ($1, 'Administrador', 'inactive')
         ON CONFLICT (id) DO NOTHING`,
        [adminId],
      );
    } else {
      const u = await client.query<{ id: string }>(
        "INSERT INTO public.users (email, password_hash) VALUES ($1, $2) RETURNING id",
        [email, passwordHash],
      );
      adminId = u.rows[0].id;
      created = true;
      await client.query(
        `INSERT INTO public.profiles (id, full_name, subscription_status)
         VALUES ($1, 'Administrador', 'inactive')`,
        [adminId],
      );
    }

    // Concede o papel admin a essa conta...
    await client.query(
      "INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin') ON CONFLICT (user_id, role) DO NOTHING",
      [adminId],
    );
    // ...e remove de todas as outras (garante admin ÚNICO).
    const demoted = await client.query(
      "DELETE FROM public.user_roles WHERE role = 'admin' AND user_id <> $1 RETURNING user_id",
      [adminId],
    );

    return { admin_email: email, admin_id: adminId, created, demoted_count: demoted.rowCount ?? 0 };
  });

  await logSystem("provision-admin", "info", "Conta administradora provisionada",
    { admin_email: result.admin_email, created: result.created, demoted_count: result.demoted_count }, result.admin_id);
  return result;
}
