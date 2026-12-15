// Parser híbrido: regex primeiro (rápido/barato), IA como fallback.
// Portado 1:1 do comportamento original (Deno → Node).

import { normalize, parseAmount, TIME_WORDS } from "./normalize";
import { chatTool } from "../ai/client";
import { CATEGORY_KEYWORDS } from "../ai/categoryRules";
export { CATEGORY_KEYWORDS };

export type ParsedTransaction = {
  kind: "transaction";
  type: "income" | "expense";
  amount: number;
  category: string;
  description: string;
  recurrence?: { day_of_month: number };
};

export type ParsedCommitment = {
  kind: "commitment";
  title: string;
  due_at: string;
  commitment_type: "appointment" | "task" | "bill";
  description?: string;
};

export type ParseResult<T> =
  | { ok: true; data: T; method: "regex" | "ai" }
  | { ok: false; reason: string; method: "regex" | "ai" | "none" };

const EXPENSE_VERBS = ["gastei", "paguei", "comprei", "saiu", "torrei", "perdi"];
const INCOME_VERBS = ["recebi", "ganhei", "entrou", "caiu"];

// Categorias e palavras-chave — fonte única do lado do bot. Os NOMES precisam
// bater com o seed do banco (migration) e com o mapa de ícones do frontend
// (src/lib/categories.ts). Ordem importa: a primeira que casar vence, então as
// mais específicas (Pet, Beleza) vêm antes das genéricas (Compras).
// Nomes canônicos das categorias (para validar o que a IA de visão devolve).
export const CATEGORY_NAMES: string[] = [];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Match por PALAVRA, não por substring: senão o verbo "gastei" casaria a
// keyword "gas" (de Moradia) e quase todo gasto viraria Moradia. A fronteira é
// não-alfanumérico dos dois lados; o texto já vem normalizado (sem acento).
CATEGORY_NAMES.push(...CATEGORY_KEYWORDS.map((c) => c.name));

const CATEGORY_MATCHERS = CATEGORY_KEYWORDS.map((c) => ({
  name: c.name,
  re: new RegExp(`(?:^|[^a-z0-9])(?:${c.keys.map(escapeRegExp).join("|")})(?![a-z0-9])`, "i"),
}));

function detectCategory(text: string): string {
  for (const m of CATEGORY_MATCHERS) {
    if (m.re.test(text)) return m.name;
  }
  return "Outros";
}

// Como detectCategory, mas devolve null quando nada casou — usado nas correções
// ("muda categoria pra X" só vale se X for uma categoria conhecida).
export function matchCategory(text: string): string | null {
  const t = normalize(text);
  // 1) nome da categoria dito diretamente ("categoria transporte" → Transporte).
  for (const c of CATEGORY_MATCHERS) if (t.includes(normalize(c.name))) return c.name;
  // 2) por palavra-chave ("uber" → Transporte).
  for (const m of CATEGORY_MATCHERS) if (m.re.test(t)) return m.name;
  return null;
}

function detectRecurrence(text: string): { day_of_month: number } | undefined {
  const m = text.match(/todo(?:\s+mes)?\s+dia\s+(\d{1,2})/);
  if (!m) return undefined;
  const d = parseInt(m[1], 10);
  if (d >= 1 && d <= 31) return { day_of_month: d };
  return undefined;
}

export function regexParseTransaction(raw: string): ParseResult<ParsedTransaction> {
  const text = normalize(raw);
  if (!text) return { ok: false, reason: "empty", method: "regex" };

  let type: "income" | "expense" | null = null;
  if (EXPENSE_VERBS.some((v) => text.startsWith(v) || text.includes(" " + v + " ") || text.includes(v + " "))) {
    type = "expense";
  } else if (INCOME_VERBS.some((v) => text.startsWith(v) || text.includes(" " + v + " ") || text.includes(v + " "))) {
    type = "income";
  }
  if (!type) return { ok: false, reason: "no_verb", method: "regex" };

  const amount = parseAmount(text);
  if (!amount) return { ok: false, reason: "no_amount", method: "regex" };

  return {
    ok: true,
    method: "regex",
    data: {
      kind: "transaction",
      type,
      amount,
      category: detectCategory(text),
      description: raw.trim().slice(0, 200),
      recurrence: detectRecurrence(text),
    },
  };
}

function nextWeekday(target: number, base = new Date()): Date {
  const d = new Date(base);
  const diff = (target - d.getDay() + 7) % 7 || 7;
  d.setDate(d.getDate() + diff);
  return d;
}

export function parseTime(text: string): { h: number; m: number } | null {
  let m = text.match(/(\d{1,2})\s*[:h]\s*(\d{2})/);
  if (m) return { h: Math.min(23, parseInt(m[1], 10)), m: Math.min(59, parseInt(m[2], 10)) };
  m = text.match(/(\d{1,2})\s*h\b/);
  if (m) return { h: Math.min(23, parseInt(m[1], 10)), m: 0 };
  m = text.match(/\b(?:as|às)\s+(\d{1,2})\b/);
  if (m) {
    let h = parseInt(m[1], 10);
    if (/(\bnoite\b|\btarde\b)/.test(text) && h < 12) h += 12;
    return { h: Math.min(23, h), m: 0 };
  }
  return null;
}

export function parseDate(text: string): Date | null {
  const now = new Date();
  if (/\bhoje\b/.test(text)) return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (/\bamanha\b/.test(text)) {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  if (/\bdepois de amanha\b/.test(text)) {
    const d = new Date(now);
    d.setDate(d.getDate() + 2);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  const wd: Record<string, number> = {
    domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6,
  };
  for (const [name, idx] of Object.entries(wd)) {
    if (new RegExp(`\\b${name}\\b`).test(text)) return nextWeekday(idx, now);
  }
  const dm = text.match(/\bdia\s+(\d{1,2})(?:\/(\d{1,2}))?/);
  if (dm) {
    const day = parseInt(dm[1], 10);
    const month = dm[2] ? parseInt(dm[2], 10) - 1 : now.getMonth();
    const year = now.getFullYear();
    let candidate = new Date(year, month, day);
    if (candidate.getTime() < now.getTime() - 24 * 3600 * 1000) {
      if (!dm[2]) candidate = new Date(year, month + 1, day);
      else candidate = new Date(year + 1, month, day);
    }
    if (!isNaN(candidate.getTime())) return candidate;
  }
  return null;
}

function detectCommitmentType(text: string): "appointment" | "task" | "bill" {
  if (/\b(boleto|conta|fatura|pagar|cartao)\b/.test(text)) return "bill";
  if (/\b(reuniao|consulta|medico|dentista|encontro|compromisso|aniversario)\b/.test(text)) return "appointment";
  return "task";
}

export function regexParseCommitment(raw: string): ParseResult<ParsedCommitment> {
  const text = normalize(raw);
  if (!text) return { ok: false, reason: "empty", method: "regex" };

  const date = parseDate(text);
  if (!date) return { ok: false, reason: "no_date", method: "regex" };

  const time = parseTime(text);
  const due = new Date(date);
  if (time) due.setHours(time.h, time.m, 0, 0);
  else due.setHours(9, 0, 0, 0);

  // TIME_WORDS corrige o \b que não casava com acento: o regex antigo deixava
  // "Reunião amanhã às 14h" virar o título "Reunião amanhã às".
  let title = raw.trim().replace(TIME_WORDS, " ").replace(/\s+/g, " ").trim();
  if (!title) title = "Compromisso";

  return {
    ok: true,
    method: "regex",
    data: {
      kind: "commitment",
      title: title.slice(0, 120),
      due_at: due.toISOString(),
      commitment_type: detectCommitmentType(text),
    },
  };
}

// ---------- IA fallback ----------

const TX_SYSTEM = `Você converte mensagens de WhatsApp em transações financeiras estruturadas.
Responda SEMPRE chamando a tool 'extract_transaction'. Se a mensagem não for uma transação financeira clara, NÃO chame a tool.`;

const COMMIT_SYSTEM = `Você converte mensagens de WhatsApp em compromissos estruturados.
Considere a data/hora atual: {NOW_ISO} (timezone America/Campo_Grande, UTC-4).
Responda SEMPRE chamando a tool 'extract_commitment'. Se não for um compromisso claro, NÃO chame a tool.`;

export async function aiParseTransaction(raw: string): Promise<ParseResult<ParsedTransaction>> {
  const tool = {
    type: "function",
    function: {
      name: "extract_transaction",
      description: "Extract a financial transaction from a WhatsApp message in Brazilian Portuguese.",
      parameters: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["income", "expense"] },
          amount: { type: "number", description: "Valor positivo em reais." },
          category: { type: "string" },
          description: { type: "string" },
          day_of_month: { type: "integer", minimum: 1, maximum: 31 },
        },
        required: ["type", "amount", "category"],
        additionalProperties: false,
      },
    },
  };
  const out = await chatTool(TX_SYSTEM, raw, tool, "extract_transaction");
  if (!out) return { ok: false, reason: "ai_no_tool_call", method: "ai" };
  const type = out.type;
  const amount = Number(out.amount);
  const category = String(out.category ?? "Outros");
  const description = String(out.description ?? raw).slice(0, 200);
  if (type !== "income" && type !== "expense") return { ok: false, reason: "ai_invalid_type", method: "ai" };
  if (!isFinite(amount) || amount <= 0) return { ok: false, reason: "ai_invalid_amount", method: "ai" };
  const recurrence =
    typeof out.day_of_month === "number" && out.day_of_month >= 1 && out.day_of_month <= 31
      ? { day_of_month: out.day_of_month }
      : undefined;
  return { ok: true, method: "ai", data: { kind: "transaction", type, amount, category, description, recurrence } };
}

export async function aiParseCommitment(raw: string): Promise<ParseResult<ParsedCommitment>> {
  const tool = {
    type: "function",
    function: {
      name: "extract_commitment",
      description: "Extract an appointment/task/bill from a WhatsApp message in Brazilian Portuguese.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          due_at: { type: "string", description: "ISO 8601 with timezone offset." },
          commitment_type: { type: "string", enum: ["appointment", "task", "bill"] },
          description: { type: "string" },
        },
        required: ["title", "due_at", "commitment_type"],
        additionalProperties: false,
      },
    },
  };
  const system = COMMIT_SYSTEM.replace("{NOW_ISO}", new Date().toISOString());
  const out = await chatTool(system, raw, tool, "extract_commitment");
  if (!out) return { ok: false, reason: "ai_no_tool_call", method: "ai" };
  const title = String(out.title ?? "").trim().slice(0, 120);
  const due_at = String(out.due_at ?? "");
  const ct = out.commitment_type;
  if (!title) return { ok: false, reason: "ai_no_title", method: "ai" };
  const dt = new Date(due_at);
  if (isNaN(dt.getTime())) return { ok: false, reason: "ai_invalid_due_at", method: "ai" };
  if (ct !== "appointment" && ct !== "task" && ct !== "bill") return { ok: false, reason: "ai_invalid_type", method: "ai" };
  return {
    ok: true,
    method: "ai",
    data: {
      kind: "commitment",
      title,
      due_at: dt.toISOString(),
      commitment_type: ct,
      description: out.description ? String(out.description).slice(0, 500) : undefined,
    },
  };
}

export async function parseTransaction(raw: string): Promise<ParseResult<ParsedTransaction>> {
  const r = regexParseTransaction(raw);
  if (r.ok) return r;
  return aiParseTransaction(raw);
}

export async function parseCommitment(raw: string): Promise<ParseResult<ParsedCommitment>> {
  const r = regexParseCommitment(raw);
  if (r.ok) return r;
  return aiParseCommitment(raw);
}
