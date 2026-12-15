// Evidências das requisições (30/11/2026): as fotos (e PDFs) do solicitante, guardadas na chegada com sha256 e ligadas à
// requisição quando ela é enviada. Nada é apagado: base de rastreabilidade, do catálogo de itens e do cadastro de equipamentos.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { query } from "../db";
import { logSystem } from "../lib/syslog";

export const DIR_EVIDENCIAS = process.env.EXEC_EVIDENCIAS_DIR || "/var/lib/inframais-executivo/evidencias";
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf", "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/amr": "amr" };

export async function guardarArquivo(fone: string, tipo: "foto" | "documento", bytes: Buffer, mime: string, wamid: string, texto?: string,
  ligar?: { requisicaoId: number; fase: "referencia" | "recebida" | "instalada" }): Promise<{ id: number; caminho: string; sha256: string } | null> {
  try {
    const sha = createHash("sha256").update(bytes).digest("hex");
    const m = mime.split(";")[0].trim();
    const d = new Date();
    const rel = join(String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), `${sha}.${EXT[m] ?? "bin"}`);
    await mkdir(join(DIR_EVIDENCIAS, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0")), { recursive: true, mode: 0o750 });
    await writeFile(join(DIR_EVIDENCIAS, rel), bytes, { mode: 0o640 });
    const r = await query<{ id: number }>(
      "INSERT INTO public.exec_evidencias (fone, tipo, texto, arquivo, mime, bytes, sha256, wamid, requisicao_id, fase) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
      [fone, tipo, texto ?? null, rel, m, bytes.length, sha, wamid || null, ligar?.requisicaoId ?? null, ligar?.fase ?? "referencia"]);
    return { id: r.rows[0].id, caminho: join(DIR_EVIDENCIAS, rel), sha256: sha };
  } catch (e) {
    await logSystem("executivo", "error", "Evidência não guardada", { erro: (e as Error).message, tipo });
    return null;
  }
}

/** Liga as evidências soltas da conversa à requisição enviada. */
export async function ligarARequisicao(fone: string, requisicaoId: number): Promise<number> {
  const r = await query("UPDATE public.exec_evidencias SET requisicao_id = $2 WHERE fone = $1 AND requisicao_id IS NULL AND descartada_em IS NULL", [fone, requisicaoId]);
  return r.rowCount;
}

/** Fotos/documentos ainda soltos desta conversa (para a galeria do comprador). */
export async function arquivosSoltos(fone: string): Promise<{ bytes: Buffer; mime: string }[]> {
  const r = await query<{ arquivo: string; mime: string }>(
    "SELECT arquivo, mime FROM public.exec_evidencias WHERE fone=$1 AND requisicao_id IS NULL AND descartada_em IS NULL AND tipo IN ('foto','documento') ORDER BY id", [fone]);
  const out: { bytes: Buffer; mime: string }[] = [];
  for (const x of r.rows) {
    try { out.push({ bytes: await readFile(join(DIR_EVIDENCIAS, x.arquivo)), mime: x.mime }); } catch { /* arquivo sumiu: segue */ }
  }
  return out;
}

/** Conversa cancelada: as evidências ficam, mas não vão para a próxima requisição. */
export async function descartarSoltas(fone: string): Promise<void> {
  await query("UPDATE public.exec_evidencias SET descartada_em = now() WHERE fone=$1 AND requisicao_id IS NULL AND descartada_em IS NULL", [fone]);
}

/** Fotos/documentos já ligados a uma requisição (para anexar no Omie). */
export async function arquivosDaRequisicao(requisicaoId: number, soNaoAnexados = false): Promise<{ id: number; bytes: Buffer; mime: string; fase: string; item_ordem: number | null }[]> {
  const r = await query<{ id: number; arquivo: string; mime: string; fase: string; item_ordem: number | null }>(
    `SELECT id, arquivo, mime, fase, item_ordem FROM public.exec_evidencias WHERE requisicao_id=$1 AND tipo IN ('foto','documento')${soNaoAnexados ? " AND anexado_omie_em IS NULL" : ""} ORDER BY id`, [requisicaoId]);
  const out: { id: number; bytes: Buffer; mime: string; fase: string; item_ordem: number | null }[] = [];
  for (const x of r.rows) {
    try { out.push({ id: x.id, bytes: await readFile(join(DIR_EVIDENCIAS, x.arquivo)), mime: x.mime, fase: x.fase, item_ordem: x.item_ordem }); } catch { /* arquivo sumiu: segue */ }
  }
  return out;
}
