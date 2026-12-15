// Cliente de IA — plugin OPCIONAL, MULTI-PROVEDOR (Gemini e um alternativo).
// Ambos falam o formato chat/completions → postChat.
// O provedor/modelo/ligado vêm do runtime (env + setting do /admin).
// Regra de ouro: desabilitado/sem chave/timeout/erro → retorna null e o chamador
// usa o caminho determinístico (regex). A IA nunca inventa dados.
//
// STT (áudio) é DESACOPLADO do provedor de chat: sempre via Gemini nativo, que é
// o único que aceita o OGG/Opus do WhatsApp. Sem chave Gemini → sem transcrição.

import { config } from "../config";
import { logger } from "../logger";
import { getAiRuntime, resolveGeminiKey } from "./runtime";
import { directionFromMarker } from "./direction";

const TIMEOUT_MS = 4000;
// STT: áudios longos demoram (≈15s p/ 1 min no gemini-3.5-flash). O webhook Cloud já
// responde 200 na hora e transcreve async, então um timeout generoso não faz a Meta
// reenviar. 9s cortava voice notes > ~40s e o usuário via "transcrição indisponível".
const STT_TIMEOUT_MS = 45000;

// POST chat/completions (Gemini ou alternativo) em <baseUrl>/chat/completions.
async function postChat(baseUrl: string, apiKey: string, body: unknown, timeout: number): Promise<Record<string, unknown> | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      logger.warn({ status: res.status }, "IA: resposta não-ok do gateway chat/completions");
      return null;
    }
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type Choice = { message?: { content?: unknown; tool_calls?: Array<{ function?: { arguments?: string } }> } };

// Texto livre (ex.: normalização/humanização).
export async function chatText(system: string, user: string, maxTokens = 220): Promise<string | null> {
  const rt = await getAiRuntime();
  if (!rt.enabled) return null;

  const json = await postChat(rt.baseUrl, rt.apiKey, {
    model: rt.model,
    max_tokens: maxTokens,
    temperature: 0.3,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  }, TIMEOUT_MS);
  const choice = (json?.choices as Choice[] | undefined)?.[0];
  const text = choice?.message?.content;
  return typeof text === "string" ? text.trim() : null;
}

// Chamada com function/tool calling. Retorna os argumentos já parseados.
export async function chatTool(
  system: string,
  user: string,
  tool: Record<string, unknown>,
  toolName: string,
): Promise<Record<string, unknown> | null> {
  const rt = await getAiRuntime();
  if (!rt.enabled) return null;

  const json = await postChat(rt.baseUrl, rt.apiKey, {
    model: rt.model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    tools: [tool],
    tool_choice: { type: "function", function: { name: toolName } },
  }, TIMEOUT_MS);
  const choice = (json?.choices as Choice[] | undefined)?.[0];
  const args = choice?.message?.tool_calls?.[0]?.function?.arguments;
  if (!args) return null;
  try {
    return JSON.parse(args) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// Um lançamento financeiro lido de uma nota/comprovante/extrato.
// `time` = hora real da operação (HH:MM:SS) SÓ quando aparece no documento; senão null.
export interface StatementItem { type: "income" | "expense"; amount: number; category: string; description: string; date: string | null; time: string | null; direction_evidence: string | null; balance_after: number | null; balance_affecting?: boolean }

// Extrai um JSON de dentro de um texto (tolera cercas ```json e ruído ao redor).
function parseJsonLoose(text: string): Record<string, unknown> | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]) as Record<string, unknown>; } catch { return null; }
}

const STATEMENT_TIMEOUT_MS = 30000; // extrato tem muitos itens → mais lento que 1 nota
// Teto de saída: cada lançamento gasta ~30-40 tokens; 32768 cobre ~700-800
// lançamentos numa única leitura. O modelo aceita até 65k, mas acima disso o
// TEMPO (não o token) vira o limite — por isso PDF é processado em background.
// Se ainda assim truncar, o parser resiliente aproveita todos os itens completos.
const STATEMENT_MAX_TOKENS = 32768;
const RETRIABLE_STATUS = new Set([429, 500, 502, 503, 504]); // Gemini dá 503 sob carga
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Chama o Gemini NATIVO (generateContent) com um arquivo inline (imagem OU PDF) e
// devolve o TEXTO da resposta. É o caminho para PDF, que o gateway chat/completions
// não aceita. Requer chave Gemini (independe do provedor de chat, igual ao STT).
// Concatena TODAS as parts (o modelo às vezes fragmenta a resposta) e faz retry
// em erros transitórios (503 "overloaded", timeout).
async function geminiInlineVision(prompt: string, fileB64: string, fileMime: string, maxTokens: number): Promise<string | null> {
  const key = await resolveGeminiKey();
  if (!key) return null;
  const nativeBase = geminiNativeBase();
  if (!nativeBase) return null;
  const url = `${nativeBase}/models/${config.ai.geminiModel}:generateContent`;
  const body = JSON.stringify({
    contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: fileMime, data: fileB64 } }] }],
    generationConfig: { temperature: 0, maxOutputTokens: maxTokens },
  });

  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await sleep(700 * attempt);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), STATEMENT_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body,
      });
      if (!res.ok) {
        logger.warn({ status: res.status, attempt }, "IA(visão): resposta não-ok do Gemini nativo");
        if (RETRIABLE_STATUS.has(res.status)) continue; // transitório → tenta de novo
        return null; // 4xx definitivo (400/401/…): não adianta insistir
      }
      const json = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
      const parts = json.candidates?.[0]?.content?.parts;
      const text = Array.isArray(parts) ? parts.map((p) => (typeof p.text === "string" ? p.text : "")).join("").trim() : "";
      return text || null;
    } catch {
      // timeout/rede: tenta de novo enquanto houver tentativas
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function statementSystem(categories: string[]): string {
  return (
    "Você lê comprovantes, notas fiscais, recibos E EXTRATOS bancários/Pix/cartão brasileiros e extrai TODOS os lançamentos financeiros. " +
    "Responda SOMENTE um JSON válido, sem texto ao redor, no formato exato: " +
    '{"opening_balance": number ou null, "items": [{"type": "income ou expense", "amount": number, "category": string, "description": string, "date": "AAAA-MM-DD", "time": "HH:MM:SS", "dc": "marcador literal", "direction_evidence": "signed_amount|dc_suffix|credit_debit_column|description", "balance_after": number ou null}]}. ' +
    "opening_balance = número do 'SALDO ANTERIOR' do extrato (só o valor, sem a letra), null se não houver. " +
    "balance_after = número da coluna SALDO daquele lançamento (só o valor, sem a letra D/C), null se a linha não trouxer saldo. " +
    "dc = TRANSCREVA o marcador LITERAL de direção que aparece na linha: '-' (valor negativo), '+' (positivo), 'D' (letra ao lado do valor), 'C' (letra ao lado do valor), ou null se a linha não tiver marcador. Copie o caractere impresso, NÃO interprete. (A letra D/C do SALDO NÃO conta — só a que fica ao lado do VALOR do lançamento.) " +
    "Um EXTRATO tem VÁRIOS lançamentos (um item por linha de movimentação); um comprovante avulso tem só um. " +
    "DIREÇÃO (income=entrada/crédito, expense=saída/débito) vem da ESTRUTURA, nesta prioridade: " +
    "(1) SINAL do valor: '-'/'−' = expense, '+' = income [direction_evidence='signed_amount']; " +
    "(2) SUFIXO ao lado do valor: 'D' = expense, 'C' = income [direction_evidence='dc_suffix']; " +
    "(3) COLUNA em que o valor está: Débito = expense, Crédito = income [direction_evidence='credit_debit_column']. " +
    "A DESCRIÇÃO ('Pix recebido/enviado', 'pagamento') é evidência FRACA [direction_evidence='description'] e NUNCA sobrescreve sinal/sufixo/coluna. " +
    "CUIDADO: o 'C'/'D' da coluna SALDO é do SALDO, NÃO do lançamento — não use o saldo para definir a direção. " +
    "Números na coluna 'Docto.'/'Nr. Doc' NÃO são hora. Linhas de SALDO (saldo do dia, saldo anterior, saldo disponível, totais) NÃO são lançamentos — ignore-as. " +
    "amount = valor do lançamento, SEMPRE positivo (número com ponto decimal). " +
    "description = contraparte ou estabelecimento (curto). " +
    `category = escolha uma destas: ${categories.join(", ")}. ` +
    "REGRA: entrada (income) cuja contraparte é NOME DE PESSOA FÍSICA (ex.: 'João Silva', 'Maria Souza') → category 'PIX' (não Salário, não Reembolso). Empresa/instituição (LTDA, Banco, FGTS, juros, etc.) segue a categoria adequada. " +
    "date = data do lançamento no formato AAAA-MM-DD (use o ano do extrato; null se não houver). " +
    "time = hora da operação no formato HH:MM:SS EXATAMENTE como aparece na linha (ex.: 14:37:52). Se a linha NÃO mostrar hora, use null. NUNCA invente hora. " +
    "IGNORE linhas de saldo (saldo anterior, saldo do dia, saldo disponível) e totais — não são lançamentos. " +
    'Se não houver nenhum lançamento financeiro, devolva {"items": []}.'
  );
}

function parseStatementItems(content: string, categories: string[]): StatementItem[] {
  // Extrai cada objeto PLANO {...} da resposta, em vez de exigir que o JSON externo
  // feche. Resiliente a truncamento (finishReason=MAX_TOKENS): o último objeto
  // cortado simplesmente não casa, mas todos os completos são aproveitados. Os
  // itens são planos (sem aninhamento), então o regex não confunde com o {"items":…}.
  const objs = content.match(/\{[^{}]*\}/g);
  if (!objs) return [];
  const byLower = new Map(categories.map((c) => [c.toLowerCase(), c]));
  const DIR_EVID = new Set(["signed_amount", "dc_suffix", "credit_debit_column", "description"]);
  const out: StatementItem[] = [];
  for (const chunk of objs) {
    let o: Record<string, unknown>;
    try { o = JSON.parse(chunk) as Record<string, unknown>; } catch { continue; }
    const amount = Number(o.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue; // não é item / sem valor → descarta
    // Direção: o MARCADOR LITERAL (sinal +/−, sufixo D/C) manda sobre a
    // interpretação da IA — que tende a inverter débito de PIX pra pessoa em
    // "recebido". Só cai na interpretação (o.type) quando não há marcador.
    const fallback: "income" | "expense" = o.type === "income" ? "income" : "expense";
    const aiEvidence = typeof o.direction_evidence === "string" && DIR_EVID.has(o.direction_evidence) ? o.direction_evidence : null;
    const { type, evidence } = directionFromMarker(typeof o.dc === "string" ? o.dc : null, fallback, aiEvidence);
    const catRaw = typeof o.category === "string" ? o.category.trim() : "";
    const category = byLower.get(catRaw.toLowerCase()) ?? catRaw; // casa nome canônico se possível
    const date = typeof o.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : null;
    // Hora só se vier no formato HH:MM(:SS) — normaliza pra HH:MM:SS. Nunca inventa.
    let time: string | null = null;
    if (typeof o.time === "string") {
      const m = o.time.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      if (m) time = `${m[1].padStart(2, "0")}:${m[2]}:${m[3] ?? "00"}`;
    }
    const description = typeof o.description === "string" ? o.description.slice(0, 120) : "";
    const balAfter = Number(o.balance_after);
    const balance_after = Number.isFinite(balAfter) ? Math.round(balAfter * 100) / 100 : null;
    out.push({ type, amount: Math.round(amount * 100) / 100, category, description, date, time, direction_evidence: evidence, balance_after });
    if (out.length >= 300) break; // trava de segurança contra respostas gigantes
  }
  return out;
}

/**
 * Lê uma imagem (foto/print) ou PDF de comprovante, nota OU EXTRATO e extrai a
 * LISTA de lançamentos (entradas e saídas). Uma nota avulsa vira lista de 1; um
 * extrato vira lista de N. Imagem: via chat/completions (provedor ativo). PDF: via
 * Gemini nativo (exige chave Gemini). Retorna:
 *  - null  → IA desligada, arquivo grande demais, tipo não suportado ou falha;
 *  - []    → não achou nenhum lançamento financeiro (cai no "só arquivei");
 *  - [...] → lançamentos lidos. Nunca inventa: valor ausente → item descartado.
 */
export interface StatementExtraction { items: StatementItem[]; openingBalance: number | null }

export async function extractStatement(bytes: Buffer, mime: string, categories: string[]): Promise<StatementExtraction | null> {
  const rt = await getAiRuntime();
  if (!rt.enabled) return null;
  const cleanMime = mime.split(";")[0].trim() || "application/octet-stream";
  const b64 = bytes.toString("base64");
  const system = statementSystem(categories);
  const userText = "Extraia TODOS os lançamentos deste arquivo (nota, comprovante ou extrato).";

  let content: string | null = null;
  if (cleanMime === "application/pdf") {
    if (b64.length > 14_000_000) return null; // ~10 MB de PDF
    content = await geminiInlineVision(`${system}\n\n${userText}`, b64, cleanMime, STATEMENT_MAX_TOKENS);
  } else if (cleanMime.startsWith("image/")) {
    if (b64.length > 8_000_000) return null; // ~6 MB de imagem
    const reqBody = {
      model: rt.model,
      max_tokens: STATEMENT_MAX_TOKENS,
      temperature: 0,
      messages: [
        { role: "system", content: system },
        {
          role: "user",
          content: [
            { type: "text", text: userText },
            { type: "image_url", image_url: { url: `data:${cleanMime};base64,${b64}` } },
          ],
        },
      ],
    };
    for (let attempt = 0; attempt < 2 && content === null; attempt++) {
      if (attempt > 0) await sleep(700);
      const json = await postChat(rt.baseUrl, rt.apiKey, reqBody, STATEMENT_TIMEOUT_MS);
      const c = (json?.choices as Choice[] | undefined)?.[0]?.message?.content;
      if (typeof c === "string") content = c;
    }
  } else {
    return null; // outros tipos (Word, Excel, txt) não vão pra visão
  }

  if (!content) return null;
  const items = parseStatementItems(content, categories);
  // opening_balance (SALDO ANTERIOR) — número no topo do JSON, pra reconciliação.
  const om = content.match(/"opening_balance"\s*:\s*(-?\d+(?:\.\d+)?)/);
  const openingBalance = om ? Math.round(Number(om[1]) * 100) / 100 : null;
  // Diagnóstico: veio resposta mas 0 itens (JSON truncado, formato inesperado ou
  // realmente sem lançamentos). Antes isso falhava em silêncio — só arquivava.
  if (items.length === 0) {
    logger.warn({ mime: cleanMime, textLen: content.length }, "IA(extrato): resposta sem lançamentos extraíveis");
  }
  return { items, openingBalance };
}

// Deriva a URL do endpoint NATIVO do Gemini a partir do baseUrl chat/completions
// (o caminho de compatibilidade → ".../v1beta"). Só faz sentido para o gateway Google.
function geminiNativeBase(): string | null {
  const base = config.ai.geminiBaseUrl.replace(/\/$/, "");
  if (!/generativelanguage\.googleapis\.com/.test(base)) return null;
  return base.replace(/\/openai$/, "");
}

// STT: transcreve áudio via Gemini nativo (generateContent + inline_data).
// SEMPRE Gemini, independentemente do provedor de chat — o provedor de chat pode não fazer STT e
// o formato chat/completions recusa OGG/Opus ("Valid formats are: [wav, mp3]"). Sem chave
// Gemini → null (áudio indisponível).
export async function transcribeAudio(audioBase64: string, mime: string): Promise<{ text: string; ms: number } | null> {
  const rt = await getAiRuntime();
  if (!rt.enabled) return null;
  const key = await resolveGeminiKey();
  if (!key) return null;

  const b64 = audioBase64.replace(/^data:[^;]+;base64,/, "");
  if (b64.length > 8_000_000) { logger.warn({ chars: b64.length }, "IA(STT): áudio grande demais, ignorado"); return null; }
  const start = Date.now();

  const nativeBase = geminiNativeBase();
  if (!nativeBase) return null; // gateway não-Google não faz STT de OGG/Opus

  const cleanMime = mime.split(";")[0].trim() || "audio/ogg";
  const url = `${nativeBase}/models/${config.ai.sttModel}:generateContent`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), STT_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: "Transcreva este áudio em português do Brasil. Responda APENAS com a transcrição exata, sem traduzir, resumir ou comentar." },
              { inline_data: { mime_type: cleanMime, data: b64 } },
            ],
          },
        ],
        // thinkingBudget:0 desliga o "pensamento" dos modelos Gemini 2.5+/3.x na
        // transcrição: mais rápido, mais barato e evita o modelo gastar todo o
        // orçamento de tokens pensando e devolver texto vazio (→ STT "falhava").
        generationConfig: { temperature: 0, maxOutputTokens: 400, thinkingConfig: { thinkingBudget: 0 } },
      }),
    });
    if (!res.ok) {
      logger.warn({ status: res.status }, "IA(STT): resposta não-ok do Gemini nativo");
      return null;
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    // Junta o texto de TODAS as partes (modelos podem quebrar a transcrição em várias).
    const parts = json.candidates?.[0]?.content?.parts ?? [];
    const text = parts.map((p) => p.text).filter(Boolean).join(" ").trim();
    // Teto alto: voice notes longos geram transcrições grandes (1000 chars ≈ 1 min de fala).
    if (!text || text.length > 20_000) { logger.warn({ len: text.length }, "IA(STT): resposta vazia/longa demais"); return null; }
    return { text, ms: Date.now() - start };
  } catch (err) {
    const aborted = (err as { name?: string }).name === "AbortError";
    logger.warn({ aborted, ms: Date.now() - start }, aborted ? "IA(STT): timeout na transcrição" : "IA(STT): erro na transcrição");
    return null;
  } finally {
    clearTimeout(timer);
  }
}
