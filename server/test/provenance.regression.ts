// Regressão PERMANENTE dos rótulos de proveniência (Fase 2). PURO.
import { originLabel, reviewReasonLabel } from "../src/lib/provenance";

let failed = 0;
const check = (c: boolean, m: string) => { if (c) console.log("PASS:", m); else { console.error("FAIL:", m); failed++; } };

// origem
check(originLabel("whatsapp-foto", "application/pdf").key === "whatsapp_statement", "PDF no WhatsApp → extrato/comprovante");
check(originLabel("whatsapp-foto", "image/jpeg").key === "whatsapp_image", "imagem no WhatsApp → imagem");
check(originLabel("whatsapp-foto", "audio/ogg").key === "whatsapp_audio", "áudio no WhatsApp → áudio");
check(originLabel("whatsapp-texto", null).key === "text", "texto no WhatsApp");
check(originLabel("app", null).key === "manual", "cadastro manual");

// §3 motivos de revisão
check(reviewReasonLabel("PIX ENVIADO Globalpower Pagame ***")?.key === "payment_processor", "processador de pagamento");
check(reviewReasonLabel("PIX RECEBIDO Maria Jesuita Teno ***")?.key === "person_no_context", "PIX a pessoa sem contexto");
check(reviewReasonLabel("DEBITO AUTORIZADO")?.key === "unknown_merchant", "estabelecimento desconhecido");
check(reviewReasonLabel("")?.key === "no_evidence", "sem evidência");
check(!!reviewReasonLabel("PIX RECEBIDO Maria ***")?.label, "motivo tem rótulo legível");

if (failed) { console.error(`\n${failed} teste(s) de PROVENIÊNCIA FALHARAM`); process.exit(1); }
console.log("\nPROVENIÊNCIA (origem + motivo de revisão): TODOS PASSARAM");
