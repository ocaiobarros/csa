// Correções pelo WhatsApp: apagar / corrigir valor / trocar categoria do ÚLTIMO
// lançamento. Fecha o maior buraco de UX do bot — antes, um gasto digitado errado
// só dava pra arrumar no site.
//
// "Último" = o item pendente na fila (ainda não virou transação) OU, se não houver,
// a transação mais recente das últimas 24h. Prefere o pendente porque é a ação
// mais recente do usuário (ex.: mandou "gastei 50" e logo "apaga").

import { query, one } from "../db";
import { logSystem } from "../lib/syslog";
import { normalize, parseAmount } from "./normalize";
import { matchCategory } from "./parser";

export type CorrectionIntent = "delete_last" | "edit_amount" | "edit_category";

const DELETE_RE = /^\s*(apaga|apague|apagar|cancela|cancele|cancelar|exclui|exclua|excluir|remove|remover|desconsidera|desconsiderar|ignora|ignorar|esquece|esquecer|errei)\b/;
const CHANGE_RE = /^\s*(corrige|corrigir|corrija|muda|mudar|troca|trocar|ajusta|ajustar|altera|alterar|era|nao era|na verdade)\b/;

export function classifyCorrectionIntent(raw: string): CorrectionIntent | null {
  const t = normalize(raw);
  if (!t) return null;
  // "apaga a tarefa X" / "cancela a reunião" são de tarefa/compromisso — não são
  // correção de transação. Deixa passar pro roteamento certo.
  if (/\btarefa\b|\breuniao\b|\bcompromisso\b|\bconsulta\b|\bagenda\b|\bevento\b|\bencontro\b/.test(t)) return null;
  if (DELETE_RE.test(t)) return "delete_last";
  const isChange = CHANGE_RE.test(t) || /^\s*categoria\b/.test(t);
  if (!isChange) return null;
  if (/categoria/.test(t)) return "edit_category";
  if (/\d/.test(t)) return "edit_amount";
  // "muda pra transporte" (categoria por nome, sem número)
  if (matchCategory(t)) return "edit_category";
  return null;
}

const fmtBRL = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const tipoLabel = (t: string) => (t === "income" ? "receita" : "gasto");

// Extrai um valor em reais do texto ("corrige pra 1.500,90" → 1500.9).
// parseAmount agora vem de ./normalize (fonte única — corrige o mesmo bug de
// milhar com ponto que afetava correções de valor. TM-002).

interface Target { kind: "queue" | "tx"; id: string; amount: number; category: string; type: string }

async function lastTarget(userId: string): Promise<Target | null> {
  const q = await one<{ id: string; payload: Record<string, unknown> }>(
    `SELECT id, payload FROM public.transaction_queue
     WHERE payload->>'user_id' = $1 AND status = 'pending'
     ORDER BY created_at DESC LIMIT 1`, [userId]);
  if (q) {
    return { kind: "queue", id: q.id, amount: Number(q.payload.amount), category: String(q.payload.category ?? "Outros"), type: String(q.payload.type ?? "expense") };
  }
  const t = await one<{ id: string; amount: string; category: string; type: string }>(
    `SELECT id, amount, category, type FROM public.transactions
     WHERE user_id = $1 AND created_at > now() - interval '24 hours'
     ORDER BY created_at DESC LIMIT 1`, [userId]);
  if (t) return { kind: "tx", id: t.id, amount: Number(t.amount), category: t.category, type: t.type };
  return null;
}

const NADA = "Não achei um lançamento recente pra mexer. As correções valem para o último registro (do dia). 🧉";

export async function handleCorrection(source: string, userId: string, raw: string, intent: CorrectionIntent): Promise<{ reply: string; ok: boolean }> {
  const target = await lastTarget(userId);
  if (!target) return { reply: NADA, ok: false };

  if (intent === "delete_last") {
    if (target.kind === "queue") {
      await query("UPDATE public.transaction_queue SET status = 'cancelled', updated_at = now() WHERE id = $1", [target.id]);
    } else {
      await query("UPDATE public.transaction_queue SET transaction_id = NULL WHERE transaction_id = $1", [target.id]).catch(() => {});
      await query("DELETE FROM public.transactions WHERE id = $1 AND user_id = $2", [target.id, userId]);
    }
    await logSystem(source, "info", "Lançamento apagado pelo usuário", { kind: target.kind }, userId);
    return { reply: `Apaguei o último ${tipoLabel(target.type)}: ${fmtBRL(target.amount)} em ${target.category}. ✅`, ok: true };
  }

  if (intent === "edit_amount") {
    const novo = parseAmount(raw);
    if (novo == null) return { reply: 'Não entendi o novo valor. Tenta assim: "corrige pra 50". 🧉', ok: false };
    if (target.kind === "queue") {
      await query("UPDATE public.transaction_queue SET payload = jsonb_set(payload, '{amount}', to_jsonb($2::numeric)), updated_at = now() WHERE id = $1", [target.id, novo]);
    } else {
      await query("UPDATE public.transactions SET amount = $2 WHERE id = $1 AND user_id = $3", [target.id, novo, userId]);
    }
    await logSystem(source, "info", "Valor corrigido pelo usuário", { kind: target.kind }, userId);
    return { reply: `Corrigido: o último ${tipoLabel(target.type)} agora é ${fmtBRL(novo)} em ${target.category}. ✅`, ok: true };
  }

  // edit_category
  const cat = matchCategory(raw);
  if (!cat) return { reply: "Não reconheci essa categoria. Ex.: Alimentação, Transporte, Moradia, Saúde, Lazer… 🧉", ok: false };
  if (target.kind === "queue") {
    await query("UPDATE public.transaction_queue SET payload = jsonb_set(payload, '{category}', to_jsonb($2::text)), updated_at = now() WHERE id = $1", [target.id, cat]);
  } else {
    await query("UPDATE public.transactions SET category = $2 WHERE id = $1 AND user_id = $3", [target.id, cat, userId]);
  }
  await logSystem(source, "info", "Categoria corrigida pelo usuário", { kind: target.kind, cat }, userId);
  return { reply: `Categoria atualizada: o último ${tipoLabel(target.type)} (${fmtBRL(target.amount)}) agora está em ${cat}. ✅`, ok: true };
}
