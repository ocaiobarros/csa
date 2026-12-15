// E2E do compartilhamento granular (MF-012) aplicado a Notas. Usa app.inject
// (Fastify) — sem servidor externo. Cobre: dono compartilha; viewer vê mas NÃO
// edita; editor edita; revogação corta acesso; isolamento (não-membro); só o dono
// gerencia; auditoria registrada. Exige DATABASE_URL de um DB de teste com migrations.
import Fastify from "fastify";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { config } from "../src/config";
import { query, one, pool } from "../src/db";
import { noteRoutes } from "../src/routes/notes";
import { shareRoutes } from "../src/routes/shares";
import { projectRoutes } from "../src/routes/projects";
import { commitmentRoutes } from "../src/routes/commitments";

let fails = 0;
const check = (name: string, cond: boolean, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`);
  if (!cond) fails++;
};

async function mkUser(tag: string): Promise<{ id: string; email: string; jwt: string }> {
  const email = `${tag}-${randomUUID().slice(0, 8)}@example.invalid`;
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [email]);
  const id = u!.id;
  await query(`INSERT INTO profiles (id, full_name, subscription_status) VALUES ($1,$2,'active')`, [id, `Teste ${tag}`]);
  const token = jwt.sign({ sub: id, email }, config.jwtSecret, { expiresIn: "1h" });
  return { id, email, jwt: token };
}

(async () => {
  const app = Fastify();
  await app.register(noteRoutes);
  await app.register(shareRoutes);
  await app.register(projectRoutes);
  await app.register(commitmentRoutes);
  await app.ready();

  const owner = await mkUser("owner");
  const member = await mkUser("member");
  const outsider = await mkUser("outsider");
  const auth = (t: string) => ({ authorization: `Bearer ${t}` });
  const listNotes = async (t: string) => (await app.inject({ method: "GET", url: "/api/notes", headers: auth(t) })).json().notes as Array<{ id: string; role: string; is_owner: boolean; owner_name: string | null }>;

  try {
    // dono cria uma nota
    const created = (await app.inject({ method: "POST", url: "/api/notes", headers: auth(owner.jwt), payload: { title: "Plano", content: "conteúdo secreto" } })).json();
    const noteId = created.note.id as string;
    check("dono criou nota", !!noteId);

    // não-membro NÃO vê
    check("outsider não vê a nota", !(await listNotes(outsider.jwt)).some((n) => n.id === noteId));

    // dono compartilha como viewer
    const shareRes = await app.inject({ method: "POST", url: "/api/shares", headers: auth(owner.jwt), payload: { resource_type: "note", resource_id: noteId, email: member.email, role: "viewer" } });
    check("compartilhar retorna 201", shareRes.statusCode === 201, String(shareRes.statusCode));
    const shareId = shareRes.json().share.id as string;

    // membro vê como viewer
    const mList = await listNotes(member.jwt);
    const shared = mList.find((n) => n.id === noteId);
    check("membro vê a nota compartilhada", !!shared);
    check("papel do membro = viewer, não-dono, mostra dono", shared?.role === "viewer" && shared?.is_owner === false && !!shared?.owner_name, `role=${shared?.role}`);

    // viewer NÃO edita
    const denied = await app.inject({ method: "PATCH", url: `/api/notes/${noteId}`, headers: auth(member.jwt), payload: { content: "hackeado" } });
    check("viewer NÃO pode editar (404)", denied.statusCode === 404, String(denied.statusCode));
    const still = await one<{ content: string }>(`SELECT content FROM notes WHERE id=$1`, [noteId]);
    check("conteúdo intacto após tentativa do viewer", still?.content === "conteúdo secreto");

    // membro (viewer) NÃO pode compartilhar (não é dono)
    const notOwner = await app.inject({ method: "POST", url: "/api/shares", headers: auth(member.jwt), payload: { resource_type: "note", resource_id: noteId, email: outsider.email, role: "viewer" } });
    check("não-dono não compartilha (404)", notOwner.statusCode === 404, String(notOwner.statusCode));

    // dono promove a editor
    const promote = await app.inject({ method: "PATCH", url: `/api/shares/${shareId}`, headers: auth(owner.jwt), payload: { role: "editor" } });
    check("promover a editor 200", promote.statusCode === 200, String(promote.statusCode));

    // editor edita
    const edit = await app.inject({ method: "PATCH", url: `/api/notes/${noteId}`, headers: auth(member.jwt), payload: { content: "editado pelo editor" } });
    check("editor edita (200)", edit.statusCode === 200, String(edit.statusCode));
    const after = await one<{ content: string }>(`SELECT content FROM notes WHERE id=$1`, [noteId]);
    check("conteúdo atualizado pelo editor", after?.content === "editado pelo editor");

    // dono revoga
    const revoke = await app.inject({ method: "DELETE", url: `/api/shares/${shareId}`, headers: auth(owner.jwt) });
    check("revogar 200", revoke.statusCode === 200, String(revoke.statusCode));
    check("membro não vê mais após revogar", !(await listNotes(member.jwt)).some((n) => n.id === noteId));
    const deniedAgain = await app.inject({ method: "PATCH", url: `/api/notes/${noteId}`, headers: auth(member.jwt), payload: { content: "x" } });
    check("membro não edita mais após revogar (404)", deniedAgain.statusCode === 404, String(deniedAgain.statusCode));

    // auditoria: share + role_change + revoke
    const audit = await one<{ n: string }>(`SELECT count(*)::text n FROM share_audit WHERE resource_id=$1`, [noteId]);
    check("auditoria registrou 3 eventos (share/role_change/revoke)", audit?.n === "3", `n=${audit?.n}`);

    // ---- Extensão a PROJETOS: prova o padrão genérico (ownedOrSharedSql + writeAuthSql) ----
    const proj = (await app.inject({ method: "POST", url: "/api/projects", headers: auth(owner.jwt), payload: { name: "Projeto X" } })).json();
    const projId = proj.project.id as string;
    check("dono criou projeto", !!projId);
    const ps = await app.inject({ method: "POST", url: "/api/shares", headers: auth(owner.jwt), payload: { resource_type: "project", resource_id: projId, email: member.email, role: "editor" } });
    check("compartilhar projeto (editor) 201", ps.statusCode === 201, String(ps.statusCode));
    const pList = (await app.inject({ method: "GET", url: "/api/projects", headers: auth(member.jwt) })).json().projects as Array<{ id: string; role: string; is_owner: boolean }>;
    const sp = pList.find((p) => p.id === projId);
    check("membro vê o projeto compartilhado como editor", sp?.role === "editor" && sp?.is_owner === false, `role=${sp?.role}`);
    const pEdit = await app.inject({ method: "PATCH", url: `/api/projects/${projId}`, headers: auth(member.jwt), payload: { name: "Projeto X (editado)" } });
    check("editor edita o projeto (200)", pEdit.statusCode === 200, String(pEdit.statusCode));
    check("outsider não vê o projeto", !((await app.inject({ method: "GET", url: "/api/projects", headers: auth(outsider.jwt) })).json().projects as Array<{ id: string }>).some((p) => p.id === projId));
    const pDenied = await app.inject({ method: "PATCH", url: `/api/projects/${projId}`, headers: auth(outsider.jwt), payload: { name: "hack" } });
    check("outsider não edita o projeto (404)", pDenied.statusCode === 404, String(pDenied.statusCode));

    // /shared-with-me mostra o projeto; hard-delete do projeto REVOGA o share (sem stale).
    const swMe = (await app.inject({ method: "GET", url: "/api/shares/shared-with-me?resource_type=project", headers: auth(member.jwt) })).json().shares as Array<{ resource_id: string }>;
    check("shared-with-me mostra o projeto compartilhado", swMe.some((s) => s.resource_id === projId));
    await app.inject({ method: "DELETE", url: `/api/projects/${projId}`, headers: auth(owner.jwt) });
    const swAfter = (await app.inject({ method: "GET", url: "/api/shares/shared-with-me?resource_type=project", headers: auth(member.jwt) })).json().shares as Array<{ resource_id: string }>;
    check("hard-delete do projeto revoga o share (não vira stale)", !swAfter.some((s) => s.resource_id === projId));

    // ---- Compromisso: EDITOR edita (writeAuthSql), resync owner-aware ----
    const com = (await app.inject({ method: "POST", url: "/api/commitments", headers: auth(owner.jwt), payload: { title: "Reunião", commitment_type: "appointment", due_at: new Date(Date.now() + 86400000).toISOString() } })).json();
    const comId = com.commitment.id as string;
    check("dono criou compromisso", !!comId);
    await app.inject({ method: "POST", url: "/api/shares", headers: auth(owner.jwt), payload: { resource_type: "commitment", resource_id: comId, email: member.email, role: "editor" } });
    const cList = (await app.inject({ method: "GET", url: "/api/commitments", headers: auth(member.jwt) })).json().commitments as Array<{ id: string; is_owner: boolean }>;
    check("membro vê o compromisso compartilhado", cList.some((c) => c.id === comId && c.is_owner === false));
    const cEdit = await app.inject({ method: "PATCH", url: `/api/commitments/${comId}`, headers: auth(member.jwt), payload: { title: "Reunião (editada)" } });
    check("editor edita o compromisso (200)", cEdit.statusCode === 200, String(cEdit.statusCode));
    const cRow = await one<{ title: string }>(`SELECT title FROM commitments WHERE id=$1`, [comId]);
    check("compromisso atualizado pelo editor", cRow?.title === "Reunião (editada)");

    // limpeza
    for (const u of [owner, member, outsider]) {
      await query(`DELETE FROM share_audit WHERE actor_user_id=$1 OR target_user_id=$1`, [u.id]).catch(() => {});
      await query(`DELETE FROM resource_shares WHERE owner_user_id=$1 OR member_user_id=$1`, [u.id]).catch(() => {});
      await query(`DELETE FROM note_audit WHERE user_id=$1`, [u.id]).catch(() => {});
      await query(`DELETE FROM notes WHERE user_id=$1`, [u.id]).catch(() => {});
      await query(`DELETE FROM projects WHERE user_id=$1`, [u.id]).catch(() => {});
      await query(`DELETE FROM reminder_queue WHERE user_id=$1`, [u.id]).catch(() => {});
      await query(`DELETE FROM commitments WHERE user_id=$1`, [u.id]).catch(() => {});
      await query(`DELETE FROM profiles WHERE id=$1`, [u.id]).catch(() => {});
      await query(`DELETE FROM users WHERE id=$1`, [u.id]).catch(() => {});
    }
  } finally {
    await app.close();
  }

  console.log(fails === 0 ? "\nSHARES E2E (MF-012 granular): TODOS PASSARAM" : `\nSHARES E2E: ${fails} FALHA(S)`);
  await pool.end();
  process.exit(fails === 0 ? 0 : 1);
})();
