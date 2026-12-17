// IA da Helena (30/11/2026): conector "plug & play" escolhido no painel do Executivo.
//   redacao  IA de redação (API de Mensagens nativa); a chave e o modelo são colados no painel
//   gemini / alternativa  os conectores que já existiam no servidor (formato chat/completions)
// Configuração em app_settings["executivo_ia"]; a chave da IA de redação fica em app_settings["executivo_ia_chaves"].
// Regra: a IA só escreve texto e sugere abrir a mesa. Falhou (sem crédito, fora do ar, demorou)? A Helena usa o texto pronto.

import { getSetting, setSetting } from "../lib/settings";
import { getAiRuntime, resolveKey } from "../ai/runtime";
import { config } from "../config";
import { logSystem } from "../lib/syslog";

export type Provedor = "redacao" | "gemini" | "alternativa";
interface Ajuste { provedor?: Provedor; modelo_redacao?: string }
interface Chaves { redacao?: string }

const API_REDACAO = "https://api.anthropic.com/v1";
const VERSAO = "2023-06-01";

export async function ajuste(): Promise<Required<Ajuste>> {
  const a = (await getSetting<Ajuste>("executivo_ia").catch(() => null)) ?? {};
  return { provedor: a.provedor ?? "gemini", modelo_redacao: a.modelo_redacao ?? "" };
}
export async function salvarAjuste(p: Ajuste): Promise<void> {
  await setSetting("executivo_ia", { ...(await ajuste()), ...p });
}
async function chaveRedacao(): Promise<string> {
  return ((await getSetting<Chaves>("executivo_ia_chaves").catch(() => null)) ?? {}).redacao?.trim() || process.env.AI_REDACAO_KEY || "";
}
export async function salvarChaveRedacao(chave: string | null): Promise<void> {
  const atual = (await getSetting<Chaves>("executivo_ia_chaves").catch(() => null)) ?? {};
  await setSetting("executivo_ia_chaves", { ...atual, redacao: chave ?? undefined });
}
export async function finalChaveRedacao(): Promise<string | null> {
  const c = await chaveRedacao();
  return c ? c.slice(-4) : null;
}

/** Testa a chave da IA de redação e lista os modelos da conta. */
export async function modelosRedacao(chave?: string): Promise<{ ok: true; modelos: { id: string; nome: string }[] } | { ok: false; erro: string }> {
  const k = chave ?? (await chaveRedacao());
  if (!k) return { ok: false, erro: "Sem chave." };
  try {
    const r = await fetch(`${API_REDACAO}/models?limit=100`, { headers: { "x-api-key": k, "anthropic-version": VERSAO } });
    const j = (await r.json().catch(() => null)) as { data?: { id: string; display_name?: string }[]; error?: { message?: string } } | null;
    if (!r.ok) return { ok: false, erro: j?.error?.message || `HTTP ${r.status}` };
    return { ok: true, modelos: (j?.data ?? []).map((m) => ({ id: m.id, nome: m.display_name || m.id })) };
  } catch (e) {
    return { ok: false, erro: (e as Error).message };
  }
}

/** Modelo padrão: o Haiku mais novo (rápido e barato para mensagens curtas); senão o primeiro da lista. */
export function modeloPadrao(modelos: { id: string }[]): string {
  return modelos.find((m) => /haiku/i.test(m.id))?.id || modelos.find((m) => /sonnet/i.test(m.id))?.id || modelos[0]?.id || "";
}

export interface Saida { texto: string; abrir_mesa: boolean; foco: number | null; dados?: Record<string, unknown> }
/** Ferramenta própria (ex.: extrair a requisição): a resposta vem crua em Saida.dados. */
export interface Ferramenta { nome: string; descricao: string; schema: Record<string, unknown> }
const FERRAMENTA = {
  name: "responder",
  description: "Resposta do CSA-Infra+",
  schema: {
    type: "object",
    properties: {
      texto: { type: "string", description: "A mensagem, curta e humana" },
      abrir_mesa: { type: "boolean", description: "true para convidar a despachar os pedidos agora" },
      foco: { type: "integer", description: "id do pedido para mostrar com os botões de decisão, se for um específico" },
    },
    required: ["texto"],
  },
};

function limpa(o: { texto?: unknown; abrir_mesa?: unknown; foco?: unknown }): Saida | null {
  const texto = typeof o.texto === "string" ? o.texto.trim() : "";
  if (!texto) return null;
  const foco = Number(o.foco);
  return { texto: texto.slice(0, 1500), abrir_mesa: o.abrir_mesa === true, foco: Number.isInteger(foco) && foco > 0 ? foco : null };
}

async function comPrazo<T>(ms: number, f: (s: AbortSignal) => Promise<T>): Promise<T | null> {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try { return await f(c.signal); } catch { return null; } finally { clearTimeout(t); }
}

let ultimoErro: { provedor: string; erro: string; quando: string } | null = null;
export const erroRecente = () => ultimoErro;
async function falhou(provedor: string, erro: string): Promise<null> {
  ultimoErro = { provedor, erro: erro.slice(0, 300), quando: new Date().toISOString() };
  await logSystem("executivo", "warn", `IA (${provedor}) falhou`, { erro: erro.slice(0, 300) });
  return null;
}

/** Foto mandada para a IA ler (plaqueta, horímetro, etiqueta da peça). */
export interface Imagem { bytes: Buffer; mime: string }
const IMG_OK = /^image\/(jpeg|png|webp|gif)$/;

async function viaRedacao(sistema: string, pergunta: string, comFerramenta: boolean, modelo: string, chave: string, propria?: Ferramenta, imagens: Imagem[] = []): Promise<Saida | null> {
  const fotos = imagens.filter((i) => IMG_OK.test(i.mime)).slice(0, 4).map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.bytes.toString("base64") } }));
  // 17/12/2026: com ferramenta a resposta pode ser longa (lista de 16+ itens de requisição); com 700 tokens ela vinha cortada e sem itens
  const limite = comFerramenta ? 12000 : 4000;
  const conteudo = fotos.length ? [...fotos, { type: "text", text: pergunta.slice(0, limite) }] : pergunta.slice(0, limite);
  const corpo: Record<string, unknown> = { model: modelo, max_tokens: comFerramenta ? 4096 : 700, system: sistema, messages: [{ role: "user", content: conteudo }] };
  if (comFerramenta) {
    const f = propria ? { name: propria.nome, description: propria.descricao, input_schema: propria.schema } : { name: FERRAMENTA.name, description: FERRAMENTA.description, input_schema: FERRAMENTA.schema };
    corpo.tools = [f];
    corpo.tool_choice = { type: "tool", name: f.name };
  }
  const r = await comPrazo(comFerramenta ? 60000 : 25000, async (signal) => {
    const res = await fetch(`${API_REDACAO}/messages`, {
      method: "POST", signal,
      headers: { "x-api-key": chave, "anthropic-version": VERSAO, "content-type": "application/json" },
      body: JSON.stringify(corpo),
    });
    return { status: res.status, j: (await res.json().catch(() => null)) as { content?: { type: string; text?: string; input?: Record<string, unknown> }[]; stop_reason?: string; error?: { message?: string } } | null };
  });
  if (!r) return falhou("redacao", "sem resposta (tempo esgotado)");
  if (r.status !== 200) return falhou("redacao", r.j?.error?.message || `HTTP ${r.status}`);
  const blocos = r.j?.content ?? [];
  // resposta cortada no limite: os dados vêm incompletos (ex.: intenção sem a lista de itens); melhor falhar e cair no plano B
  if (r.j?.stop_reason === "max_tokens" && comFerramenta) return falhou("redacao", "resposta cortada no limite de tamanho");
  const uso = blocos.find((b) => b.type === "tool_use");
  if (uso?.input && propria) return { texto: "", abrir_mesa: false, foco: null, dados: uso.input };
  if (uso?.input) return limpa(uso.input);
  const txt = blocos.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  return txt ? limpa({ texto: txt }) : falhou("redacao", "resposta vazia");
}

async function viaChat(sistema: string, pergunta: string, comFerramenta: boolean, provedor: "gemini" | "alternativa", propria?: Ferramenta, imagens: Imagem[] = []): Promise<Saida | null> {
  const rt = await getAiRuntime();
  const chave = await resolveKey(provedor);
  if (!chave) return null;
  const base = provedor === "alternativa" ? config.ai.altBaseUrl : config.ai.geminiBaseUrl;
  const modelo = rt.provider === provedor ? rt.model : provedor === "alternativa" ? config.ai.altModel : config.ai.geminiModel;
  const fotos = imagens.filter((i) => IMG_OK.test(i.mime)).slice(0, 4).map((i) => ({ type: "image_url", image_url: { url: `data:${i.mime};base64,${i.bytes.toString("base64")}` } }));
  const conteudo = fotos.length ? [{ type: "text", text: pergunta.slice(0, 4000) }, ...fotos] : pergunta.slice(0, 4000);
  const corpo: Record<string, unknown> = { model: modelo, temperature: fotos.length ? 0 : 0.6, messages: [{ role: "system", content: sistema }, { role: "user", content: conteudo }] };
  if (comFerramenta) {
    const f = propria ? { name: propria.nome, description: propria.descricao, parameters: propria.schema } : { name: FERRAMENTA.name, description: FERRAMENTA.description, parameters: FERRAMENTA.schema };
    corpo.tools = [{ type: "function", function: f }];
    corpo.tool_choice = { type: "function", function: { name: f.name } };
  }
  const r = await comPrazo(20000, async (signal) => {
    const res = await fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
      method: "POST", signal, headers: { Authorization: `Bearer ${chave}`, "Content-Type": "application/json" }, body: JSON.stringify(corpo),
    });
    return { status: res.status, j: (await res.json().catch(() => null)) as Record<string, unknown> | null };
  });
  if (!r) return falhou(provedor, "sem resposta (tempo esgotado)");
  if (r.status !== 200) {
    const e = (Array.isArray(r.j) ? r.j[0] : r.j) as { error?: { message?: string } } | null;
    return falhou(provedor, e?.error?.message || `HTTP ${r.status}`);
  }
  const m = (r.j?.choices as { message?: { tool_calls?: { function?: { arguments?: string } }[]; content?: string } }[] | undefined)?.[0]?.message;
  const args = m?.tool_calls?.[0]?.function?.arguments;
  if (args) {
    try { const o = JSON.parse(args); return propria ? { texto: "", abrir_mesa: false, foco: null, dados: o } : limpa(o); } catch { return falhou(provedor, "resposta inválida"); }
  }
  return typeof m?.content === "string" && m.content.trim() ? limpa({ texto: m.content }) : falhou(provedor, "resposta vazia");
}

/**
 * Pesquisa na internet (04/12/2026): a IA de redação usa a busca na web e devolve o texto final. Só com ela escolhida no
 * painel; nos outros provedores volta null (a peça segue para a fiscal como antes).
 */
/**
 * Pesquisa na internet (09/12/2026, pedido do Caio: irrestrita): busca e abre as páginas quantas vezes precisar (web_search + web_fetch,
 * sem domínio fixo), continuando a rodada quando a API pausa (pause_turn). O único limite é o prazo total, para a requisição nunca ficar
 * parada: passou do prazo, volta null e o item segue para a fila da fiscal.
 */
export async function pesquisarNaWeb(sistema: string, pergunta: string, prazoMs = 240000): Promise<string | null> {
  const a = await ajuste();
  if (a.provedor !== "redacao" || !a.modelo_redacao) return null;
  const k = await chaveRedacao();
  if (!k) return null;
  const fim = Date.now() + prazoMs;
  const mensagens: { role: string; content: unknown }[] = [{ role: "user", content: pergunta.slice(0, 20000) }];
  for (let volta = 0; volta < 8; volta++) {
    const resta = fim - Date.now();
    if (resta < 5000) return (await falhou("redacao-web", "prazo da pesquisa esgotado"), null);
    const corpo = { model: a.modelo_redacao, max_tokens: 8000, system: sistema, messages: mensagens,
      tools: [{ type: "web_search_20250305", name: "web_search" }, { type: "web_fetch_20250910", name: "web_fetch", max_content_tokens: 30000 }] };
    const r = await comPrazo(resta, async (signal) => {
      const res = await fetch(`${API_REDACAO}/messages`, { method: "POST", signal,
        headers: { "x-api-key": k, "anthropic-version": VERSAO, "content-type": "application/json" }, body: JSON.stringify(corpo) });
      return { status: res.status, j: (await res.json().catch(() => null)) as { content?: { type: string; text?: string }[]; stop_reason?: string; error?: { message?: string } } | null };
    });
    if (!r) return (await falhou("redacao-web", "sem resposta (prazo da pesquisa esgotado)"), null);
    if (r.status !== 200) return (await falhou("redacao-web", r.j?.error?.message || `HTTP ${r.status}`), null);
    if (r.j?.stop_reason === "pause_turn") { mensagens.push({ role: "assistant", content: r.j.content ?? [] }); continue; }
    const txt = (r.j?.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("").trim();
    return txt || null;
  }
  return (await falhou("redacao-web", "pesquisa não terminou"), null);
}

/** Chama a IA escolhida no painel. null = não deu (a Helena usa o texto pronto). */
export async function perguntar(sistema: string, pergunta: string, comFerramenta: boolean, propria?: Ferramenta): Promise<Saida | null> {
  const a = await ajuste();
  if (a.provedor === "redacao") {
    const k = await chaveRedacao();
    if (!k || !a.modelo_redacao) return falhou("redacao", "conector não configurado");
    // uma segunda tentativa: resposta vazia ou instabilidade passageira acontecem
    return (await viaRedacao(sistema, pergunta, comFerramenta, a.modelo_redacao, k, propria))
      ?? viaRedacao(sistema, pergunta, comFerramenta, a.modelo_redacao, k, propria);
  }
  const rt = await getAiRuntime();
  if (!rt.enabled) return null;
  return viaChat(sistema, pergunta, comFerramenta, a.provedor, propria);
}

/** A IA olha fotos e responde pela ferramenta (ler número de série, horímetro, código da etiqueta). null = não deu. */
export async function verFotos(sistema: string, pergunta: string, imagens: Imagem[], propria: Ferramenta): Promise<Record<string, unknown> | null> {
  if (!imagens.some((i) => IMG_OK.test(i.mime))) return null;
  const a = await ajuste();
  let r: Saida | null = null;
  if (a.provedor === "redacao") {
    const k = await chaveRedacao();
    if (!k || !a.modelo_redacao) return falhou("redacao", "conector não configurado");
    r = await viaRedacao(sistema, pergunta, true, a.modelo_redacao, k, propria, imagens);
  } else {
    const rt = await getAiRuntime();
    if (!rt.enabled) return null;
    r = await viaChat(sistema, pergunta, true, a.provedor, propria, imagens);
  }
  return r?.dados ?? null;
}

/** Situação de cada conector, para o painel (faz uma chamada mínima em cada um). */
export async function situacaoConectores(): Promise<Record<Provedor, { configurado: boolean; ok: boolean | null; erro?: string; detalhe?: string }>> {
  const k = await chaveRedacao();
  const ant = k ? await modelosRedacao(k) : null;
  const testa = async (p: "gemini" | "alternativa") => {
    const chave = await resolveKey(p);
    if (!chave) return { configurado: false, ok: null };
    const r = await viaChat("Responda só: ok", "ok?", false, p);
    return r ? { configurado: true, ok: true } : { configurado: true, ok: false, erro: ultimoErro?.provedor === p ? ultimoErro.erro : "falhou" };
  };
  const [gemini, alternativa] = await Promise.all([testa("gemini"), testa("alternativa")]);
  return {
    redacao: { configurado: !!k, ok: ant ? ant.ok : null, erro: ant && !ant.ok ? ant.erro : undefined, detalhe: k ? `…${k.slice(-4)}` : undefined },
    gemini, alternativa,
  };
}
