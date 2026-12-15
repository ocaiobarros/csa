// Mesa de aprovação do Inframais Executivo (30/11/2026): a tela que a Helena abre pelo botão no WhatsApp.
//   POST /api/mesa/entrar {t}           troca o link pessoal por uma sessão neste aparelho (cookie httpOnly)
//   GET  /api/mesa/pedidos              pedidos esperando a pessoa (da CSA)
//   GET  /api/mesa/anexo/:id/:doc       arquivo de um anexo
//   POST /api/mesa/decidir {id, validacao, acao, texto}
// Segurança: o link é de uma pessoa (o número para o qual a Helena mandou), vale 12 h e prende no primeiro aparelho que abrir.
// Quem decide se a pessoa pode, e as travas da decisão, continuam na CSA.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import { query } from "../db";
import { csa, csaAnexo } from "./csa";
import { registrar } from "./envio";

const LINK_HORAS = 12;
const COOKIE = "mesa_sessao";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Cria um link pessoal para a mesa (o token vai só no link mandado pelo WhatsApp). */
export async function novoLink(fone: string, extra = ""): Promise<string> {
  const t = randomBytes(24).toString("base64url");
  await query("INSERT INTO public.exec_mesa_links (token_hash, fone, expira_em) VALUES ($1,$2, now() + ($3 || ' hours')::interval)",
    [sha(t), fone, String(LINK_HORAS)]);
  const base = (process.env.PUBLIC_URL || "").replace(/\/$/, "");
  return `${base}/mesa/?t=${t}${extra}`;
}

function cookieDe(req: FastifyRequest): string | null {
  const h = req.headers.cookie || "";
  for (const p of h.split(";")) {
    const [k, ...v] = p.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return null;
}

async function foneDaSessao(req: FastifyRequest): Promise<string | null> {
  const c = cookieDe(req);
  if (!c || c.length < 20) return null;
  const r = await query<{ fone: string }>(
    "UPDATE public.exec_mesa_links SET ultimo_uso_em = now() WHERE sessao_hash = $1 AND expira_em > now() RETURNING fone", [sha(c)]);
  return r.rows[0]?.fone ?? null;
}

async function exigir(req: FastifyRequest, reply: FastifyReply): Promise<string | null> {
  const f = await foneDaSessao(req);
  if (!f) {
    reply.code(401).send({ erro: "Este link expirou. Peça um novo ao CSA-Infra+ no WhatsApp." });
    return null;
  }
  return f;
}

export async function mesaRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/mesa/entrar", async (req, reply) => {
    const t = String((req.body as { t?: string } | null)?.t ?? "");
    const atual = cookieDe(req);
    if (t.length >= 20) {
      const r = await query<{ fone: string; sessao_hash: string | null; expirado: boolean }>(
        "SELECT fone, sessao_hash, expira_em <= now() AS expirado FROM public.exec_mesa_links WHERE token_hash = $1", [sha(t)]);
      const l = r.rows[0];
      if (!l || l.expirado) return reply.code(401).send({ erro: "Este link expirou. Peça um novo ao CSA-Infra+ no WhatsApp." });
      let fone = l.fone;
      if (l.sessao_hash === null) {
        const s = randomBytes(32).toString("base64url");
        await query("UPDATE public.exec_mesa_links SET sessao_hash = $2, aberto_em = now(), ultimo_uso_em = now() WHERE token_hash = $1 AND sessao_hash IS NULL",
          [sha(t), sha(s)]);
        reply.header("Set-Cookie", `${COOKIE}=${s}; Path=/api/mesa; HttpOnly; Secure; SameSite=Lax; Max-Age=${LINK_HORAS * 3600}`);
        await registrar(fone, "entrada", "mesa:abriu", null, null, { ua: String(req.headers["user-agent"] || "").slice(0, 160) });
      } else if (!atual || sha(atual) !== l.sessao_hash) {
        // o link já foi aberto em outro aparelho: só vale lá
        await registrar(fone, "entrada", "mesa:negado", null, "link aberto em outro aparelho", { ua: String(req.headers["user-agent"] || "").slice(0, 160) });
        return reply.code(403).send({ erro: "Este link já foi aberto em outro aparelho. Peça um novo ao CSA-Infra+ no WhatsApp." });
      }
      fone = l.fone;
      const c = await csa.contato(fone);
      if (!c.ok || !c.dados.habilitado) return reply.code(403).send({ erro: "Número não habilitado." });
      return reply.send({ nome: c.dados.primeiro_nome, ensaio: !!c.dados.ensaio, como: c.dados.como_nome ?? null });
    }
    const f = await foneDaSessao(req);
    if (!f) return reply.code(401).send({ erro: "Abra a mesa pelo botão do CSA-Infra+ no WhatsApp." });
    const c = await csa.contato(f);
    if (!c.ok || !c.dados.habilitado) return reply.code(403).send({ erro: "Número não habilitado." });
    return reply.send({ nome: c.dados.primeiro_nome, ensaio: !!c.dados.ensaio, como: c.dados.como_nome ?? null });
  });

  app.get("/api/mesa/pedidos", async (req, reply) => {
    const fone = await exigir(req, reply);
    if (!fone) return;
    const r = await csa.pendencias(fone);
    if (!r.ok) return reply.code(502).send({ erro: "A CSA não respondeu. Tente de novo em instantes." });
    reply.header("Cache-Control", "no-store");
    return reply.send(r.dados);
  });

  app.get("/api/mesa/anexo/:id/:doc", async (req, reply) => {
    const fone = await exigir(req, reply);
    if (!fone) return;
    const { id, doc } = req.params as { id: string; doc: string };
    const a = await csaAnexo(fone, Number(id), Number(doc));
    if (!a) return reply.code(404).send({ erro: "Anexo não encontrado." });
    await registrar(fone, "entrada", "mesa:anexo", Number(id), a.nome);
    reply.header("Content-Type", a.mime).header("Content-Disposition", `inline; filename="${a.nome.replace(/["\r\n]/g, "")}"`).header("Cache-Control", "private, no-store");
    return reply.send(a.bytes);
  });

  app.post("/api/mesa/decidir", async (req, reply) => {
    const fone = await exigir(req, reply);
    if (!fone) return;
    const b = (req.body ?? {}) as { id?: number; validacao?: number; acao?: string; texto?: string };
    const acao = b.acao === "aprovar" || b.acao === "recusar" || b.acao === "ajuste" ? b.acao : null;
    if (!acao || !Number.isInteger(b.id) || !Number.isInteger(b.validacao)) return reply.code(400).send({ ok: false, erro: "Pedido inválido." });
    const texto = String(b.texto ?? "").slice(0, 2000);
    const r = await csa.decidir(fone, acao, b.id!, b.validacao!, texto, "mesa:" + sha(cookieDe(req) || "").slice(0, 12));
    await registrar(fone, "acao", acao, b.id!, texto || null, r.ok ? { ...r.dados, origem: "mesa" } : { erro: r.erro, origem: "mesa" });
    if (!r.ok) return reply.code(r.status === 422 ? 422 : 502).send({ ok: false, erro: r.erro });
    if (r.dados.ok && !r.dados.ensaio) {
      await query("UPDATE public.exec_avisos SET resolvido_em = now() WHERE fone=$1 AND validacao=$2", [fone, b.validacao]);
    }
    return reply.code(r.dados.ok ? 200 : 422).send(r.dados);
  });
}
