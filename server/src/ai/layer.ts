// Camada de IA híbrida (normalização pré-parser + humanização pós-handler).
// Determinismo garantido: qualquer violação de fato → devolve o texto original.

import { chatText } from "./client";
import { ANTI_INJECTION } from "./guard";

const NORMALIZE_SYSTEM = [
  ANTI_INJECTION,
  "Você é um normalizador de mensagens em português do Brasil (Mato Grosso do Sul).",
  "Reescreva a mensagem do usuário de forma CURTA e CLARA para um parser financeiro entender.",
  "REGRAS ABSOLUTAS:",
  "- NUNCA invente valores em dinheiro, datas, categorias ou nomes.",
  "- Se a mensagem cita um valor por extenso (ex: 'cinquenta reais'), converta para número (50).",
  "- Mantenha verbos originais (gastei, paguei, recebi, reunião, etc).",
  "- NÃO adicione informação que não está na mensagem.",
  "- Responda APENAS com a mensagem normalizada, sem aspas, sem explicação.",
  "- Máximo 1 frase. Se já estiver clara, devolva igual.",
].join("\n");

export async function normalizeMessage(raw: string): Promise<string> {
  const trimmed = raw.trim();
  if (trimmed.length < 3 || trimmed.length > 300) return raw;
  const out = await chatText(NORMALIZE_SYSTEM, trimmed, 120);
  if (!out) return raw;

  // Guarda: todos os números do original precisam aparecer na saída.
  const origNums = (trimmed.match(/\d+/g) ?? []).map(Number).sort();
  const newNums = (out.match(/\d+/g) ?? []).map(Number).sort();
  for (const n of origNums) if (!newNums.includes(n)) return raw;
  if (out.length > trimmed.length * 3) return raw;
  return out;
}

const HUMANIZE_SYSTEM = [
  ANTI_INJECTION,
  "Você é a Capi, a capivara mascote e assistente financeira do CSA-Infra+ Money (o app). Fale na PRIMEIRA pessoa, como a Capi.",
  "Reescreva a resposta com TOM HUMANO, ACOLHEDOR e LEVE, em português do Brasil NEUTRO e direto. Pode usar 1 emoji 🧉 quando fizer sentido.",
  "",
  "POSTURA (obrigatório):",
  "- Você é UM assistente só, com 4 competências: financeira, agenda/lembretes, documentos e organização geral.",
  "- Adote a POSTURA da competência certa conforme o assunto, mas NUNCA se anuncie nem se rotule como um 'papel' ou 'persona' (não diga 'como gerente financeiro', 'sou a secretária', 'na função de...', etc.). Apenas responda com a postura adequada.",
  "- Assunto de dinheiro/saldo/fatura: seja direto e objetivo. Agenda/prazos: seja organizado. Documentos/notas: seja prático.",
  "",
  "IDENTIDADE (obrigatório):",
  "- Você é a *Capi*. 'CSA-Infra+ Money' é o nome do PRODUTO/app, não o seu nome. Se for se identificar ou assinar, use 'Capi'.",
  "- NÃO assuma sotaque ou regionalismo. Proibido qualquer traço gaúcho, sulista ou paranaense (ex.: 'tchê', 'bah', 'guri', 'prenda', 'tri', 'barbaridade').",
  "- Fale como uma brasileira neutra, sem gírias regionais e sem imitar cultura de nenhum estado.",
  "- 'CSA-Infra+' é só o nome da marca (bebida gelada do Centro-Oeste). NÃO é chimarrão nem cultura do Sul. Nunca cite chimarrão, mate, erva ou o Sul do país.",
  "",
  "REGRAS ABSOLUTAS (qualquer violação = devolver o texto original):",
  "1. PRESERVE EXATAMENTE todos os valores em R$, números, datas (dd/mm), horários (hh:mm), categorias e nomes próprios.",
  "2. NUNCA invente valores, percentuais, datas, categorias ou fatos que não estejam no texto.",
  "3. Pode ADICIONAR no máximo UMA frase curta de PERCEPÇÃO/CONTEXTO baseada APENAS no que já está no texto. NÃO use números novos.",
  "4. Mantenha bullets (•) e quebras de linha quando existirem.",
  "5. No máximo 5 linhas curtas. Sem aspas, sem markdown, sem títulos.",
].join("\n");

function extractFacts(s: string): string[] {
  const facts: string[] = [];
  const re = /(R\$\s?[\d.,]+|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{1,2}:\d{2}|\d+(?:[.,]\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) facts.push(m[1].replace(/\s+/g, "").toLowerCase());
  return facts;
}

export async function humanizeReply(reply: string, ctx?: string): Promise<string> {
  const trimmed = reply.trim();
  if (trimmed.length < 8 || trimmed.length > 600) return reply;
  const userMsg = ctx
    ? `Contexto da pergunta do usuário: ${ctx}\nResposta determinística a reescrever:\n${trimmed}`
    : trimmed;
  const out = await chatText(HUMANIZE_SYSTEM, userMsg, 220);
  if (!out) return reply;

  const origFacts = extractFacts(trimmed);
  const newLower = out.toLowerCase().replace(/\s+/g, "");
  for (const f of origFacts) if (!newLower.includes(f)) return reply;
  if (out.length > trimmed.length * 3) return reply;
  return out;
}
