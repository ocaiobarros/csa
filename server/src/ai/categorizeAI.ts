// Categorização por IA — SUGESTÃO (não decide sozinha). Usada quando as regras
// determinísticas NÃO pegaram a categoria. A IA escolhe UMA categoria da lista do
// PRÓPRIO usuário por lançamento; o lançamento fica em revisão com a sugestão pronta
// (o usuário confirma com 1 toque). Batch em chunks para caber no contexto/tempo.
import { chatTool } from "./client";

export interface AISuggestion { id: string; category: string }
export interface AIItem { id: string; description: string; type: "income" | "expense" }

const CHUNK = 40;

export async function aiSuggestCategories(items: AIItem[], categoryNames: string[]): Promise<AISuggestion[]> {
  const valid = categoryNames.filter((n) => n && n !== "PIX");
  if (!items.length || valid.length === 0) return [];

  const tool = {
    type: "function",
    function: {
      name: "categorize",
      description: "Atribui UMA categoria da lista a cada lançamento pelo índice.",
      parameters: {
        type: "object",
        properties: {
          results: {
            type: "array",
            items: {
              type: "object",
              properties: {
                i: { type: "integer", description: "índice do lançamento na lista" },
                category: { type: "string", enum: valid, description: "categoria escolhida" },
              },
              required: ["i", "category"],
            },
          },
        },
        required: ["results"],
      },
    },
  };
  const system =
    "Você categoriza lançamentos financeiros brasileiros pela DESCRIÇÃO/favorecido. " +
    "Para CADA item, escolha a categoria MAIS PROVÁVEL da lista (ex.: iFood/restaurante/padaria/mercado→Alimentação; " +
    "posto/uber/99→Transporte; farmácia/drogaria→Saúde; energia/água/aluguel→Moradia). Se for PIX/transferência a uma " +
    "PESSOA física sem contexto, NÃO invente — escolha a categoria mais genérica de gastos. Categorias válidas: " +
    valid.join(", ") + ". Responda SOMENTE pela ferramenta 'categorize'.";

  const out: AISuggestion[] = [];
  for (let start = 0; start < items.length; start += CHUNK) {
    const chunk = items.slice(start, start + CHUNK);
    const listText = chunk
      .map((it, i) => `${i}. [${it.type === "income" ? "entrada" : "saída"}] ${(it.description || "").slice(0, 90)}`)
      .join("\n");
    const res = await chatTool(system, listText, tool, "categorize").catch(() => null);
    const results = (res?.results as Array<{ i: number; category: string }> | undefined) ?? [];
    for (const r of results) {
      const it = chunk[r.i];
      if (it && valid.includes(r.category)) out.push({ id: it.id, category: r.category });
    }
  }
  return out;
}
