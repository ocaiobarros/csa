// Domínio de CATEGORIAS do usuário. As categorias personalizadas e suas PALAVRAS-CHAVE
// alimentam a classificação automática: cada keyword vira uma UserRule (keyword→categoria),
// consumida pelo classify no write-path — assim a UI de categorias tem efeito REAL.
import { query, one } from "../db";
import { CATEGORY_KEYWORDS } from "../ai/categoryRules";
import type { UserRule } from "../ai/categorize";
import { normalize } from "../whatsapp/normalize";

const DEFAULT_NAMES = CATEGORY_KEYWORDS.filter((c) => c.name !== "PIX").map((c) => c.name);

/** Marca as categorias padrão do sistema (criadas pelo trigger no signup) como
 *  is_default=true — para não serem removíveis — e cria as que porventura faltarem.
 *  Idempotente. Chamado na 1ª vez que o usuário abre a gestão de categorias. */
export async function ensureDefaultCategories(userId: string): Promise<void> {
  // 1) marca as existentes (do trigger) que correspondem aos nomes padrão.
  await query(
    `UPDATE public.categories SET is_default=true
      WHERE user_id=$1 AND is_default=false AND name = ANY($2::text[])`, [userId, DEFAULT_NAMES]);
  // 2) insere as que faltarem (caso o trigger não tenha criado alguma).
  const have = new Set((await query<{ name: string }>("SELECT name FROM public.categories WHERE user_id=$1", [userId])).rows.map((r) => r.name));
  for (const c of CATEGORY_KEYWORDS) {
    if (c.name === "PIX" || have.has(c.name)) continue;
    const type = ["Salário", "Freelance", "Investimentos", "Vendas", "Reembolso"].includes(c.name) ? "income" : "expense";
    await query(
      `INSERT INTO public.categories (user_id, name, type, keywords, is_default)
       VALUES ($1,$2,$3,$4,true) ON CONFLICT (user_id, lower(name)) DO NOTHING`,
      [userId, c.name, type, c.keys]);
  }
}

/** Regras derivadas das categorias do usuário (keyword→categoria). Alimentam o classify.
 *  Exclui "PIX" (pattern genérico demais — capturaria todo PIX). */
export async function userCategoryRules(userId: string): Promise<UserRule[]> {
  const { rows } = await query<{ name: string; type: string; keywords: string[] | null }>(
    "SELECT name, type, keywords FROM public.categories WHERE user_id=$1 AND keywords IS NOT NULL AND name <> 'PIX'", [userId]);
  const rules: UserRule[] = [];
  for (const c of rows) {
    for (const kw of c.keywords ?? []) {
      const p = normalize(kw);
      if (p.length >= 2) rules.push({ pattern: p, category: c.name, movementClass: c.type === "income" ? "income" : "expense" });
    }
  }
  return rules;
}
