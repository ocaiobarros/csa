// Abstração de armazenamento de documentos (§27). O domínio (parser, worker,
// ingest) fala com esta interface — NUNCA com caminhos locais crus. Hoje a impl é
// local (disco); amanhã pode ser S3-compatível SEM reescrever o domínio.

import { readFileSync, existsSync } from "node:fs";
import {
  saveDocument, resolveDocumentPath, deleteDocumentFile, MAX_DOCUMENT_BYTES,
} from "../lib/storage";

export interface DocumentStorage {
  /** Grava os bytes e devolve o caminho RELATIVO (chave). */
  put(userId: string, bytes: Buffer, mime: string): string;
  /** Lê os bytes pela chave (caminho relativo). null se não existir/negado. */
  get(userId: string, storagePath: string): Buffer | null;
  exists(userId: string, storagePath: string): boolean;
  delete(userId: string, storagePath: string): void;
  readonly maxBytes: number;
}

/** Implementação sobre disco local (a atual). Fronteira isolada em lib/storage. */
export class LocalDocumentStorage implements DocumentStorage {
  readonly maxBytes = MAX_DOCUMENT_BYTES;
  put(userId: string, bytes: Buffer, mime: string): string {
    return saveDocument(userId, bytes, mime);
  }
  get(userId: string, storagePath: string): Buffer | null {
    const abs = resolveDocumentPath(storagePath, userId);
    if (!abs || !existsSync(abs)) return null;
    return readFileSync(abs);
  }
  exists(userId: string, storagePath: string): boolean {
    const abs = resolveDocumentPath(storagePath, userId);
    return !!abs && existsSync(abs);
  }
  delete(userId: string, storagePath: string): void {
    deleteDocumentFile(storagePath, userId);
  }
}

// Instância única do runtime. Trocar por S3DocumentStorage no futuro é 1 linha.
export const documentStorage: DocumentStorage = new LocalDocumentStorage();
