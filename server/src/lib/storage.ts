// Armazenamento de documentos em disco, um subdiretório por usuário.
// O banco guarda só o caminho relativo; os bytes vivem em config.documents.dir.

import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, extname, basename } from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "../config";

export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024; // 15MB

// Allowlist: imagem, PDF e office. Quem manda o mime é o cliente, então isso
// não é garantia de conteúdo — é o filtro de superfície, e o arquivo nunca é
// executado nem servido como HTML (o download vai com Content-Disposition).
const ALLOWED_MIME = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/heic",
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain", "text/csv",
]);

const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp",
  "image/gif": ".gif", "image/heic": ".heic", "application/pdf": ".pdf",
  "text/plain": ".txt", "text/csv": ".csv",
};

export function isAllowedMime(mime: string): boolean {
  return ALLOWED_MIME.has(mime.split(";")[0].trim().toLowerCase());
}

/**
 * Nome seguro para exibir/baixar. basename() corta qualquer diretório e o
 * regex tira o que sobrar de traversal ("../"), barras e caracteres de
 * controle — o nome vem do cliente e nunca deve virar caminho.
 */
export function sanitizeFilename(name: string, mime: string): string {
  // eslint-disable-next-line no-control-regex
  let clean = basename(name || "").replace(/[/\\]/g, "").replace(/[\x00-\x1f\x7f]/g, "").trim();
  clean = clean.replace(/^\.+/, ""); // ".." ou ".oculto" → nome comum
  if (!clean) clean = `arquivo${EXT_BY_MIME[mime] ?? ""}`;
  if (!extname(clean) && EXT_BY_MIME[mime]) clean += EXT_BY_MIME[mime];
  return clean.slice(0, 180);
}

/**
 * Grava os bytes e devolve o caminho RELATIVO para o banco.
 * O nome no disco é um uuid — nunca o nome do cliente — então dois arquivos
 * homônimos não se sobrescrevem e nada que venha de fora vira caminho.
 */
export function saveDocument(userId: string, bytes: Buffer, mime: string): string {
  const dir = join(config.documents.dir, userId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ext = EXT_BY_MIME[mime.split(";")[0]] ?? "";
  const rel = join(userId, `${randomUUID()}${ext}`);
  writeFileSync(join(config.documents.dir, rel), bytes, { mode: 0o600 });
  return rel;
}

/**
 * Caminho absoluto a partir do relativo do banco. Recusa qualquer coisa que
 * escape da raiz de documentos — defesa em profundidade caso uma linha do
 * banco seja adulterada.
 */
export function resolveDocumentPath(storagePath: string, userId: string): string | null {
  const root = join(config.documents.dir, userId);
  const abs = join(config.documents.dir, storagePath);
  if (!abs.startsWith(root + "/")) return null;
  return existsSync(abs) ? abs : null;
}

export function deleteDocumentFile(storagePath: string, userId: string): void {
  const abs = resolveDocumentPath(storagePath, userId);
  if (abs) rmSync(abs, { force: true });
}

/** Remove TODOS os arquivos do usuário (a pasta inteira). Usado no wipe de dados. */
export function deleteAllUserDocuments(userId: string): void {
  const dir = join(config.documents.dir, userId);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}
