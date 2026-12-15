// Regressão PERMANENTE do fail-closed do webhook WhatsApp Cloud (TM-001).
// ANTES (bug): sem app secret => validSignature retornava true (aceitava tudo).
// DEPOIS: verifyCloudSignature é FAIL-CLOSED — só ok quando secret presente E HMAC confere.
import { createHmac } from "node:crypto";
import { verifyCloudSignature } from "../src/whatsapp/verifyCloudSignature";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

const SECRET = "test_app_secret_123";
const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "x" }] });
const goodSig = "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex");

// 1) fluxo oficial válido
check(verifyCloudSignature(body, goodSig, SECRET).ok === true, "assinatura VÁLIDA => aceita");

// 2) assinatura inválida (forjada)
check(verifyCloudSignature(body, "sha256=deadbeef", SECRET).ok === false, "assinatura FORJADA => rejeita");

// 3) assinatura ausente
check(verifyCloudSignature(body, undefined, SECRET).ok === false, "assinatura AUSENTE => rejeita");
check(verifyCloudSignature(body, undefined, SECRET).reason === "no_signature", "  motivo=no_signature");

// 4) payload adulterado (assinatura não bate com corpo modificado)
const tampered = body.replace("x", "y");
check(verifyCloudSignature(tampered, goodSig, SECRET).ok === false, "payload ADULTERADO => rejeita");
check(verifyCloudSignature(tampered, goodSig, SECRET).reason === "mismatch", "  motivo=mismatch");

// 5) SECRET AUSENTE => FAIL-CLOSED (o núcleo do TM-001)
check(verifyCloudSignature(body, goodSig, "").ok === false, "secret AUSENTE => REJEITA (fail-closed)");
check(verifyCloudSignature(body, goodSig, "").reason === "app_secret_missing", "  motivo=app_secret_missing");

// 6) corpo cru ausente
check(verifyCloudSignature(undefined, goodSig, SECRET).ok === false, "raw body AUSENTE => rejeita");

if (failed > 0) { console.error(`\n${failed} FALHA(S) no fail-closed do webhook`); process.exit(1); }
console.log("\nOK — fail-closed WhatsApp Cloud (TM-001)");
