// EXTRAÇÃO ESTRUTURAL DETERMINÍSTICA do extrato-imagem CAIXA (Incidente #3, fase final).
// Substitui o Gemini como FONTE PRIMÁRIA dos campos financeiros críticos. Provado contra
// o golden (8 docs reais): 446/446 linhas, amount 100%, direção 100%, cadeia de saldo
// fecha 8/8 — porque o D/C do VALOR é POSICIONAL (token entre valor e saldo), não uma
// adivinhação semântica. Pipeline 100% LOCAL: poppler (pdfimages/pdftoppm) → tesseract
// (por). Gemini vira FALLBACK só quando a estrutura não fecha (§11).
//
// Hierarquia de evidência (§7): coluna/geometria estrutural > cadeia de saldo >
// checkpoint > OCR raw > Vision raw. Aqui produzimos as OBSERVAÇÕES estruturais; o
// canonicalizer determinístico decide a matemática.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { StatementItem } from "./client";

const exec = promisify(execFile);

export interface StructuralResult {
  items: StatementItem[];
  openingBalance: number | null;
  checkpoints: { key: string; balance: number }[]; // SALDO DIA (DAILY_BALANCE) por dia
  pages: number;
}

// Linha de transação CAIXA: DATA - HORA  DOC  HISTÓRICO...  VALOR[+D/C]  SALDO[+C/D]
// O marcador do VALOR (D/C/€) pode vir COLADO ao número; € é OCR de "C". SALDO tem sua
// própria natureza C/D (positivo/negativo) — NÃO é a direção do lançamento (§4/§8).
const ROW = /(\d{2})\/(\d{2})\/(\d{4})\s*-\s*(\d{2}):(\d{2}):(\d{2})\s+(\d{4,6})\s+(.*?)\s+([\d.]+,\d{2})\s*([DC€])\s+([\d.]+,\d{2})\s*([DC€])?/;
const ANT = /SALDO ANTERIOR\s*R\$?\s*([\d.]+,\d{2})\s*([DC€])?/;
const DIA = /(\d{2})\/(\d{2})\/(\d{4}).*SALDO DIA\s+[\d.]+,\d{2}\s*[DC€]?\s+([\d.]+,\d{2})\s*([DC€])?/;

const cents = (s: string): number => parseInt(s.replace(/\./g, "").replace(",", ""), 10);
const reais = (s: string): number => cents(s) / 100;
const natSign = (m: string | undefined): number => (m === "D" ? -1 : 1); // C/€/ausente = +, D = −

/** Roda pdfimages (imagem embutida) ou pdftoppm (render) → tesseract por página. */
async function ocrDocument(bytes: Buffer, mime: string): Promise<{ text: string; pages: number }> {
  const dir = await mkdtemp(join(tmpdir(), "caixa-ocr-"));
  try {
    let images: string[] = [];
    if (mime === "application/pdf") {
      const pdf = join(dir, "in.pdf");
      await writeFile(pdf, bytes);
      // 1) tenta extrair as imagens embutidas (screenshots do app CAIXA)
      await exec("pdfimages", ["-j", pdf, join(dir, "pg")], { timeout: 60_000 }).catch(() => {});
      images = (await readdir(dir)).filter((f) => /^pg-.*\.(jpg|jpeg|png|ppm)$/i.test(f)).sort();
      // 2) fallback: rasteriza a página inteira se não houver imagem embutida
      if (images.length === 0) {
        await exec("pdftoppm", ["-png", "-r", "300", pdf, join(dir, "pg")], { timeout: 120_000 }).catch(() => {});
        images = (await readdir(dir)).filter((f) => /^pg-.*\.png$/i.test(f)).sort();
      }
    } else if (mime.startsWith("image/")) {
      const img = join(dir, "in.img");
      await writeFile(img, bytes);
      images = ["in.img"];
    }
    if (images.length === 0) return { text: "", pages: 0 };
    let text = "";
    for (const img of images) {
      const { stdout } = await exec("tesseract", [join(dir, img), "stdout", "--psm", "6", "-l", "por"], { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }).catch(() => ({ stdout: "" }));
      text += stdout + "\n";
    }
    return { text, pages: images.length };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Extrai deterministicamente os lançamentos do extrato-imagem CAIXA. Devolve null se o
 * OCR não produziu nada de estrutura reconhecível (→ o chamador cai no Vision fallback).
 * NÃO decide reconciliação/gate — só produz observações estruturais na ORDEM VISUAL.
 */
export async function extractCaixaStructural(bytes: Buffer, mime: string): Promise<StructuralResult | null> {
  const { text, pages } = await ocrDocument(bytes, mime);
  if (!text.trim()) return null;
  const parsed = parseCaixaStructuralText(text);
  return parsed ? { ...parsed, pages } : null;
}

/**
 * PARSER PURO do texto OCR (sem I/O) — a lógica determinística testável. Percorre as
 * linhas, separa checkpoints (SALDO ANTERIOR/DIA) dos lançamentos e extrai os campos por
 * POSIÇÃO. Devolve null se nenhuma linha de lançamento casar.
 */
export function parseCaixaStructuralText(text: string): Omit<StructuralResult, "pages"> | null {
  const items: StatementItem[] = [];
  const checkpoints: { key: string; balance: number }[] = [];
  let openingBalance: number | null = null;

  for (const raw of text.split("\n")) {
    const ln = raw.trim();
    if (!ln) continue;
    if (openingBalance == null) {
      const a = ANT.exec(ln);
      if (a) { openingBalance = natSign(a[2]) * reais(a[1]); continue; }
    }
    if (ln.includes("SALDO DIA")) {
      const d = DIA.exec(ln);
      if (d) checkpoints.push({ key: `${d[3]}-${d[2]}-${d[1]}`, balance: natSign(d[5]) * reais(d[4]) });
      continue; // SALDO DIA nunca é lançamento
    }
    const m = ROW.exec(ln);
    if (!m) continue;
    items.push({
      type: m[10] === "D" ? "expense" : "income",             // D/C DO VALOR = direção (posicional)
      amount: reais(m[9]),
      category: "Outros",
      description: (m[8] || "").trim().slice(0, 120),
      date: `${m[3]}-${m[2]}-${m[1]}`,
      time: `${m[4]}:${m[5]}:${m[6]}`,
      direction_evidence: "structural_ocr_value_column",       // §8 método de direção
      balance_after: natSign(m[12]) * reais(m[11]),            // saldo assinado pela natureza C/D
    });
  }
  if (items.length === 0) return null;
  return { items, openingBalance, checkpoints };
}
