// Camada CENTRAL de compartilhamento granular (MF-012). Toda a autorização de
// "compartilhado comigo" passa por aqui — nunca `user_id = me OR member` espalhado
// pelas rotas (evita esquecer um caminho e vazar acesso). Modelo aditivo: o dono
// continua sendo o user_id do recurso; resource_shares concede viewer/editor a outro.
import { query, one } from "../db";

// Executor mínimo aceito por auditShare/revokeAllSharesFor: o pool (default) OU um
// client de transação (withTransaction) — para auditoria atômica com a mutação.
type Exec = { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }> };

export type ShareRole = "viewer" | "editor";
export type EffectiveRole = "owner" | ShareRole;

// Tipos compartilháveis: mapa type → tabela e coluna de dono. Whitelist explícita —
// só o que está aqui pode ser compartilhado (fecha injeção de tipo/tabela).
export const SHAREABLE: Record<string, { table: string; ownerCol: string }> = {
  note: { table: "notes", ownerCol: "user_id" },
  project: { table: "projects", ownerCol: "user_id" },
  commitment: { table: "commitments", ownerCol: "user_id" },
  // Conta: compartilhar expõe SÓ o registro da conta (nome/saldo). As transações
  // continuam privadas (rota própria, user_id-only) — compartilhar conta ≠ dar acesso
  // aos lançamentos/import/exclusão (recomendação do Codex).
  account: { table: "accounts", ownerCol: "user_id" },
};

export function isShareable(type: string): boolean {
  return Object.prototype.hasOwnProperty.call(SHAREABLE, type);
}

// Nome de tipo seguro para embutir em SQL literal (defesa; o type é constante do código).
function safeType(type: string): string {
  if (!isShareable(type)) throw new Error(`tipo não compartilhável: ${type}`);
  return type.replace(/[^a-z_]/gi, "");
}

/** Condição SQL de LEITURA para LIST: dono OU compartilhado comigo (viewer+).
 *  `ownerColExpr`/`idColExpr` = colunas do recurso; `meParam`/`sharedParam` = placeholders
 *  ($N). `sharedParam` recebe o array de sharedResourceIds. */
export function ownedOrSharedSql(ownerColExpr: string, idColExpr: string, meParam: string, sharedParam: string): string {
  return `(${ownerColExpr}=${meParam} OR ${idColExpr} = ANY(${sharedParam}::uuid[]))`;
}

/** Condição SQL ATÔMICA de ESCRITA (para UPDATE): dono OU editor ativo. */
export function writeAuthSql(type: string, ownerColExpr: string, idParam: string, meParam: string): string {
  const t = safeType(type);
  return `(${ownerColExpr}=${meParam} OR EXISTS (
    SELECT 1 FROM public.resource_shares s
     WHERE s.resource_type='${t}' AND s.resource_id=${idParam}
       AND s.member_user_id=${meParam} AND s.role='editor' AND s.status='active'))`;
}

/** O recurso existe e pertence a este usuário (é o dono)? */
export async function ownsResource(userId: string, type: string, resourceId: string): Promise<boolean> {
  const cfg = SHAREABLE[type];
  if (!cfg) return false;
  const r = await one<{ ok: number }>(
    `SELECT 1 AS ok FROM public.${cfg.table} WHERE id=$1 AND ${cfg.ownerCol}=$2`,
    [resourceId, userId],
  );
  return !!r;
}

/** IDs de um tipo compartilhados ATIVAMENTE com o usuário (qualquer papel = viewer+). */
export async function sharedResourceIds(userId: string, type: string): Promise<string[]> {
  if (!isShareable(type)) return []; // tipo fora da whitelist → nenhum share reconhecido
  const { rows } = await query<{ resource_id: string }>(
    `SELECT resource_id FROM public.resource_shares
      WHERE member_user_id=$1 AND resource_type=$2 AND status='active'`,
    [userId, type],
  );
  return rows.map((r) => r.resource_id);
}

/** Papel EFETIVO do usuário sobre o recurso: owner | editor | viewer | null (sem acesso). */
export async function roleOn(userId: string, type: string, resourceId: string): Promise<EffectiveRole | null> {
  if (!isShareable(type)) return null; // tipo fora da whitelist → sem acesso reconhecido
  if (await ownsResource(userId, type, resourceId)) return "owner";
  const r = await one<{ role: ShareRole }>(
    `SELECT role FROM public.resource_shares
      WHERE resource_type=$1 AND resource_id=$2 AND member_user_id=$3 AND status='active'`,
    [type, resourceId, userId],
  );
  return r?.role ?? null;
}

/** Pode LER (dono ou qualquer compartilhamento ativo). */
export async function canRead(userId: string, type: string, resourceId: string): Promise<boolean> {
  return (await roleOn(userId, type, resourceId)) !== null;
}

/** Pode ESCREVER (dono ou editor — nunca viewer). */
export async function canWrite(userId: string, type: string, resourceId: string): Promise<boolean> {
  const role = await roleOn(userId, type, resourceId);
  return role === "owner" || role === "editor";
}

/** Registra a trilha de auditoria (share/revoke/role_change). `exec` opcional =
 *  client de transação (auditoria ATÔMICA com a mutação); default = pool. */
export async function auditShare(
  actorUserId: string, type: string, resourceId: string, action: string,
  targetUserId: string | null, detail: Record<string, unknown> = {}, exec: Exec = { query },
): Promise<void> {
  await exec.query(
    `INSERT INTO public.share_audit (resource_type, resource_id, actor_user_id, target_user_id, action, detail)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [type, resourceId, actorUserId, targetUserId, action, JSON.stringify(detail)],
  );
}

/** Revoga TODOS os compartilhamentos ativos de um recurso — chamado no hard-delete do
 *  recurso (evita share órfão, já que resource_id é polimórfico e não tem FK). */
export async function revokeAllSharesFor(actorUserId: string, type: string, resourceId: string, exec: Exec = { query }): Promise<void> {
  const { rowCount } = await exec.query(
    `UPDATE public.resource_shares SET status='revoked', revoked_at=now(), updated_at=now()
      WHERE resource_type=$1 AND resource_id=$2 AND status='active'`,
    [type, resourceId],
  );
  if ((rowCount ?? 0) > 0) await auditShare(actorUserId, type, resourceId, "revoke_all", null, { on: "delete" }, exec);
}
