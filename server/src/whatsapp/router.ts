// Roteador do bot WhatsApp: ponto único de entrada.
// Classifica intent (transaction | commitment | query | fallback) e despacha.
// Reutilizado pela rota HTTP (/api/whatsapp/inbound) e pela ponte Baileys.

import { one, query } from "../db";
import { config } from "../config";
import { logSystem } from "../lib/syslog";
import { checkRateLimit } from "../lib/ratelimit";
import { maybeSendFullWelcome } from "../lib/welcome";
import { normalize } from "./normalize";
import { phoneCandidates } from "../lib/phone";
import { handleTransactionMessage, handleCommitmentMessage, handleAudioConfirmReply, AUDIO_CONFIRM_STATE } from "./handlers";
import { classifyTaskIntent, handleTaskMessage } from "./tasks";
import { classifyChargeIntent, handleChargeMessage } from "./charges";
import { classifyCardIntent, handleCardMessage } from "./cards";
import { classifyCorrectionIntent, handleCorrection } from "./corrections";
import { generateMonthlyReportPng } from "./report";
import { classifyBudgetIntent, handleBudget } from "./budgets";
import { getPendingState, clearPendingState, handlePendingStatementReply, beginDedupFlow } from "./statementActions";
import { CATEGORIZE_STATE, handleCategorizeReply } from "./categorizeFlow";
import { maybeSetAssistantName } from "./assistantName";
import { triggerGoogleSync } from "../lib/googleSync";
import { detectInjection } from "./injection";
import { runAssistant, classifyAssistantRegex, classifyAssistantAI } from "./assistant";
import { normalizeMessage, humanizeReply } from "../ai/layer";
import { transcribeAudio } from "../ai/client";
import { aiConfigStatus } from "../ai/runtime";

const SOURCE = "whatsapp-router";
type RouteIntent = "correction" | "report" | "budget" | "card" | "transaction" | "commitment" | "task" | "charge" | "query" | "fallback";

// "resumo do mês", "relatório", "gráfico", "extrato" → relatório visual (imagem).
const REPORT_RE = /\b(resumo|relatorio|grafico|extrato)\b/;

const FALLBACK_REPLY = [
  "Não entendi. Tenta algo como:",
  "• Gastei 50 no mercado",
  "• Recebi o salário de 2000",
  "• Quanto gastei hoje?",
  "• Tenho reunião amanhã às 14h",
  "• Tarefa: ligar pro contador",
  "• Minhas tarefas",
  "• Cobrar João 500 dia 10",
  "• Quem me deve",
  "",
  "Ou manda *ajuda* pra ver tudo que eu faço. 🧉",
].join("\n");

// Cardápio de capacidades — reenviado quando o usuário pede "ajuda/menu". Antes
// isso só aparecia na mensagem de boas-vindas (uma única vez).
const HELP_REPLY = [
  "Aqui está tudo que eu faço 🧉 É só falar naturalmente, por texto ou áudio:",
  "",
  "💸 *Gastos e receitas*",
  '• "gastei 50 no mercado"',
  '• "recebi o salário de 2000"',
  '• "gastei 50 no mercado e 30 no uber" (vários de uma vez)',
  '• "comprei uma TV em 10x de 200" (parcelado)',
  "",
  "✏️ *Corrigir o último lançamento*",
  '• "corrige pra 30" · "muda categoria pra transporte"',
  '• "apaga o último"',
  "",
  "📊 *Consultar*",
  '• "quanto gastei hoje?" · "gastos da semana passada"',
  '• "saldo do mês" · "gastei mais que mês passado?"',
  '• "resumo do mês" (te mando um gráfico 📈)',
  "",
  "🎯 *Metas*",
  '• "põe um teto de 1000 em alimentação" · "minhas metas"',
  "",
  "📅 *Compromissos e tarefas*",
  '• "reunião amanhã às 14h" · "remarca a reunião pra sexta às 15h" · "cancela a reunião"',
  '• "tarefa: ligar pro contador" · "minhas tarefas" · "concluí ligar pro contador"',
  '• "adia a tarefa ligar pro contador pra amanhã"',
  "",
  "🤝 *Cobranças*",
  '• "cobrar João 500 dia 10" · "quem me deve" · "paguei o João"',
  "",
  "📎 *Documentos:* manda a foto/PDF do comprovante que eu guardo pra você.",
  "",
  "Manda quando quiser! 🚀",
].join("\n");

// "ajuda", "menu", "o que você faz", "?" etc. — pedido de ajuda reconhecível.
const HELP_RE = /^\s*(ajuda|menu|comandos?|help|op[çc][õo]es|o que (voc[êe]|vc) (faz|sabe|consegue)|o que (d[áa] pra|posso) fazer|como funciona|\?+)\s*[?!.]*\s*$/i;

// Link de renovação (Pix) e do site, para colar nas respostas de bloqueio.
function payLink(): string {
  const base = config.publicUrl.replace(/\/$/, "");
  return base ? `${base}/pay-pix` : "o site do CSA-Infra+ Money";
}
function siteLink(): string {
  const base = config.publicUrl.replace(/\/$/, "");
  return base || "o site do CSA-Infra+ Money";
}

const TRANSACTION_VERBS = ["gastei", "paguei", "comprei", "saiu", "torrei", "perdi", "recebi", "ganhei", "entrou", "caiu"];
const COMMIT_KEYWORDS = [
  "reuniao", "reunião", "compromisso", "consulta", "agendar", "marcar", "lembrete",
  "aniversario", "aniversário", "encontro", "boleto", "fatura", "vencimento", "vence", "cartao", "cartão",
];
const TIME_HINT = /\b(amanha|amanhã|hoje|depois de amanha|depois de amanhã|domingo|segunda|terca|terça|quarta|quinta|sexta|sabado|sábado|dia\s+\d{1,2}|às?\s+\d{1,2}|\d{1,2}\s*[:h]\s*\d{0,2}|\d{1,2}\s*h)\b/i;
const QUERY_HINT = /\b(quanto|qual|quais|quanta|tenho|saldo|gastei|gastos?|recebi|receitas?|despesas?|compromissos?|pagar|receber)\b/i;
const QUESTION_HINT = /\?\s*$/;

function looksLikeTransaction(t: string): boolean {
  const hasVerb = TRANSACTION_VERBS.some((v) => t === v || t.startsWith(v + " ") || t.includes(" " + v + " ") || t.includes(v + " "));
  return hasVerb && /\d/.test(t);
}
function looksLikeCommitment(t: string): boolean {
  return COMMIT_KEYWORDS.some((k) => t.includes(k)) && TIME_HINT.test(t);
}
// Classifica no texto CRU (raw) para os comandos — a normalização por IA pode
// reescrever "tarefa:"/"apaga a tarefa" e quebrar o gatilho. Usa a versão
// normalizada (aiNorm, com "cinquenta"→50) só onde ajuda: transação e compromisso.
function classifyRoute(raw: string, aiNorm: string): { intent: RouteIntent; method: "regex" } {
  const t = normalize(raw);
  const tn = normalize(aiNorm);
  if (!t) return { intent: "fallback", method: "regex" };
  // Correção primeiro ("apaga o último", "corrige pra 50"): são comandos
  // explícitos e os verbos (apaga/corrige/muda) não colidem com os de transação.
  if (classifyCorrectionIntent(raw)) return { intent: "correction", method: "regex" };
  if (REPORT_RE.test(t)) return { intent: "report", method: "regex" };
  // Cartão ANTES de meta/transação: o cadastro tem "limite", que colidiria com o
  // "limite/teto" das metas. classifyCardIntent exige "cartão"+fecha+vence (ou
  // "fatura"), então não rouba metas nem compras — retorna null nesses casos.
  if (classifyCardIntent(raw)) return { intent: "card", method: "regex" };
  if (classifyBudgetIntent(raw)) return { intent: "budget", method: "regex" };
  // Cancelar tarefa/compromisso: rota explícita (o handler decide cancelar em vez
  // de criar). Precisa vir antes da transação e do "looksLikeCommitment" de criação.
  const cancelVerb = /^(cancela|cancele|cancelar|desmarca|desmarque|desmarcar|apaga|apague|apagar|exclui|exclua|excluir|remove|remover)\b/.test(t);
  if (cancelVerb && /\btarefa\b/.test(t)) return { intent: "task", method: "regex" };
  if (cancelVerb && /(reuniao|compromisso|consulta|agenda|evento|encontro)/.test(t)) return { intent: "commitment", method: "regex" };
  // Remarcar/adiar tarefa ou compromisso ("adia a tarefa X pra sexta",
  // "remarca a reunião pra sábado às 15h"). O handler atualiza a data.
  const rescheduleVerb = /^(adia|adie|adiar|remarca|remarque|remarcar|reagenda|reagende|reagendar|passa|passar)\b/.test(t);
  if (rescheduleVerb && /\btarefa\b/.test(t)) return { intent: "task", method: "regex" };
  if (rescheduleVerb && /(reuniao|compromisso|consulta|agenda|evento|encontro)/.test(t)) return { intent: "commitment", method: "regex" };
  // Transação: "gastei 50 no mercado" é o caso mais comum e os gatilhos
  // de tarefa não colidem com ele (exigem "tarefa:", "lembrar de", etc).
  // TM-013: o VERBO precisa vir do texto CRU — a normalização por IA não pode
  // "criar" uma transação inserindo verbo (ex.: previsão "aluguel 1500"). O
  // dígito pode vir da versão normalizada ("gastei cinquenta" → 50).
  const txVerbRaw = TRANSACTION_VERBS.some((v) => t === v || t.startsWith(v + " ") || t.includes(" " + v + " ") || t.includes(v + " "));
  if (txVerbRaw && /\d/.test(tn)) return { intent: "transaction", method: "regex" };
  // Tarefa antes de compromisso: "lembrar de pagar o boleto amanhã" bate nos
  // dois (boleto+amanhã), e o gatilho explícito de tarefa deve ganhar.
  if (classifyTaskIntent(raw)) return { intent: "task", method: "regex" };
  // Cobrança antes de query: "minhas contas a pagar" cai no QUERY_HINT ("pagar")
  // e viraria pergunta ao assistente em vez de listar as cobranças.
  if (classifyChargeIntent(raw)) return { intent: "charge", method: "regex" };
  if (looksLikeCommitment(tn)) return { intent: "commitment", method: "regex" };
  if (QUESTION_HINT.test(raw) || QUERY_HINT.test(t)) return { intent: "query", method: "regex" };
  return { intent: "fallback", method: "regex" };
}

export async function findUserByPhone(phone: string): Promise<{ id: string; subscription_status: string; assistant_name: string | null } | null> {
  // Casa com/sem o nono dígito: o WhatsApp pode reportar o número num formato e
  // o perfil ter o outro (ver lib/phone).
  const candidates = phoneCandidates(phone);
  const { rows } = await query<{ id: string; subscription_status: string; assistant_name: string | null }>(
    "SELECT id, subscription_status, assistant_name FROM public.profiles WHERE phone_number = ANY($1)",
    [candidates],
  );
  if (rows.length === 0) return null;
  // TM-009: colisão de identidade (ex.: dois perfis com/sem o 9º dígito casam o
  // mesmo número). NUNCA escolher um silenciosamente — fail-closed + alerta ao
  // operador, senão o lançamento de A poderia cair na conta de B.
  const distinct = new Set(rows.map((r) => r.id));
  if (distinct.size > 1) {
    await logSystem(SOURCE, "error",
      "Colisão de telefone: múltiplos perfis casam o mesmo número (fail-closed, não roteado)",
      { phone, matched: rows.length });
    return null;
  }
  return rows[0];
}

/** Remove o VOCATIVO do nome do assistente do início da mensagem: "Valquíria, gastei
 *  10" → "gastei 10". Case/acento-insensível. Nome OPCIONAL — sem nome (ou sem casar),
 *  intacto. Segurança (nomes comuns): um nome "cru" (sem vírgula NEM saudação) só é
 *  removido se o que vem DEPOIS é um comando (verbo 1ª pessoa/pergunta) — assim
 *  "Ana pagou 20" (3ª pessoa) NÃO vira "pagou 20", mas "Valquíria gastei 10" funciona. */
const GREETINGS = new Set(["oi", "ei", "ola", "opa", "ok", "hey", "eai", "alo"]);
const COMMANDS = new Set([
  "gastei", "gasto", "gastar", "paguei", "pago", "pagar", "recebi", "receber", "ganhei", "comprei", "comprar",
  "me", "quanto", "quanta", "quantos", "qual", "quais", "quero", "queria", "meu", "minha", "meus", "minhas",
  "cade", "mostra", "mostrar", "lista", "listar", "anota", "anotar", "registra", "registrar", "adiciona",
  "adicionar", "cria", "criar", "lembra", "lembrar", "lembre", "saldo", "extrato", "resumo", "relatorio",
  "ajuda", "apaga", "apagar", "exclui", "excluir", "transferi", "tira", "poe", "bota", "cancela", "agenda", "agendar",
]);
export function stripAssistantVocative(text: string, name: string | null | undefined): string {
  if (!name || !text) return text;
  const nameTokens = normalize(name).split(/\s+/).filter(Boolean);
  if (!nameTokens.length) return text;
  const words = text.trimStart().split(/\s+/);
  let i = 0;
  const hadGreeting = !!words[0] && GREETINGS.has(normalize(words[0]).replace(/[,:!.?]+$/, ""));
  if (hadGreeting) i++;
  let hadPunct = false;
  for (let k = 0; k < nameTokens.length; k++) {
    const w = words[i + k];
    if (!w || normalize(w).replace(/[,:!.?]+$/, "") !== nameTokens[k]) return text; // não casou → intacto
    if (k === nameTokens.length - 1 && /[,:!.?]$/.test(w)) hadPunct = true;
  }
  const restWords = words.slice(i + nameTokens.length);
  const rest = restWords.join(" ").replace(/^[\s,:!.?–-]+/, "").trim();
  if (!rest.length) return text; // só o nome → mantém (vira fallback/ajuda)
  // Nome "cru" (sem saudação nem pontuação): só remove se o próximo é um comando.
  if (!hadGreeting && !hadPunct && !COMMANDS.has(normalize(restWords[0] ?? "").replace(/[,:!.?]+$/, ""))) return text;
  return rest;
}

export interface InboundMessage {
  phone_number: string;
  message: string;
  original_type: "text" | "audio";
  timestamp: string;
  audio_base64?: string;
  audio_mime?: string;
  /** JID exato de quem enviou (ex.: @lid) — usado nos envios proativos. */
  sender_jid?: string;
  /** ID estável da mensagem no provider (wamid da Meta / key.id do Baileys).
   *  Usado como base de idempotência para não duplicar na reentrega (TM-003). */
  provider_message_id?: string;
}

// Processa uma mensagem e devolve a resposta em texto para o usuário.
export async function processInbound(input: InboundMessage): Promise<{ reply: string; image?: { png: Buffer; caption: string } }> {
  const { phone_number, original_type, timestamp } = input;

  // TM-014: controles BARATOS (rate-limit + identificação) ANTES do STT e da
  // normalização por IA (as chamadas caras) — número desconhecido/flood não
  // queima tokens. STT/normalização só rodam para usuário reconhecido.
  if (!(await checkRateLimit(SOURCE, phone_number, 30, 60))) {
    await logSystem(SOURCE, "warn", "Rate limit excedido", { phone_number });
    return { reply: "Você está enviando mensagens muito rápido. Espera um instante e tenta de novo." };
  }
  const user = await findUserByPhone(phone_number);
  if (!user) {
    await logSystem(SOURCE, "warn", "Perfil não encontrado", { phone_number, original_type });
    return {
      reply: [
        "Não achei uma conta do CSA-Infra+ Money com este número. 🧉",
        "",
        `Confira se o número ${phone_number} está salvo em "Meu Perfil" no site — é por ele que eu te reconheço aqui.`,
        `Se ainda não tem conta, crie a sua e cadastre este número: ${siteLink()}`,
      ].join("\n"),
    };
  }

  // STT (áudio → texto), só quando necessário.
  let rawMessage = input.message;
  let aiTranscription = false;
  if (original_type === "audio" && !rawMessage && input.audio_base64) {
    try {
      const stt = await transcribeAudio(input.audio_base64, input.audio_mime || "audio/ogg");
      if (stt?.text) { rawMessage = stt.text; aiTranscription = true; }
    } catch { /* fallback abaixo */ }
    if (!rawMessage) {
      // O critério é a INTENÇÃO do admin, não a presença da chave:
      // - IA ligada (aiOn) mas o STT não rodou (Gemini sem chave / fora do ar /
      //   quota / timeout) → indisponibilidade TEMPORÁRIA (desculpa + peça texto).
      //   Cobre o caso "provedor de chat = alternativo e Gemini indisponível".
      // - IA desligada de propósito → o áudio simplesmente não é oferecido.
      const st = await aiConfigStatus();
      const aiOn = st.enabled;
      await logSystem(SOURCE, "warn", aiOn ? "STT temporariamente indisponível" : "Áudio recebido com IA desligada",
        { has_b64: !!input.audio_base64, provider: st.provider });
      return {
        reply: aiOn
          ? "Puxa, desculpa o transtorno! 🧉 Minha transcrição de áudio está *temporariamente indisponível*. Me manda a mensagem por *texto* que eu registro na hora."
          : "Ainda não consigo ouvir áudios por aqui — me manda por texto que eu registro na hora. 🧉",
      };
    }
  }

  // Blindagem anti prompt-injection: sinaliza tentativas REAIS de manipulação
  // (para o admin monitorar) e força o caminho DETERMINÍSTICO — a mensagem
  // suspeita não passa pela IA (normalização, humanização, classificação).
  const injection = detectInjection(rawMessage);
  const suspicious = !!injection;
  if (injection) {
    await logSystem("security", "warn", "Tentativa de manipulação da IA", {
      phone_number, kind: injection.kind, snippet: injection.snippet, original_type,
    });
  }

  // Normalização IA (pré-parser). Em falha, mantém original. Pulada se suspeita.
  let message = rawMessage;
  let aiNormalized = false;
  if (!suspicious) {
    try {
      const norm = await normalizeMessage(rawMessage);
      if (norm && norm !== rawMessage) { message = norm; aiNormalized = true; }
    } catch { /* silencioso */ }
  }

  // Memoriza o JID exato desta conversa (geralmente @lid) — os envios proativos
  // usam ele para o WhatsApp conseguir descriptografar (evita "Aguardando mensagem").
  if (input.sender_jid && (input.sender_jid.endsWith("@lid") || input.sender_jid.endsWith("@s.whatsapp.net"))) {
    await query("UPDATE public.profiles SET wa_jid = $1 WHERE id = $2", [input.sender_jid, user.id]).catch(() => {});
  }

  // Nome próprio do assistente: remove o vocativo ("Valquíria, gastei 10" → "gastei
  // 10") antes de qualquer roteamento. Opcional — sem nome, nada muda.
  if (user.assistant_name) {
    rawMessage = stripAssistantVocative(rawMessage, user.assistant_name);
    message = stripAssistantVocative(message, user.assistant_name);
  }

  // Definir/limpar o nome do assistente pela conversa ("seu nome é Valquíria").
  const nameCmd = await maybeSetAssistantName(user.id, rawMessage);
  if (nameCmd) return { reply: nameCmd };

  // Ajuda/menu funciona para qualquer usuário reconhecido (inclusive inativo),
  // antes do bloqueio de assinatura — mostra o valor mesmo para quem não pagou.
  if (HELP_RE.test(rawMessage)) {
    await logSystem(SOURCE, "info", "Ajuda solicitada", {}, user.id);
    return { reply: HELP_REPLY };
  }

  if (user.subscription_status !== "active") {
    await logSystem(SOURCE, "warn", "Bloqueado: assinatura inativa",
      { subscription_status: user.subscription_status }, user.id);
    return {
      reply: [
        "Sua assinatura não está ativa, então não consigo registrar nada por aqui. 🧉",
        "",
        `Renove pelo Pix em segundos e a gente volta na hora: ${payLink()}`,
      ].join("\n"),
    };
  }

  // Pendência de extrato (registrar/excluir aguardando resposta) tem prioridade
  // sobre o roteamento normal — interpreta "registrar" / "excluir" / "sim" / "não".
  // Resposta não reconhecida → abandona a pendência e segue o fluxo (nada é apagado).
  const pending = await getPendingState(user.id);
  if (pending) {
    if (pending.state === AUDIO_CONFIRM_STATE) {
      // TM-004: resposta a uma confirmação de lançamento por áudio ("sim"/"não").
      const res = await handleAudioConfirmReply(SOURCE, user.id, phone_number, pending.context, rawMessage);
      if (res) return { reply: res.reply };
      await clearPendingState(user.id); // não reconhecida → abandona e segue o fluxo
    } else if (pending.state === CATEGORIZE_STATE) {
      // Resposta à pergunta de categoria (ambíguo). null = não era categoria → segue.
      const cat = await handleCategorizeReply(user.id, rawMessage);
      if (cat) return { reply: cat };
      await clearPendingState(user.id);
    } else {
      const handled = await handlePendingStatementReply(SOURCE, user.id, pending, rawMessage);
      if (handled) return { reply: handled.reply };
      await clearPendingState(user.id);
    }
  }

  // Comando "procurar duplicados" → lista lançamentos idênticos e oferece mesclar.
  if (/\b(duplicad\w*|duplicat\w*|repetid\w*)\b/.test(normalize(rawMessage))) {
    await logSystem(SOURCE, "info", "Busca de duplicados", {}, user.id);
    return { reply: await beginDedupFlow(user.id, phone_number) };
  }

  // Cloud API: a 1a mensagem do cliente ativo abre a janela de 24h → dispara a
  // boas-vindas COMPLETA (uma única vez). Fire-and-forget: não atrasa a resposta.
  void maybeSendFullWelcome(user.id);

  const cls = classifyRoute(rawMessage, message);
  let route: RouteIntent = cls.intent;
  let replyText = "";
  let imageOut: { png: Buffer; caption: string } | undefined;
  let success = true;

  try {
    if (route === "correction") {
      const out = await handleCorrection(SOURCE, user.id, rawMessage, classifyCorrectionIntent(rawMessage)!);
      replyText = out.reply; success = out.ok;
    } else if (route === "report") {
      const rep = await generateMonthlyReportPng(user.id);
      if (rep) { imageOut = rep; replyText = ""; }
      else { replyText = "Você ainda não tem gastos registrados neste mês pra montar o resumo. 🧉"; }
    } else if (route === "budget") {
      const out = await handleBudget(SOURCE, user.id, rawMessage, classifyBudgetIntent(rawMessage)!);
      replyText = out.reply; success = out.ok;
    } else if (route === "transaction") {
      const out = await handleTransactionMessage(SOURCE, { user, phone_number, message, original_type, timestamp, provider_message_id: input.provider_message_id });
      replyText = out.reply; success = out.ok;
    } else if (route === "commitment") {
      const out = await handleCommitmentMessage(SOURCE, { user, phone_number, message: rawMessage, original_type, timestamp });
      replyText = out.reply; success = out.ok;
    } else if (route === "task") {
      const out = await handleTaskMessage(SOURCE, user.id, rawMessage, classifyTaskIntent(rawMessage)!);
      replyText = out.reply; success = out.ok;
    } else if (route === "charge") {
      const out = await handleChargeMessage(SOURCE, user.id, rawMessage, classifyChargeIntent(rawMessage)!);
      replyText = out.reply; success = out.ok;
    } else if (route === "card") {
      const out = await handleCardMessage(SOURCE, user.id, rawMessage, classifyCardIntent(rawMessage)!);
      replyText = out.reply; success = out.ok;
    } else if (route === "query") {
      let qcls = classifyAssistantRegex(rawMessage);
      // Só recorre à IA para classificar se a mensagem não for suspeita.
      if (qcls.intent === "fallback" && !suspicious) qcls = await classifyAssistantAI(rawMessage);
      if (qcls.intent === "fallback") { route = "fallback"; replyText = FALLBACK_REPLY; }
      else { replyText = (await runAssistant(user.id, rawMessage, qcls)).reply; }
    } else {
      replyText = FALLBACK_REPLY;
    }
  } catch (e) {
    success = false;
    await logSystem(SOURCE, "error", "Handler falhou",
      { route, error: e instanceof Error ? e.message : "unknown" }, user.id);
    replyText = "Tive um problema agora. Tenta de novo em instantes.";
  }

  // Auto-sync Google Agenda: compromisso/tarefa/cobrança criado/alterado pelo WhatsApp.
  if (success && (route === "commitment" || route === "task" || route === "charge")) triggerGoogleSync(user.id);

  await logSystem(SOURCE, success ? "info" : "warn", "Roteado", {
    intent_detected: cls.intent, route, original_type,
    ai_normalized: aiNormalized, ai_transcription: aiTranscription,
  }, user.id);

  // Humanização (pós-handler). Pula no fallback e em mensagens suspeitas.
  // Linhas de AVISO (🚨/🟡/⚠️ — estouro de limite/meta) são protegidas: não passam
  // pela IA (que às vezes reescreve e descarta), são reanexadas literais no fim.
  let finalReply = replyText;
  if (success && route !== "fallback" && !suspicious) {
    const alertRe = /^\s*(🚨|🟡|⚠️)/;
    const alertLines = replyText.split("\n").filter((l) => alertRe.test(l));
    const humanizable = replyText.split("\n").filter((l) => !alertRe.test(l)).join("\n").trim();
    try {
      const h = humanizable ? await humanizeReply(humanizable, rawMessage) : "";
      finalReply = alertLines.length ? `${h}\n\n${alertLines.join("\n")}`.trim() : h;
    } catch { finalReply = replyText; }
  }
  return { reply: finalReply, image: imageOut };
}
