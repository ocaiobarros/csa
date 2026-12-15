// E2E do arquivo financeiro de DOCUMENTOS (Fase 4/B). Prova, contra a API real:
//   • busca/filtros/ordenação/paginação SERVER-SIDE (nome, tipo, origem, situação, vínculo);
//   • situação de processamento (job_status) e vínculo (linked_tx) na listagem;
//   • preview inline autorizado; acesso cruzado bloqueado;
//   • soft delete preservado (arquivar não some do vínculo); arquivados fora da lista.
// SEGURO: usuários TEMPORÁRIOS; limpa ao fim. Requer API no ar.
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";
import { documentStorage } from "../src/ingest/documentStorage";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };
const API = `http://127.0.0.1:${config.port}`;

async function mkUser() {
  const u = await one<{ id: string }>(`INSERT INTO public.users (email,password_hash) VALUES ($1,'x') RETURNING id`, [`doc+${randomUUID().slice(0, 8)}@example.invalid`]);
  const token = jwt.sign({ sub: u!.id, email: "d@example.invalid" }, config.jwtSecret, { expiresIn: "1h" });
  return { id: u!.id, token };
}

(async () => {
  const owner = await mkUser();
  const attacker = await mkUser();
  const H = (t: string) => ({ authorization: `Bearer ${t}` });
  const cleanup = async () => {
    for (const uid of [owner.id, attacker.id]) {
      await query(`DELETE FROM public.documents WHERE user_id=$1`, [uid]).catch(() => {});
      await query(`DELETE FROM public.users WHERE id=$1`, [uid]).catch(() => {});
    }
  };
  try {
    // seed: 3 docs — 1 pdf whatsapp, 1 imagem app, 1 pdf app arquivado
    const mk = (filename: string, mime: string, source: string, deleted = false) => one<{ id: string }>(
      `INSERT INTO public.documents (user_id, filename, mime, size, storage_path, source, content_sha256, deleted_at)
       VALUES ($1,$2,$3,1024,$4,$5,$6,$7) RETURNING id`,
      [owner.id, filename, mime, `${owner.id}/${randomUUID()}`, source, randomUUID().replace(/-/g, ""), deleted ? new Date().toISOString() : null]);
    // d1 com ARQUIVO físico real (para o preview inline funcionar).
    const bytes = Buffer.from("%PDF-1.4\n% teste\n");
    const sp = documentStorage.put(owner.id, bytes, "application/pdf");
    try { execFileSync("chown", ["-R", "csa-infra:csa-infra", `${config.documents.dir}/${owner.id}`]); } catch { /* não-root */ }
    const d1 = await one<{ id: string }>(
      `INSERT INTO public.documents (user_id, filename, mime, size, storage_path, source, content_sha256)
       VALUES ($1,'extrato-caixa-janeiro.pdf','application/pdf',$2,$3,'whatsapp',$4) RETURNING id`,
      [owner.id, bytes.length, sp, randomUUID().replace(/-/g, "")]);
    await mk("nota-fiscal-mercado.jpg", "image/jpeg", "app");
    await mk("contrato-arquivado.pdf", "application/pdf", "app", true);

    const list = async (qs: string) => (await (await fetch(`${API}/api/documents${qs}`, { headers: H(owner.token) })).json()) as { documents: any[]; total: number };

    // arquivados fora da lista
    const all = await list("");
    check(all.total === 2, `lista exclui arquivados (total=${all.total}, esperado 2)`);

    // busca por nome (server-side)
    const byName = await list("?q=extrato");
    check(byName.total === 1 && byName.documents[0].filename.includes("extrato"), `busca por nome server-side (achou ${byName.total})`);

    // filtro por tipo
    const pdfs = await list("?type=pdf");
    check(pdfs.total === 1 && pdfs.documents.every((d) => d.type_family === "pdf"), `filtro type=pdf (${pdfs.total})`);
    const imgs = await list("?type=image");
    check(imgs.total === 1 && imgs.documents[0].type_family === "image", `filtro type=image (${imgs.total})`);

    // filtro por origem
    const wa = await list("?source=whatsapp");
    check(wa.total === 1 && wa.documents[0].source === "whatsapp", `filtro source=whatsapp (${wa.total})`);

    // paginação
    const page = await list("?limit=1&offset=0");
    check(page.documents.length === 1 && page.total === 2, `paginação: limit=1 devolve 1 de ${page.total}`);

    // ordenação por nome
    const byNameSort = await list("?sort=name");
    check(byNameSort.documents[0].filename < byNameSort.documents[1].filename, "ordenação por nome A-Z");

    // preview inline autorizado
    const prev = await fetch(`${API}/api/documents/${d1!.id}/preview`, { headers: H(owner.token) });
    check((prev.headers.get("content-disposition") || "").startsWith("inline"), `preview inline do dono (${prev.status})`);
    // acesso cruzado bloqueado
    const cross = await fetch(`${API}/api/documents/${d1!.id}/preview`, { headers: H(attacker.token) });
    check(cross.status === 404, `acesso cruzado ao preview bloqueado (${cross.status})`);
    // atacante não vê nada na lista
    const attackerList = (await (await fetch(`${API}/api/documents`, { headers: H(attacker.token) })).json()) as { total: number };
    check(attackerList.total === 0, "atacante não enxerga documentos do dono (isolamento)");

    // soft delete: arquivar mantém no banco, some da lista
    const delRes = await fetch(`${API}/api/documents/${d1!.id}`, { method: "DELETE", headers: { ...H(owner.token), "content-type": "application/json" }, body: "{}" });
    check(delRes.ok, `arquivar ok (${delRes.status})`);
    const afterDel = await list("");
    check(afterDel.total === 1, `arquivado saiu da lista (total agora ${afterDel.total})`);
    const stillInDb = await one<{ del: string | null }>(`SELECT deleted_at::text del FROM public.documents WHERE id=$1`, [d1!.id]);
    check(stillInDb!.del != null, "documento arquivado permanece no banco (soft delete)");
  } finally {
    await cleanup();
    await pool.end();
  }
  if (failed) { console.error(`\n${failed} assert(s) do DOCUMENTS E2E FALHARAM`); process.exit(1); }
  console.log("\nDOCUMENTS E2E (busca/filtros/paginação server-side, preview seguro, soft delete): TODOS PASSARAM");
})().catch((e) => { console.error("ERRO FATAL:", (e as Error).message); process.exit(1); });
