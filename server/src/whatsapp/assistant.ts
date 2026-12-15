// Assistente de consultas: classifica intent (regex → IA) + executa via SQL.
// TODO valor vem do banco (nunca da IA). Suporta períodos além de hoje/mês:
// "semana passada", "em maio", "últimos 3 dias/meses", "mês passado", "este ano"
// e comparação "gastei mais que mês passado?".

import { query } from "../db";
import { bankBalance, openInvoicesTotal, periodTotals } from "../lib/financeSummary";
import { ANTI_INJECTION } from "../ai/guard";
import { chatTool } from "../ai/client";
import { normalize } from "./normalize";
import { localTodayISO, monthBoundsLocal, todayWindowUTC, tzOffsetHours } from "../lib/time";

export type Intent =
  | "gastos_hoje" | "gastos_mes" | "gastos_categoria" | "receitas_mes"
  | "saldo_mes" | "a_pagar" | "a_receber" | "compromissos_hoje"
  | "comparar_gastos" | "fallback";

export interface Period { firstISO: string; lastISO: string; label: string }

export interface ClassifyResult {
  intent: Intent;
  category?: string;
  range?: Period;
  method: "regex" | "ai" | "none";
}

const fmtBRL = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const TZ = tzOffsetHours();

function clip(text: string): string {
  return text.split("\n").slice(0, 8).join("\n").trim();
}

const CATEGORY_HINTS: Array<{ name: string; keys: string[] }> = [
  { name: "Alimentação", keys: ["alimentacao", "comida", "mercado", "ifood", "restaurante", "lanche", "padaria"] },
  { name: "Transporte", keys: ["transporte", "uber", "99", "gasolina", "combustivel", "onibus", "taxi", "metro"] },
  { name: "Moradia", keys: ["moradia", "aluguel", "condominio", "luz", "agua", "internet", "energia"] },
  { name: "Saúde", keys: ["saude", "farmacia", "remedio", "consulta", "plano", "academia", "medico", "dentista"] },
  { name: "Lazer", keys: ["lazer", "cinema", "show", "viagem", "bar", "balada", "festa"] },
  { name: "Educação", keys: ["educacao", "curso", "faculdade", "escola", "livro"] },
];
function detectCategoryHint(t: string): string | undefined {
  for (const c of CATEGORY_HINTS) if (c.keys.some((k) => t.includes(k))) return c.name;
  return undefined;
}

// ---------- Datas / períodos (em data-calendário local do produto) ----------
const MESES_NORM = ["janeiro", "fevereiro", "marco", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
function baseToday(): Date {
  const [y, m, d] = localTodayISO().split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

// Reconhece o período no texto normalizado. Null = sem período explícito.
export function parsePeriod(t: string): Period | null {
  const today = baseToday();
  const y = today.getUTCFullYear();
  const mo = today.getUTCMonth();

  if (/\bontem\b/.test(t)) {
    const d = new Date(today); d.setUTCDate(d.getUTCDate() - 1);
    return { firstISO: isoOf(d), lastISO: isoOf(d), label: "ontem" };
  }
  if (/semana passada|semana anterior/.test(t)) {
    const dow = (today.getUTCDay() + 6) % 7; // 0 = segunda
    const thisMon = new Date(today); thisMon.setUTCDate(today.getUTCDate() - dow);
    const lastMon = new Date(thisMon); lastMon.setUTCDate(thisMon.getUTCDate() - 7);
    const lastSun = new Date(lastMon); lastSun.setUTCDate(lastMon.getUTCDate() + 6);
    return { firstISO: isoOf(lastMon), lastISO: isoOf(lastSun), label: "na semana passada" };
  }
  if (/\b(essa|esta|nesta|desta)\s+semana\b|\bsemana\b/.test(t)) {
    const dow = (today.getUTCDay() + 6) % 7;
    const mon = new Date(today); mon.setUTCDate(today.getUTCDate() - dow);
    return { firstISO: isoOf(mon), lastISO: isoOf(today), label: "nesta semana" };
  }
  if (/mes passado|mes anterior/.test(t)) {
    const first = new Date(Date.UTC(y, mo - 1, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    return { firstISO: isoOf(first), lastISO: isoOf(last), label: `em ${MESES[first.getUTCMonth()]}` };
  }
  for (let i = 0; i < 12; i++) {
    if (new RegExp(`\\b${MESES_NORM[i]}\\b`).test(t)) {
      const yr = i > mo ? y - 1 : y; // mês "futuro" no ano → ano passado
      const first = new Date(Date.UTC(yr, i, 1));
      const last = new Date(Date.UTC(yr, i + 1, 0));
      return { firstISO: isoOf(first), lastISO: isoOf(last), label: `em ${MESES[i]}` };
    }
  }
  let m: RegExpMatchArray | null;
  if ((m = t.match(/ultimos?\s+(\d{1,3})\s+dias/))) {
    const n = Math.min(365, Math.max(1, Number(m[1])));
    const first = new Date(today); first.setUTCDate(today.getUTCDate() - (n - 1));
    return { firstISO: isoOf(first), lastISO: isoOf(today), label: `nos últimos ${n} dias` };
  }
  if ((m = t.match(/ultimos?\s+(\d{1,2})\s+(meses|mes)/))) {
    const n = Math.min(24, Math.max(1, Number(m[1])));
    const first = new Date(Date.UTC(y, mo - (n - 1), 1));
    return { firstISO: isoOf(first), lastISO: isoOf(today), label: `nos últimos ${n} meses` };
  }
  if (/ano passado/.test(t)) return { firstISO: `${y - 1}-01-01`, lastISO: `${y - 1}-12-31`, label: `em ${y - 1}` };
  if (/\b(esse|este|nesse|neste|desse|deste)\s+ano\b|\bno ano\b/.test(t)) return { firstISO: `${y}-01-01`, lastISO: isoOf(today), label: "este ano" };
  return null;
}

function monthDefault(): Period {
  const { firstISO, lastISO, monthName } = monthBoundsLocal();
  return { firstISO, lastISO, label: `em ${monthName}` };
}

export function classifyAssistantRegex(raw: string): ClassifyResult {
  const t = normalize(raw);
  if (!t) return { intent: "fallback", method: "regex" };

  if (
    /(compromisso|reuniao|lembrete|agenda|consulta).*(hoje)/.test(t) ||
    /(hoje).*(compromisso|reuniao|lembrete|agenda|consulta)/.test(t) ||
    /\b(meus|quais|tenho)\b.*(compromisso|reuniao|lembrete)/.test(t)
  ) return { intent: "compromissos_hoje", method: "regex" };

  if (/\b(a\s*pagar|tenho.*pagar|preciso.*pagar|contas.*pagar)\b/.test(t)) return { intent: "a_pagar", method: "regex" };
  if (/\b(a\s*receber|tenho.*receber|vou.*receber|contas.*receber)\b/.test(t)) return { intent: "a_receber", method: "regex" };

  // "gastei mais/menos que mês passado?"
  if (/(mais|menos).*(mes passado|mes anterior)/.test(t) && /(gast|despesa)/.test(t)) {
    return { intent: "comparar_gastos", method: "regex" };
  }

  const range = parsePeriod(t) ?? undefined;
  const category = detectCategoryHint(t);

  if (/\bsaldo\b/.test(t)) return { intent: "saldo_mes", range, method: "regex" };

  if (/(recebi|ganhei|entrou|receita)/.test(t)) return { intent: "receitas_mes", range, method: "regex" };

  if (/(gastei|gasto|gastos|despesa|sai)/.test(t) || /\bquanto\b/.test(t)) {
    if (category) return { intent: "gastos_categoria", category, range, method: "regex" };
    if (/\bhoje\b/.test(t) && !range) return { intent: "gastos_hoje", method: "regex" };
    return { intent: "gastos_mes", range, method: "regex" };
  }

  return { intent: "fallback", method: "regex" };
}

const CLASSIFY_SYSTEM = ANTI_INJECTION + `Você é um classificador de intenções para um assistente financeiro brasileiro via WhatsApp.
Sempre chame a ferramenta 'classify_intent' escolhendo UMA intent dentre as válidas.
Não gere texto livre. Não invente categorias além das listadas.
Categorias válidas: Alimentação, Transporte, Moradia, Saúde, Lazer, Educação, Salário, Freelance, Outros.`;

export async function classifyAssistantAI(raw: string): Promise<ClassifyResult> {
  const tool = {
    type: "function",
    function: {
      name: "classify_intent",
      description: "Classifica a pergunta do usuário em UMA intent válida.",
      parameters: {
        type: "object",
        properties: {
          intent: {
            type: "string",
            enum: ["gastos_hoje", "gastos_mes", "gastos_categoria", "receitas_mes", "saldo_mes", "a_pagar", "a_receber", "compromissos_hoje", "fallback"],
          },
          category: { type: "string" },
        },
        required: ["intent"],
        additionalProperties: false,
      },
    },
  };
  const out = await chatTool(CLASSIFY_SYSTEM, raw, tool, "classify_intent");
  if (!out) return { intent: "fallback", method: "none" };
  return { intent: (out.intent as Intent) ?? "fallback", category: out.category as string | undefined, method: "ai" };
}

// ---------- Handlers (SQL) ----------

// TM-010: todos os handlers de saldo/gastos/receitas usam a MESMA fonte canônica
// (lib/financeSummary) do /api/dashboard — reconciliam ao centavo com o painel.
async function handleGastosHoje(userId: string): Promise<string> {
  const today = localTodayISO();
  const t = await periodTotals(userId, today, today);
  if (t.consumo === 0) return "Hoje você ainda não registrou nenhum gasto. 🧉";
  const top = t.byCategoryExpense.slice(0, 5);
  return clip([`Hoje você gastou ${fmtBRL(t.consumo)}:`, ...top.map((c) => `• ${c.category}: ${fmtBRL(c.total)}`)].join("\n"));
}

async function handleGastos(userId: string, range?: Period): Promise<string> {
  const r = range ?? monthDefault();
  const t = await periodTotals(userId, r.firstISO, r.lastISO);
  if (t.consumo === 0) return `Você não tem gastos registrados ${r.label}. 🧉`;
  const top = t.byCategoryExpense.slice(0, 5);
  return clip([`Gastos ${r.label}: ${fmtBRL(t.consumo)}`, ...top.map((c) => `• ${c.category}: ${fmtBRL(c.total)}`)].join("\n"));
}

async function handleGastosCategoria(userId: string, category: string, range?: Period): Promise<string> {
  const r = range ?? monthDefault();
  const t = await periodTotals(userId, r.firstISO, r.lastISO);
  const found = t.byCategoryExpense.find((c) => c.category.toLowerCase() === category.toLowerCase());
  const total = found?.total ?? 0;
  if (total === 0) return `Você não tem gastos em ${category} ${r.label}.`;
  return clip(`Gastos em ${category} ${r.label}: ${fmtBRL(total)}.`);
}

async function handleReceitas(userId: string, range?: Period): Promise<string> {
  const r = range ?? monthDefault();
  const t = await periodTotals(userId, r.firstISO, r.lastISO);
  if (t.receita === 0) return `Você não registrou receitas ${r.label}.`;
  const top = t.byCategoryIncome.slice(0, 5);
  return clip([`Receitas ${r.label}: ${fmtBRL(t.receita)}`, ...top.map((c) => `• ${c.category}: ${fmtBRL(c.total)}`)].join("\n"));
}

async function handleSaldo(userId: string, range?: Period): Promise<string> {
  const r = range ?? monthDefault();
  // Saldo = saldo bancário REAL acumulado (mesmo do topo do painel), NÃO só o mês.
  // Fatura de cartão em aberto não entra no caixa (já excluída no bankBalance).
  const [saldo, aberto, t] = await Promise.all([
    bankBalance(userId), openInvoicesTotal(userId), periodTotals(userId, r.firstISO, r.lastISO),
  ]);
  const sinal = saldo >= 0 ? "positivo" : "negativo";
  const fatura = aberto > 0 ? ` Fatura de cartão em aberto: ${fmtBRL(aberto)}.` : "";
  const frase = `Seu saldo atual é ${fmtBRL(saldo)} (${sinal}).${fatura} No período ${r.label}: ${fmtBRL(t.receita)} de receitas e ${fmtBRL(t.consumo)} de despesas.`;
  const alerta = await nextDueAlert(userId);
  return clip(alerta ? `${frase}\n${alerta}` : frase);
}

// Alerta do próximo vencimento a pagar em aberto (conta cadastrada). Null se não houver.
async function nextDueAlert(userId: string): Promise<string | null> {
  const { rows } = await query<{ counterparty_name: string; amount: string; due_date: string }>(
    `SELECT counterparty_name, amount, due_date FROM public.charges
     WHERE user_id = $1 AND direction = 'payable' AND status <> 'paid'
       AND due_date IS NOT NULL AND due_date >= $2
     ORDER BY due_date ASC LIMIT 1`,
    [userId, localTodayISO()],
  );
  const r = rows[0];
  if (!r) return null;
  const d = new Date(r.due_date);
  const dm = `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return `⚠️ Próximo vencimento: ${r.counterparty_name} em ${dm} (${fmtBRL(Number(r.amount))}).`;
}

async function handleCompararGastos(userId: string): Promise<string> {
  const today = baseToday();
  const y = today.getUTCFullYear(), mo = today.getUTCMonth();
  const curFirst = `${y}-${pad(mo + 1)}-01`;
  const curLast = localTodayISO();
  const prevFirst = isoOf(new Date(Date.UTC(y, mo - 1, 1)));
  const prevLast = isoOf(new Date(Date.UTC(y, mo, 0)));
  const cur = (await periodTotals(userId, curFirst, curLast)).consumo;
  const prev = (await periodTotals(userId, prevFirst, prevLast)).consumo;
  if (cur === 0 && prev === 0) return "Ainda não há gastos nos dois meses pra comparar. 🧉";
  const diff = cur - prev;
  const pct = prev > 0 ? Math.round(Math.abs(diff) / prev * 100) : null;
  const rel = diff > 0 ? `${fmtBRL(diff)} a mais` : diff < 0 ? `${fmtBRL(-diff)} a menos` : "o mesmo valor";
  const pctTxt = pct != null && diff !== 0 ? ` (${diff > 0 ? "+" : "-"}${pct}%)` : "";
  return clip([
    `Até agora em ${MESES[mo]}: ${fmtBRL(cur)}`,
    `Mês passado inteiro (${MESES[(mo + 11) % 12]}): ${fmtBRL(prev)}`,
    diff === 0 ? "Empatado por enquanto." : `Você gastou ${rel}${pctTxt}.`,
  ].join("\n"));
}

async function handlePlanned(userId: string, type: "income" | "expense"): Promise<string> {
  const { firstISO, lastISO, monthName } = monthBoundsLocal();
  const { rows } = await query<{ amount: string; category: string; due_date: string | null; description: string | null }>(
    `SELECT amount, category, due_date, description FROM public.transactions
     WHERE user_id = $1 AND type = $2 AND status = 'planned'
       AND due_date >= $3 AND due_date <= $4
     ORDER BY due_date ASC LIMIT 20`,
    [userId, type, firstISO, lastISO],
  );
  const verbo = type === "expense" ? "pagar" : "receber";
  if (rows.length === 0) {
    return type === "expense"
      ? `Você não tem contas a pagar previstas para ${monthName}. 👏`
      : `Você não tem valores a receber previstos para ${monthName}.`;
  }
  const total = rows.reduce((s, r) => s + Number(r.amount), 0);
  const lines = [`A ${verbo} em ${monthName} — total ${fmtBRL(total)}:`];
  for (const r of rows.slice(0, 5)) {
    const dia = r.due_date ? new Date(r.due_date).getUTCDate().toString().padStart(2, "0") : "?";
    const label = r.description?.trim() || r.category;
    lines.push(`• Dia ${dia} — ${label}: ${fmtBRL(Number(r.amount))}`);
  }
  if (rows.length > 5) lines.push(`…e mais ${rows.length - 5}`);
  return clip(lines.join("\n"));
}

async function handleCompromissosHoje(userId: string): Promise<string> {
  const { startISO, endISO } = todayWindowUTC();
  const { rows } = await query<{ title: string; due_at: string }>(
    `SELECT title, due_at FROM public.commitments
     WHERE user_id = $1 AND status <> 'done' AND due_at >= $2 AND due_at < $3
     ORDER BY due_at ASC LIMIT 20`,
    [userId, startISO, endISO],
  );
  if (rows.length === 0) return "Você não tem compromissos para hoje. Aproveita pra um terê! 🧉";
  const lines = [`Seus compromissos de hoje (${rows.length}):`];
  for (const r of rows.slice(0, 6)) {
    const due = new Date(r.due_at);
    const localH = (due.getUTCHours() + TZ + 24) % 24;
    lines.push(`• ${String(localH).padStart(2, "0")}:${String(due.getUTCMinutes()).padStart(2, "0")} — ${r.title}`);
  }
  if (rows.length > 6) lines.push(`…e mais ${rows.length - 6}`);
  return clip(lines.join("\n"));
}

export function assistantFallbackReply(): string {
  return clip([
    "Não entendi sua pergunta. Você pode tentar:",
    "• Quanto gastei hoje?",
    "• Gastos da semana passada",
    "• Quanto gastei em maio?",
    "• Gastei mais que mês passado?",
    "• Saldo do mês",
  ].join("\n"));
}

export async function runAssistant(
  userId: string,
  message: string,
  precomputed?: ClassifyResult,
): Promise<{ reply: string; intent: Intent; method: "regex" | "ai" | "none" }> {
  let cls = precomputed ?? classifyAssistantRegex(message);
  if (cls.intent === "fallback" && !precomputed) cls = await classifyAssistantAI(message);

  let reply = "";
  switch (cls.intent) {
    case "gastos_hoje": reply = await handleGastosHoje(userId); break;
    case "gastos_mes": reply = await handleGastos(userId, cls.range); break;
    case "gastos_categoria":
      reply = cls.category
        ? await handleGastosCategoria(userId, cls.category, cls.range)
        : clip("Qual categoria você quer consultar? Ex.: alimentação, transporte, lazer.");
      break;
    case "receitas_mes": reply = await handleReceitas(userId, cls.range); break;
    case "saldo_mes": reply = await handleSaldo(userId, cls.range); break;
    case "comparar_gastos": reply = await handleCompararGastos(userId); break;
    case "a_pagar": reply = await handlePlanned(userId, "expense"); break;
    case "a_receber": reply = await handlePlanned(userId, "income"); break;
    case "compromissos_hoje": reply = await handleCompromissosHoje(userId); break;
    default: reply = assistantFallbackReply();
  }
  return { reply, intent: cls.intent, method: cls.method };
}
