// Fotos de referência das requisições (30/11/2026). A requisição do Omie não aceita anexo; as fotos ficam aqui e o link da
// galeria vai na observação interna da requisição, para o comprador ver ao cotar. Link com código aleatório, sem índice.
import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const DIR = process.env.EXEC_FOTOS_DIR || "/var/lib/inframais-executivo/fotos";
const TOKEN = /^[A-Za-z0-9_-]{20,40}$/;
const TIPOS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };

export const novoToken = () => randomBytes(18).toString("base64url");

/** Guarda as fotos (já baixadas do WhatsApp) e devolve quantas ficaram. */
export async function guardarFotos(token: string, fotos: { bytes: Buffer; mime: string }[]): Promise<number> {
  const pasta = join(DIR, token);
  await mkdir(pasta, { recursive: true, mode: 0o750 });
  let n = 0;
  for (const f of fotos.slice(0, 20)) {
    const ext = TIPOS[f.mime.split(";")[0]] ?? null;
    if (!ext) continue;
    await writeFile(join(pasta, `${String(++n).padStart(2, "0")}.${ext}`), f.bytes, { mode: 0o640 });
  }
  return n;
}

export function linkGaleria(token: string): string {
  return `${(process.env.PUBLIC_URL || "").replace(/\/$/, "")}/api/executivo/fotos/${token}`;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export async function fotosRoutes(app: FastifyInstance): Promise<void> {
  app.get("/api/executivo/fotos/:token", async (req, reply) => {
    const { token } = req.params as { token: string };
    if (!TOKEN.test(token)) return reply.code(404).send("não encontrado");
    let arqs: string[] = [];
    try { arqs = (await readdir(join(DIR, token))).sort(); } catch { return reply.code(404).send("não encontrado"); }
    const itens = arqs.map((a) => a.endsWith(".pdf")
      ? `<a class="pdf" href="${esc(token)}/${esc(a)}">📄 ${esc(a)}</a>`
      : `<a href="${esc(token)}/${esc(a)}"><img src="${esc(token)}/${esc(a)}" alt="foto ${esc(a)}" loading="lazy"></a>`).join("");
    reply.header("Content-Type", "text/html; charset=utf-8").header("Cache-Control", "private, no-store").header("X-Robots-Tag", "noindex")
      .header("Referrer-Policy", "no-referrer");
    return reply.send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Fotos da requisição · CSA-Infra+</title>
<style>body{margin:0;background:#0B1220;color:#E6EDF7;font:15px system-ui,sans-serif;padding:16px}h1{font-size:18px;margin:4px 0 14px}
.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}img{width:100%;border-radius:12px;display:block}
.pdf{display:block;padding:14px;border-radius:12px;background:#16213A;color:#67E8F9;text-decoration:none}</style></head>
<body><h1>Fotos de referência da requisição (${arqs.length})</h1><div class="g">${itens}</div></body></html>`);
  });
  app.get("/api/executivo/fotos/:token/:arq", async (req, reply) => {
    const { token, arq } = req.params as { token: string; arq: string };
    if (!TOKEN.test(token) || !/^\d{2}\.(jpg|png|webp|pdf)$/.test(arq)) return reply.code(404).send("não encontrado");
    try {
      const b = await readFile(join(DIR, token, arq));
      const ext = arq.split(".")[1];
      reply.header("Content-Type", ext === "pdf" ? "application/pdf" : `image/${ext === "jpg" ? "jpeg" : ext}`).header("Cache-Control", "private, max-age=3600");
      return reply.send(b);
    } catch {
      return reply.code(404).send("não encontrado");
    }
  });
}
