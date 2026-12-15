// E2E de NOTAS (paridade MF-011b). Prova, contra API real: CRUD; busca server-side;
// SANITIZAÇÃO XSS (script/handlers/tags removidos ao salvar); vínculo ao documento
// existente (não duplica); arquivamento; isolamento por usuário.
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const API = `http://127.0.0.1:${config.port}`;

async function mkUser() {
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`nt+${randomUUID().slice(0, 8)}@example.invalid`]);
  await query(`INSERT INTO profiles (id, full_name, subscription_status) VALUES ($1,'X','active') ON CONFLICT (id) DO UPDATE SET subscription_status='active'`, [u!.id]);
  return { id: u!.id, token: jwt.sign({ sub: u!.id, email: "n@example.invalid" }, config.jwtSecret, { expiresIn: "1h" }) };
}

(async () => {
  const owner = await mkUser();
  const attacker = await mkUser();
  const H = (t: string) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });
  const doc = await one<{ id: string }>(`INSERT INTO documents (user_id,filename,mime,size,storage_path,source,content_sha256) VALUES ($1,'contrato.pdf','application/pdf',10,$2,'app',$3) RETURNING id`, [owner.id, `${owner.id}/${randomUUID()}`, randomUUID().replace(/-/g, "")]);
  const cleanup = async () => {
    for (const uid of [owner.id, attacker.id]) {
      await query(`DELETE FROM note_audit WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM notes WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM documents WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM profiles WHERE id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM users WHERE id=$1`, [uid]).catch(() => {});
    }
  };
  try {
    // CREATE + SANITIZAÇÃO: injeta script/handler → deve ser removido ao salvar
    const cr = await fetch(`${API}/api/notes`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ title: "Nota <b>importante</b>", content: "texto <script>alert('xss')</script> e <img src=x onerror=alert(1)> fim" }) });
    const created = (await cr.json()) as { note: { id: string; title: string; content: string } };
    check(cr.status === 201, `criar nota (${cr.status})`);
    const nid = created.note.id;
    check(!/<script|onerror|<img|<b>/i.test(created.note.content + created.note.title), `SANITIZAÇÃO: tags/handlers removidos (content="${created.note.content}")`);
    check(created.note.content.includes("texto") && created.note.content.includes("fim"), "texto legítimo preservado");
    // confirma no banco (defesa em profundidade: nada perigoso persistido)
    const raw = await one<{ content: string }>(`SELECT content FROM notes WHERE id=$1`, [nid]);
    check(!/<script|onerror/i.test(raw!.content), "banco não guarda script/handler");

    // BUSCA server-side
    await fetch(`${API}/api/notes`, { method: "POST", headers: H(owner.token), body: JSON.stringify({ title: "Reunião", content: "pauta do mês" }) });
    const byQ = (await (await fetch(`${API}/api/notes?q=pauta`, { headers: H(owner.token) })).json()) as { notes: any[] };
    check(byQ.notes.length === 1 && byQ.notes[0].title === "Reunião", `busca server-side (achou ${byQ.notes.length})`);

    // VÍNCULO ao documento existente (não duplica arquivo)
    const up = await fetch(`${API}/api/notes/${nid}`, { method: "PATCH", headers: H(owner.token), body: JSON.stringify({ document_id: doc!.id }) });
    const upd = (await up.json()) as { note: { document_id: string } };
    check(up.ok && upd.note.document_id === doc!.id, "vincula ao documento existente (não duplica)");
    const withDoc = (await (await fetch(`${API}/api/notes`, { headers: H(owner.token) })).json()) as { notes: { document_id: string; document_filename: string }[] };
    check(withDoc.notes.some((n) => n.document_filename === "contrato.pdf"), "listagem traz o nome do documento vinculado");

    // ISOLAMENTO
    const attackerList = (await (await fetch(`${API}/api/notes`, { headers: H(attacker.token) })).json()) as { notes: any[] };
    check(attackerList.notes.length === 0, "isolamento: atacante não vê notas do dono");
    const crossPatch = await fetch(`${API}/api/notes/${nid}`, { method: "PATCH", headers: H(attacker.token), body: JSON.stringify({ title: "hack" }) });
    check(crossPatch.status === 404, `isolamento: atacante não edita nota do dono (${crossPatch.status})`);

    // ARQUIVAR preserva no banco
    const arch = await fetch(`${API}/api/notes/${nid}`, { method: "DELETE", headers: H(owner.token) });
    check(arch.ok, `arquivar nota (${arch.status})`);
    const afterArch = (await (await fetch(`${API}/api/notes`, { headers: H(owner.token) })).json()) as { notes: any[] };
    check(!afterArch.notes.some((n) => n.id === nid), "nota arquivada some da lista");
    const stillInDb = await one<{ del: string | null }>(`SELECT archived_at::text del FROM notes WHERE id=$1`, [nid]);
    check(stillInDb!.del != null, "nota arquivada permanece no banco (soft delete)");
    // RESTORE
    const rest = await fetch(`${API}/api/notes/${nid}/restore`, { method: "POST", headers: H(owner.token) });
    check(rest.ok, `restaurar nota (${rest.status})`);
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do NOTES E2E FALHARAM`); process.exit(1); }
  console.log("\nNOTES E2E (CRUD, busca, sanitização XSS, vínculo a documento, arquivamento, isolamento): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
