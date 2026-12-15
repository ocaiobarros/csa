// Extração text-first de PDF via poppler (pdftotext -layout) + decisão de rota.
//
// Por que text-first: os extratos Itaú/PicPay/Bradesco são PDFs TEXTUAIS. Mandar
// isso para Vision é caro, não-determinístico e foi a causa do incidente Bradesco
// (0 itens → "arquivado"). Quando há camada de texto confiável, extraímos com
// `pdftotext -layout` (preserva a geometria das colunas por espaçamento) e
// parseamos deterministicamente. Sem camada de texto confiável (ex.: CAIXA, que é
// scan/imagem), caímos no caminho Vision — inalterado.

import { execFile } from "node:child_process";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface PdfTextResult {
  text: string;
  pages: number;
  /** true = camada de texto densa o bastante para parsing determinístico. */
  reliable: boolean;
  charsPerPage: number;
}

function run(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout, stderr });
    });
  });
}

async function pageCount(path: string): Promise<number> {
  try {
    const { stdout } = await run("pdfinfo", [path]);
    const m = stdout.match(/^Pages:\s+(\d+)/m);
    return m ? parseInt(m[1], 10) : 1;
  } catch {
    return 1;
  }
}

/**
 * Extrai o texto com layout preservado e decide se a camada de texto é confiável.
 * Retorna null se o binário poppler não estiver disponível ou o PDF for ilegível.
 *
 * Heurística de confiabilidade: um extrato textual real tem centenas de
 * caracteres por página. Um PDF-imagem (scan) rende ~0. Exigimos densidade
 * mínima por página E um mínimo absoluto — senão é imagem → Vision (fail-safe).
 */
export async function extractPdfText(bytes: Buffer): Promise<PdfTextResult | null> {
  let dir: string | null = null;
  let src: string | null = null;
  try {
    dir = await mkdtemp(join(tmpdir(), "csa-infra-pdf-"));
    src = join(dir, "in.pdf");
    await writeFile(src, bytes, { mode: 0o600 });
    const pages = await pageCount(src);
    // -layout preserva colunas por espaçamento; -enc UTF-8 para acentos pt-BR.
    const { stdout } = await run("pdftotext", ["-layout", "-enc", "UTF-8", src, "-"]);
    const text = stdout;
    const nonSpace = text.replace(/\s/g, "").length;
    const charsPerPage = pages > 0 ? nonSpace / pages : nonSpace;
    // ≥120 chars não-espaço por página e ≥300 no total → camada de texto real.
    const reliable = charsPerPage >= 120 && nonSpace >= 300;
    return { text, pages, reliable, charsPerPage };
  } catch {
    return null; // poppler ausente / PDF corrompido → chamador cai no Vision
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
