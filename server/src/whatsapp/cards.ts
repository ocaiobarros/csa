// Intents de cartão de crédito no WhatsApp: cadastrar e listar (fase 2); pagar
// fatura e prévia entram na fase 4. Regex primeiro, como o resto do bot.
//
// Também exporta a resolução de cartão usada pelo handler de transação: dada uma
// mensagem de compra, descobre a qual cartão (se algum) ela pertence.

import { query, one } from "../db";
import { logSystem } from "../lib/syslog";
import { settleInvoice, seedCardOpeningBalance } from "../lib/invoices";
import { normalize, parseAmount } from "./normalize";

export type CardIntent = "card_register" | "card_list" | "invoice_pay" | "invoice_preview" | "card_reconcile";

const fmtBRL = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
function fmtDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}`;
}

export function classifyCardIntent(raw: string): CardIntent | null {
  const t = normalize(raw);
  if (!t) return null;
  // Cadastro PRIMEIRO: exige cartão + fechamento (ou "melhor dia") + vencimento.
  // Vem antes de pay/preview porque o cadastro pode conter "fatura atual".
  if (/cart[ãa]o/.test(t) && /(fecha|fechamento|melhor dia)/.test(t) && /(vence|vencimento)/.test(t)) {
    return "card_register";
  }
  // Conciliar com o banco ("conciliar o cartão X, utilizado 3700").
  if (/\bconciliar?\b/.test(t) || /limite utilizado/.test(t)) return "card_reconcile";
  // Pagar/prever fatura — "paguei a fatura" começa com verbo de gasto, mas o âncora
  // \bfatura\b distingue da quitação de cobrança e da compra.
  if (/\bfatura\b/.test(t) && /^(paguei|quitei|pagar|paguei a)\b/.test(t)) return "invoice_pay";
  if (/\bfatura\b/.test(t) && !/^(gastei|comprei|torrei|perdi)\b/.test(t)) return "invoice_preview";
  // Não confundir com uma COMPRA no cartão ("gastei 50 no cartão nubank").
  if (/^(gastei|paguei|comprei|torrei|perdi|recebi|ganhei)\b/.test(t)) return null;
  if (/^(meus cart[õo]es|quais (s[ãa]o os )?meus cart[õo]es|listar cart[õo]es|cart[õo]es)\b/.test(t)) {
    return "card_list";
  }
  return null;
}

export function parseCardRegister(raw: string): {
  name: string;
  closing_day: number;
  due_day: number;
  credit_limit: number | null;
  current_invoice: number | null;
  installment_amount: number | null;
  installment_count: number | null;
} | null {
  const t = normalize(raw);
  // Fechamento direto ("fecha dia 10") ou derivado do melhor dia de compra
  // ("melhor dia de compra 1" → fechamento 31 = melhor dia − 1).
  const closeM = t.match(/(?:fechamento|fecha\w*)\D*?(\d{1,2})/);
  let closing_day = closeM ? Number(closeM[1]) : null;
  if (closing_day == null) {
    const bestM = t.match(/melhor dia (?:de |pra |para )?compra\D*?(\d{1,2})/);
    if (bestM) { const b = Number(bestM[1]); closing_day = b <= 1 ? 31 : b - 1; }
  }
  const dueM = t.match(/(?:vencimento|vence\w*)\D*?(\d{1,2})/);
  if (closing_day == null || !dueM) return null;
  const due_day = Number(dueM[1]);
  if (closing_day < 1 || closing_day > 31 || due_day < 1 || due_day > 31) return null;

  // Limite opcional ("limite 5000" / "limite de 5.000").
  const limM = t.match(/limite\s*(?:de\s*)?(?:r\$\s*)?(\d[\d.,]*)/);
  const credit_limit = limM ? parseAmount(limM[1]) || null : null;

  // Fatura atual em aberto ("fatura atual 800" / "utilizado 800" / "em aberto 800").
  const curM = t.match(/(?:fatura atual|utilizad\w+|ja usei|usado|em aberto)\s*(?:de\s*)?(?:r\$\s*)?(\d[\d.,]*)/);
  const current_invoice = curM ? parseAmount(curM[1]) || null : null;

  // Parcelas a vencer ("faltam 5 parcelas de 100" / "5 parcelas de 100").
  const parcM = t.match(/(?:faltam?\s*)?(\d{1,2})\s*parcelas?\s*(?:de\s*)?(?:r\$\s*)?(\d[\d.,]*)/);
  const installment_count = parcM ? Number(parcM[1]) : null;
  const installment_amount = parcM ? parseAmount(parcM[2]) || null : null;

  // Nome = o que está entre "cartão" e a primeira palavra-chave.
  let name = raw.replace(/^.*?cart[ãa]o(?:\s+de\s+cr[ée]dito)?\s+/i, "");
  name = name.replace(/\s*(que\s+)?(fecha|fechamento|vence|vencimento|melhor dia|limite|utilizad|ja usei|usado|fatura atual|em aberto|faltam|parcela).*$/i, "").trim();
  name = name.replace(/[.,;:]+$/, "").trim();
  if (!name) return null;
  return { name: name.slice(0, 60), closing_day, due_day, credit_limit, current_invoice, installment_amount, installment_count };
}

export async function handleCardMessage(
  source: string,
  userId: string,
  raw: string,
  intent: CardIntent,
): Promise<{ reply: string; ok: boolean }> {
  if (intent === "card_list") return listCards(userId);
  if (intent === "invoice_pay") return payInvoice(source, userId, raw);
  if (intent === "invoice_preview") return previewInvoice(userId, raw);
  if (intent === "card_reconcile") return reconcileCard(source, userId, raw);
  return registerCard(source, userId, raw);
}

async function reconcileCard(source: string, userId: string, raw: string) {
  const card = await findCardByName(userId, raw);
  if (!card) {
    return { reply: 'Qual cartão? Ex.: "conciliar o cartão Nubank, utilizado 3700". Manda "meus cartões" pra ver os nomes.', ok: false };
  }
  const t = normalize(raw);
  const m = t.match(/utilizad\w*\s*(?:de\s*)?(?:r\$\s*)?(\d[\d.,]*)/) ?? t.match(/(\d[\d.,]*)/);
  const used = m ? parseAmount(m[1]) : null;
  if (used == null) {
    return { reply: `Quanto o app do banco mostra de *limite utilizado* do ${card.name}? Ex.: "conciliar ${card.name} utilizado 3700".`, ok: false };
  }
  await query(
    "UPDATE public.credit_cards SET bank_used_limit=$1, bank_used_at=now(), updated_at=now() WHERE id=$2 AND user_id=$3",
    [used, card.id, userId],
  );
  const info = await one<{ committed: string; credit_limit: string | null }>(
    `SELECT c.credit_limit,
            COALESCE((SELECT SUM(CASE WHEN t.type='expense' THEN t.amount ELSE -t.amount END)
                      FROM public.card_invoices ci JOIN public.transactions t ON t.invoice_id=ci.id
                      WHERE ci.card_id=c.id AND ci.status<>'paid'), 0) AS committed
     FROM public.credit_cards c WHERE c.id=$1`,
    [card.id],
  );
  const committed = Number(info?.committed ?? 0);
  const pendentes = Math.max(0, used - committed);
  await logSystem(source, "info", "Cartão conciliado", { used, committed }, userId);
  const linhas = [
    `Cartão *${card.name}* conciliado com o banco ✅`,
    `• Comprometido cadastrado: ${fmtBRL(committed)}`,
    `• Utilizado no banco: ${fmtBRL(used)}`,
    `• Compras recentes/pendentes: ${fmtBRL(pendentes)}`,
  ];
  if (info?.credit_limit != null) linhas.push(`• Disponível: ${fmtBRL(Number(info.credit_limit) - used)}`);
  return { reply: linhas.join("\n"), ok: true };
}

// Acha o cartão pelo nome na mensagem ("fatura do caixa" → Caixa Visa Gold):
// nome completo, primeira palavra/marca, ou — sem nome e com 1 cartão só — esse.
async function findCardByName(userId: string, raw: string): Promise<{ id: string; name: string } | null> {
  const t = normalize(raw);
  const { rows: cards } = await query<{ id: string; name: string }>(
    "SELECT id, name FROM public.credit_cards WHERE user_id = $1 AND archived = false",
    [userId],
  );
  if (cards.length === 0) return null;
  const full = cards
    .filter((c) => normalize(c.name).length >= 3 && t.includes(normalize(c.name)))
    .sort((a, b) => normalize(b.name).length - normalize(a.name).length);
  if (full.length === 1 || (full.length > 1 && normalize(full[0].name).length > normalize(full[1].name).length)) {
    return full[0];
  }
  const byFirst = cards.filter((c) => {
    const first = normalize(c.name).split(/\s+/)[0];
    return first.length >= 3 && new RegExp(`\\b${escapeRe(first)}\\b`).test(t);
  });
  if (byFirst.length === 1) return byFirst[0];
  if (byFirst.length === 0 && cards.length === 1) return cards[0]; // "paguei a fatura" sem nome
  return null; // ambíguo ou nenhum
}

async function payInvoice(source: string, userId: string, raw: string) {
  const card = await findCardByName(userId, raw);
  if (!card) {
    return { reply: 'Qual cartão? Ex.: "paguei a fatura do Nubank". Manda "meus cartões" pra ver os nomes.', ok: false };
  }
  // A fatura a pagar = a mais antiga ainda não paga do cartão.
  const inv = await one<{ id: string; due_date: string }>(
    `SELECT id, to_char(due_date,'YYYY-MM-DD') AS due_date FROM public.card_invoices
     WHERE card_id = $1 AND user_id = $2 AND status <> 'paid'
     ORDER BY closing_date ASC LIMIT 1`,
    [card.id, userId],
  );
  if (!inv) {
    return { reply: `A fatura do *${card.name}* já está zerada/paga. Nada a pagar. 🧉`, ok: true };
  }
  // Valor pago informado? ("paguei a fatura do nubank, veio 820")
  const paid = parseAmount(normalize(raw)) || undefined;
  const res = await settleInvoice(userId, inv.id, paid);
  if (!res.ok) {
    return { reply: "Não achei uma fatura em aberto pra pagar. Manda \"meus cartões\".", ok: false };
  }
  await logSystem(source, "info", "Fatura paga (whatsapp)", { card: card.name, paid: res.paid }, userId);
  const ajuste =
    Math.abs(res.delta) >= 0.01
      ? `\n(ajustei ${res.delta > 0 ? "+" : "−"}${fmtBRL(Math.abs(res.delta))} porque o valor pago diferiu do previsto)`
      : "";
  return {
    reply: `Fatura do *${card.name}* paga: ${fmtBRL(res.paid)} ✅${ajuste}\nJá desconta do seu saldo em conta. 🧉`,
    ok: true,
  };
}

async function previewInvoice(userId: string, raw: string) {
  const card = await findCardByName(userId, raw);
  if (!card) {
    return { reply: 'De qual cartão? Ex.: "fatura do Nubank". Manda "meus cartões" pra ver os nomes.', ok: false };
  }
  const { rows } = await query<{ id: string; closing_date: string; due_date: string; total: string }>(
    `SELECT ci.id, to_char(ci.closing_date,'YYYY-MM-DD') AS closing_date,
            to_char(ci.due_date,'YYYY-MM-DD') AS due_date,
            COALESCE((SELECT SUM(CASE WHEN t.type='expense' THEN t.amount ELSE -t.amount END)
                      FROM public.transactions t WHERE t.invoice_id = ci.id), 0) AS total
     FROM public.card_invoices ci
     WHERE ci.card_id = $1 AND ci.user_id = $2 AND ci.status <> 'paid'
     ORDER BY ci.closing_date ASC`,
    [card.id, userId],
  );
  if (rows.length === 0) {
    return { reply: `A fatura do *${card.name}* está zerada. Nada em aberto por enquanto. 🧉`, ok: true };
  }
  const atual = rows[0];
  const futuras = rows.slice(1).reduce((s, r) => s + Number(r.total), 0);
  const linhas = [
    `Cartão *${card.name}*:`,
    `• Próxima fatura: ${fmtBRL(Number(atual.total))} (fecha ${fmtDate(atual.closing_date)}, vence ${fmtDate(atual.due_date)})`,
  ];
  if (futuras > 0.005) {
    linhas.push(`• Parcelas futuras: ${fmtBRL(futuras)}`);
    linhas.push(`• Total comprometido: ${fmtBRL(Number(atual.total) + futuras)}`);
  }
  return { reply: linhas.join("\n"), ok: true };
}

async function registerCard(source: string, userId: string, raw: string) {
  const p = parseCardRegister(raw);
  if (!p) {
    return {
      reply: 'Não entendi o cartão. Tenta assim:\n• "cartão Nubank fecha dia 10 vence dia 17"',
      ok: false,
    };
  }
  const row = await one<{ id: string }>(
    `INSERT INTO public.credit_cards (user_id, name, closing_day, due_day, credit_limit)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [userId, p.name, p.closing_day, p.due_day, p.credit_limit],
  );
  const temParc = !!(p.installment_amount && p.installment_count);
  const usadoTotal = (p.current_invoice ?? 0) + (temParc ? p.installment_amount! * p.installment_count! : 0);
  if (row && (p.current_invoice || temParc)) {
    await seedCardOpeningBalance(userId, row.id, {
      currentInvoice: p.current_invoice,
      installments: temParc ? [{ amount: p.installment_amount!, count: p.installment_count! }] : [],
    });
  }
  await logSystem(source, "info", "Cartão cadastrado",
    { closing_day: p.closing_day, due_day: p.due_day, has_limit: !!p.credit_limit, usado: usadoTotal }, userId);
  const limiteMsg = p.credit_limit ? `\nLimite: ${fmtBRL(p.credit_limit)}.` : "";
  const curMsg = p.current_invoice ? `\nFatura atual em aberto: ${fmtBRL(p.current_invoice)}.` : "";
  const parcMsg =
    p.installment_amount && p.installment_count
      ? `\nParcelas a vencer: ${p.installment_count}x de ${fmtBRL(p.installment_amount)}.`
      : "";
  const dispMsg = p.credit_limit && usadoTotal > 0 ? `\nDisponível: ${fmtBRL(p.credit_limit - usadoTotal)}.` : "";
  return {
    reply:
      `Cartão *${p.name}* cadastrado! ✅\nFecha dia ${p.closing_day} e vence dia ${p.due_day}.${limiteMsg}${curMsg}${parcMsg}${dispMsg}\n` +
      `Agora, nas compras, é só dizer "no cartão ${p.name}" que eu jogo na fatura. 🧉`,
    ok: !!row,
  };
}

async function listCards(userId: string) {
  const { rows } = await query<{ name: string; closing_day: number; due_day: number; credit_limit: string | null; bank_used_limit: string | null; open_total: string; next_invoice: string }>(
    `SELECT c.name, c.closing_day, c.due_day, c.credit_limit, c.bank_used_limit,
            COALESCE((
              SELECT SUM(CASE WHEN t.type='expense' THEN t.amount ELSE -t.amount END)
              FROM public.card_invoices ci JOIN public.transactions t ON t.invoice_id = ci.id
              WHERE ci.card_id = c.id AND ci.status <> 'paid'
            ), 0) AS open_total,
            COALESCE((
              SELECT SUM(CASE WHEN t.type='expense' THEN t.amount ELSE -t.amount END)
              FROM public.card_invoices ci JOIN public.transactions t ON t.invoice_id = ci.id
              WHERE ci.card_id = c.id AND ci.status <> 'paid'
                AND ci.closing_date = (SELECT MIN(closing_date) FROM public.card_invoices WHERE card_id = c.id AND status <> 'paid')
            ), 0) AS next_invoice
     FROM public.credit_cards c
     WHERE c.user_id = $1 AND c.archived = false
     ORDER BY c.name`,
    [userId],
  );
  if (rows.length === 0) {
    return {
      reply: 'Você ainda não tem cartões cadastrados.\nCadastre com: "cartão <nome> fecha dia 10 vence dia 17" 🧉',
      ok: true,
    };
  }
  const linhas = rows.map((r) => {
    const committed = Number(r.open_total);
    const next = Number(r.next_invoice);
    const futuras = Math.max(0, committed - next);
    const bankUsed = r.bank_used_limit != null ? Number(r.bank_used_limit) : null;
    const pendentes = bankUsed != null ? Math.max(0, bankUsed - committed) : 0;
    const totalUsed = bankUsed != null ? Math.max(bankUsed, committed) : committed;
    let linha = `• *${r.name}* (fecha dia ${r.closing_day}, vence dia ${r.due_day})\n   próxima fatura ${fmtBRL(next)}`;
    if (futuras > 0.005) linha += ` · parcelas futuras ${fmtBRL(futuras)}`;
    if (bankUsed != null && pendentes > 0.005) linha += `\n   compras recentes/pendentes ${fmtBRL(pendentes)}`;
    if (r.credit_limit != null) {
      linha += `\n   limite ${fmtBRL(Number(r.credit_limit))} · disponível ${fmtBRL(Number(r.credit_limit) - totalUsed)}`;
    }
    return linha;
  });
  return { reply: [`Seus cartões (${rows.length}):`, ...linhas].join("\n"), ok: true };
}

// Alerta de estouro de limite: chamado após uma compra no cartão. Avisa SÓ quando
// a compra CRUZA 80% ou 100% do limite (não repete a cada compra). Considera o
// comprometido (faturas em aberto) + fila pendente + o "utilizado no banco" da
// conciliação. Null = sem limite cadastrado ou sem cruzar limiar.
export async function cardLimitAlert(userId: string, cardId: string, addedAmount: number): Promise<string | null> {
  const card = await one<{ name: string; credit_limit: string | null; bank_used_limit: string | null }>(
    "SELECT name, credit_limit, bank_used_limit FROM public.credit_cards WHERE id=$1 AND user_id=$2",
    [cardId, userId],
  );
  if (!card || card.credit_limit == null) return null;
  const limit = Number(card.credit_limit);
  if (!(limit > 0)) return null;
  const bankUsed = card.bank_used_limit != null ? Number(card.bank_used_limit) : 0;

  const rec = await one<{ t: string }>(
    `SELECT COALESCE(SUM(CASE WHEN t.type='expense' THEN t.amount ELSE -t.amount END),0) AS t
     FROM public.card_invoices ci JOIN public.transactions t ON t.invoice_id=ci.id
     WHERE ci.card_id=$1 AND ci.status<>'paid'`,
    [cardId],
  );
  const pend = await one<{ t: string }>(
    `SELECT COALESCE(SUM((payload->>'amount')::numeric),0) AS t FROM public.transaction_queue
     WHERE payload->>'user_id'=$1 AND payload->>'card_id'=$2 AND payload->>'type'='expense' AND status='pending'`,
    [userId, cardId],
  );
  const committedAfter = Number(rec?.t ?? 0) + Number(pend?.t ?? 0);
  const usedAfter = Math.max(bankUsed, committedAfter);
  const usedBefore = Math.max(bankUsed, committedAfter - addedAmount);
  const cross = (thr: number) => usedBefore < thr && usedAfter >= thr;
  const dispAfter = limit - usedAfter;

  if (cross(limit)) {
    return `🚨 Opa! Essa compra passa do limite do *${card.name}*: comprometido ${fmtBRL(usedAfter)} de ${fmtBRL(limit)} (disponível ${fmtBRL(dispAfter)}).`;
  }
  if (cross(limit * 0.8)) {
    return `🟡 Atenção: você já usou ${Math.round((usedAfter / limit) * 100)}% do limite do *${card.name}* (disponível ${fmtBRL(dispAfter)}).`;
  }
  return null;
}

// ---------- Resolução de cartão para o handler de transação (fase 3) ----------

export type CardResolution = { id: string; name: string } | { ambiguous: true } | null;

// Regex de menção explícita a crédito/cartão (sem depender do nome cadastrado).
const CARD_MENTION_RE = /\bno\s+cr[ée]dito\b|\bno\s+cart[ãa]o\b|cart[ãa]o\s+de\s+cr[ée]dito/i;

export function mentionsCard(raw: string): boolean {
  return CARD_MENTION_RE.test(normalize(raw));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Descobre a qual cartão a compra pertence:
// 1) o NOME COMPLETO do cartão aparece na mensagem — sinal forte, vale mesmo sem
//    dizer "cartão" (ex.: "gastei 50 nubank");
// 2) se a mensagem menciona "cartão"/"crédito", casa pela PRIMEIRA palavra/marca
//    ("no cartão caixa" → "Caixa Visa Gold"); vários batendo → pergunta qual;
// 3) menção genérica ("no cartão"/"no crédito") + 1 cartão → usa ele;
// 4) nada → null (segue como débito/caixa, o default).
export async function resolveCardId(userId: string, raw: string): Promise<CardResolution> {
  const t = normalize(raw);
  const { rows: cards } = await query<{ id: string; name: string }>(
    "SELECT id, name FROM public.credit_cards WHERE user_id = $1 AND archived = false",
    [userId],
  );
  if (cards.length === 0) return null;

  // 1) nome completo contido na mensagem. Vários batendo (ex.: "Caixa" e "Caixa
  // Gold") → escolhe o MAIS LONGO (mais específico); empate real → pergunta.
  const full = cards
    .filter((c) => normalize(c.name).length >= 3 && t.includes(normalize(c.name)))
    .sort((a, b) => normalize(b.name).length - normalize(a.name).length);
  if (full.length === 1 || (full.length > 1 && normalize(full[0].name).length > normalize(full[1].name).length)) {
    return { id: full[0].id, name: full[0].name };
  }
  if (full.length > 1) return { ambiguous: true };

  // 2/3) só quando o usuário menciona cartão/crédito (evita casar "no mercado"
  // com um cartão chamado "Mercado").
  if (mentionsCard(raw)) {
    const byFirstWord = cards.filter((c) => {
      const first = normalize(c.name).split(/\s+/)[0];
      return first.length >= 3 && new RegExp(`\\b${escapeRe(first)}\\b`).test(t);
    });
    if (byFirstWord.length === 1) return { id: byFirstWord[0].id, name: byFirstWord[0].name };
    if (byFirstWord.length > 1) return { ambiguous: true };
    if (cards.length === 1) return { id: cards[0].id, name: cards[0].name };
    return { ambiguous: true };
  }
  return null;
}
