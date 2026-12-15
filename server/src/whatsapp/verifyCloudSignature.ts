// Validação da assinatura X-Hub-Signature-256 do webhook da WhatsApp Cloud API.
// Extraído para módulo PURO (só node:crypto) para ser testável e para garantir
// política FAIL-CLOSED — corrige TM-001 (antes: sem app secret => aceitava tudo).
//
// Contrato: só retorna ok=true quando o app secret está configurado E a assinatura
// HMAC-SHA256 do corpo cru confere (comparação time-safe). Qualquer ausência
// (secret, assinatura ou corpo) é REJEIÇÃO — nunca aceitação por omissão.
import { createHmac, timingSafeEqual } from "node:crypto";

export type SigResult = { ok: boolean; reason?: "app_secret_missing" | "no_signature" | "no_raw_body" | "mismatch" };

export function verifyCloudSignature(
  rawBody: string | undefined,
  header: string | string[] | undefined,
  appSecret: string,
): SigResult {
  if (!appSecret) return { ok: false, reason: "app_secret_missing" }; // FAIL-CLOSED
  const sig = Array.isArray(header) ? header[0] : header;
  if (!sig || !sig.startsWith("sha256=")) return { ok: false, reason: "no_signature" };
  if (!rawBody) return { ok: false, reason: "no_raw_body" };
  const expected = "sha256=" + createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  const ok = a.length === b.length && timingSafeEqual(a, b);
  return ok ? { ok: true } : { ok: false, reason: "mismatch" };
}
