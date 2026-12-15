// Identidade do BUILD carregado pelo PROCESSO (não pelo disco). Torna impossível
// dizer "git está atualizado" enquanto um daemon roda código velho em memória.
// install.sh grava dist/BUILD_SHA (git HEAD) no deploy; o processo lê no start e
// FIXA em memória — se o processo for stale, buildSha() reflete o build ANTIGO.
import { readFileSync } from "node:fs";
import { join } from "node:path";

let cachedSha: string | null = null;
export function buildSha(): string {
  if (cachedSha != null) return cachedSha;
  cachedSha = (process.env.BUILD_SHA || readBuildFile() || "unknown").trim();
  return cachedSha;
}
function readBuildFile(): string {
  try { return readFileSync(join(__dirname, "BUILD_SHA"), "utf8"); } catch { return ""; }
}

export const buildStartedAt = new Date().toISOString();
export function buildInfo(): { build_sha: string; started_at: string; pid: number } {
  return { build_sha: buildSha(), started_at: buildStartedAt, pid: process.pid };
}
