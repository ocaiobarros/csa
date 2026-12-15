// PERGUNTA INTERATIVA de categoria — só quando AMBÍGUO. Quando um lançamento do
// WhatsApp fica sem categoria clara ("Outros"), o bot pergunta a categoria; a resposta
// APRENDE (vira category_rule) e corrige os lançamentos iguais. Se a resposta não
// parecer uma categoria, devolve null → o roteamento normal segue (não engole a msg).
import { query } from "../db";
import { normalize } from "./normalize";
import { getPendingState, setPendingState, clearPendingState } from "./statementActions";

export const CATEGORIZE_STATE = "categorize_tx";
// Negativa ISOLADA (mensagem inteira) — não casa "não, gastei 20 no mercado".
const NEGATIVE = /^(nao|deixa|depois|pula|pular|nada|tanto faz|sei la|nenhuma|esquece)\.?$/;

/** Se o lançamento ficou "Outros", guarda o contexto e devolve a pergunta. Senão null. */
export async function maybeAskCategory(
  userId: string, phone: string,
  tx: { category: string; description: string; type: "income" | "expense" },
): Promise<string | null> {
  if (normalize(tx.category) !== "outros" || !tx.description) return null;
  await setPendingState(userId, phone, CATEGORIZE_STATE, { description: tx.description, type: tx.type });
  return "💬 Não achei a categoria certa desse. Se quiser, responde só com ela (ex.: Alimentação, Transporte, Saúde) que eu aprendo pros próximos iguais.";
}

/** Trata a resposta à pergunta. null = NÃO parece uma categoria (ex.: uma transação
 *  nova) → o roteamento normal segue, sem engolir a mensagem. */
export async function handleCategorizeReply(userId: string, message: string): Promise<string | null> {
  const norm = normalize(message);
  if (!norm) return null;
  // PRIMEIRO: mensagem com número/longa NÃO é resposta de categoria (transação traz
  // valor) — impede engolir "gastei 20 no mercado" ou "não, gastei 20 no mercado".
  if (/\d/.test(norm) || norm.length > 24) return null;
  if (NEGATIVE.test(norm)) { await clearPendingState(userId); return "Beleza, deixei sem categoria — dá pra ajustar na Revisão quando quiser. 🧉"; }
  const cleaned = norm.replace(/^(categoria|cat|e|eh|é)\s+/, "").trim();
  if (!cleaned) return null;

  const pending = await getPendingState(userId);
  const ctx = (pending?.context ?? {}) as { description?: string; type?: string };
  const cats = (await query<{ name: string; type: string }>("SELECT name, type FROM public.categories WHERE user_id=$1", [userId])).rows;
  // Só categorias do MESMO tipo da transação (uma despesa não vira "Salário").
  const candidates = ctx.type ? cats.filter((c) => c.type === ctx.type) : cats;
  // Match ESTRITO: a mensagem toda == nome da categoria (tolera plural). Nunca substring
  // da mensagem inteira (senão uma frase com o nome da categoria seria "resposta").
  const match = candidates.find((c) => {
    const n = normalize(c.name);
    return n === cleaned || n === cleaned.replace(/s$/, "") || n.replace(/s$/, "") === cleaned;
  });
  if (!match) return null;

  await clearPendingState(userId);
  // movement_class SEMPRE coerente com o tipo real da transação (não o da categoria).
  const mclass = ctx.type === "income" ? "income" : ctx.type === "expense" ? "expense" : (match.type === "income" ? "income" : "expense");

  if (ctx.description) {
    const pat = normalize(ctx.description).slice(0, 60);
    if (pat.length >= 2) {
      // APRENDE: regra do usuário (pega os próximos automaticamente).
      await query(
        `INSERT INTO public.category_rules (user_id, pattern, category, movement_class) VALUES ($1,$2,$3,$4)
         ON CONFLICT (user_id, pattern) DO UPDATE SET category=EXCLUDED.category, movement_class=EXCLUDED.movement_class`,
        [userId, pat, match.name, mclass]).catch(() => {});
    }
    // Corrige o lançamento IGUAL — já inserido (transactions) E/OU ainda na fila
    // (transaction_queue: o worker gravaria "Outros"; atualiza o payload). Filtra pelo
    // TIPO da transação: uma despesa "Pagamento João" não altera uma receita homônima.
    await query(
      `UPDATE public.transactions SET category=$2, movement_class=$4, category_status='confirmed', category_source='user_rule'
        WHERE user_id=$1 AND category='Outros' AND type=$4::public.transaction_type AND lower(coalesce(description,'')) = lower($3)`,
      [userId, match.name, ctx.description, mclass]).catch(() => {});
    await query(
      `UPDATE public.transaction_queue SET payload = jsonb_set(payload, '{category}', to_jsonb($2::text))
        WHERE status='pending' AND payload->>'user_id'=$1 AND payload->>'type'=$4 AND lower(payload->>'description') = lower($3)`,
      [userId, match.name, ctx.description, mclass]).catch(() => {});
    return `Aprendido! Categorizei como *${match.name}* e vou lembrar pros próximos iguais. ✅`;
  }
  return `Certo, *${match.name}* anotada. ✅`;
}
