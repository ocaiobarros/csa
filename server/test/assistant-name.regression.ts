// Regressão do VOCATIVO do assistente: "Valquíria, gastei 10" → "gastei 10".
// Nome é opcional (sem nome/sem casar → mensagem intacta). Roda: npx tsx test/assistant-name.regression.ts
import { stripAssistantVocative } from "../src/whatsapp/router";

let fail = 0;
const check = (inp: string, name: string | null, exp: string) => {
  const got = stripAssistantVocative(inp, name);
  const ok = got === exp;
  console.log(`${ok ? "PASS" : "FAIL"}: "${inp}" (${name}) → "${got}"${ok ? "" : ` (esperado "${exp}")`}`);
  if (!ok) fail++;
};

check("Valquíria, gastei 10 no mercado", "Valquíria", "gastei 10 no mercado");
check("valquiria gastei 10", "Valquíria", "gastei 10");             // sem acento/minúsculo
check("oi Valquíria, quanto gastei hoje?", "Valquíria", "quanto gastei hoje?"); // saudação + nome
check("gastei 10 no mercado", "Valquíria", "gastei 10 no mercado"); // não menciona o nome → intacto
check("gastei 10", null, "gastei 10");                              // sem assistant_name
check("Valquíria", "Valquíria", "Valquíria");                       // só o nome → mantém (vira fallback/ajuda)
check("Bianca me lembra de pagar a luz", "Bianca", "me lembra de pagar a luz");
check("assistente gastei 5", "Valquíria", "assistente gastei 5");   // outra palavra ≠ nome → intacto
// Segurança: nome "cru" (sem vírgula/saudação) só é removido antes de um COMANDO.
check("Ana pagou 20 pra ela", "Ana", "Ana pagou 20 pra ela");   // 3ª pessoa → NÃO remove (não engole)
check("Ana, paguei 20", "Ana", "paguei 20");                    // com vírgula → remove
check("Valquíria gastei 10", "Valquíria", "gastei 10");         // comando → remove
check("Bianca comprei pão", "Bianca", "comprei pão");           // comando → remove

console.log(fail === 0 ? "\nVOCATIVO DO ASSISTENTE: TODOS PASSARAM ✅" : `\n${fail} FALHA(S) ❌`);
process.exit(fail === 0 ? 0 : 1);
