// Cliente da API do Inframais Executivo na CSA (plugins/inframaiscsa/front/executivo.php).
// Servidor a servidor: chave (CSA_CHAVE) + o telefone de quem escreveu. Quem decide se o número pode é a CSA.

import { logger } from "../logger";

const TIMEOUT_MS = 20000;

function base(): { url: string; chave: string } {
  return {
    url: (process.env.CSA_URL || "").replace(/\/$/, "") + "/plugins/inframaiscsa/front/executivo.php",
    chave: process.env.CSA_CHAVE || "",
  };
}

export function csaConfigurada(): boolean {
  const b = base();
  return b.url.startsWith("https://") && b.chave.length >= 32;
}

export interface Contato { id: number; nome: string; primeiro_nome: string; habilitado: boolean; ensaio?: boolean; como?: number; como_nome?: string | null }

export interface Obra { codigo: number; nome: string; uso: number }
export interface Aprovacao { id: number; quem: string; situacao: "aguardando" | "aprovada" | "recusada" | "outra"; quando: string | null; comentario: string }
export interface Situacao {
  cod: number;
  numero?: string; // número que aparece no Omie (cNumero)
  empresa: string;
  etapa: "requisicao" | "pedido" | "aprovacao" | "financeiro" | "pago" | "solucionado" | "removida" | "desconhecida";
  pedido?: { numero: string; fornecedor: string | null; valor: number | null; etapa: string; previsao: string | null };
  chamado?: { id: number; status: number; aprovacoes: Aprovacao[]; aguardando: string | null; pendente: boolean; solucionado: boolean; comprovantes: { id: number; nome: string; mime: string }[] };
  // 09/12/2026: itens novos que foram para a fiscal (cadastro no Omie)
  cadastro?: { item: string; situacao: string; codigo: string; descricao: string; pedido: string; motivo: string }[];
}

export interface FichaFiscal { id: number; criado_em: string; descricao: string; pedido_como: string; solicitante: string; equipamento: string; empresa: string; erro: boolean; conferir?: boolean; codigo?: string }
export interface FilaFiscal { itens: FichaFiscal[]; url: string; agora: string }

export interface Pedido {
  id: number;
  titulo: string;
  empresa: string | null;
  obra: string | null;
  cc: string | null;
  fornecedor: string | null;
  valor: number | null;
  pedido: string | null;
  equipamento: string | null;
  prefixo: string | null;
  descricao: string | null;
  nivel: number;
  criticidade: string;
  etapa: string;
  solicitante: string[];
  responsavel: string[];
  aberta_em: string;
  aguardando_desde: string | null;
  validacao: number;
  pode: { aprovar: boolean; recusar: boolean; ajuste: boolean; ajuste_equipe: boolean };
  recusa_volta_ao_compras: boolean;
  mensagens: { quando: string; de: string; texto: string }[];
  anexos: { id: number; nome: string; tipo: string; origem: string }[];
  link: string;
}

export interface Resumo {
  hoje: { aprovadas: number; recusadas: number };
  aguardando: number;
  criticos: number;
  mais_antigo_desde: string | null;
  pendencias: Pedido[];
}

/** Um item no relógio de prazos da cadeia (CSA src/Relogio.php). Datas no horário da CSA (Campo Grande). */
export interface ItemRelogio {
  id: number; etapa: string; acao: string; grupo: string; rotulo: string; empresa: string | null; numero: string | null; ncodped: number;
  tickets_id: number; nivel: string; responsavel: number; responsavel_nome: string; gestor: number; entrou_em: string; prazo_em: string | null;
  atrasado: boolean; min_atraso: number | null; cobrancas: number; sem_dono: boolean;
}
export interface Equip { id: number; patrimonio: string; descricao: string; tipo: string; ano: string; placa: string; chassi: string; proprietaria: string; usuaria?: string; medidor: "h" | "km"; medidores?: ("h" | "km")[] }
export interface CartaoManutencao {
  id: string; coluna: string; etapa: string; acao: string; empresa: string; pedido: string | null; requisicao: string | null; chamado: number | null;
  nivel: string; com: string; desde: string; prazo: string | null; atrasado: boolean; min_atraso: number | null; categoria: string | null;
  equipamento: string | null; prefixo: string | null; itens: string; fornecedor: string | null; valor: number | null; whatsapp: boolean;
}
export interface QuadroManutencao { colunas: { chave: string; titulo: string; sub: string }[]; cards: CartaoManutencao[]; agora: string }
export const kanbanManutencao = () => (process.env.CSA_URL || "").replace(/\/$/, "") + "/plugins/inframaiscsa/front/manutencao.php";

export interface ProdutoOmie { cod: number; codigo: string; descricao: string; unidade: string; ncm: string; familia: string; por: "codigo" | "texto"; nota: number;
  via?: string; equivalente?: boolean; similares?: string }
export interface PessoaEquipe { id: number; nome: string; setor: "suprimentos" | "financeiro"; gestor: boolean }

type Resp<T> = { ok: true; dados: T } | { ok: false; status: number; erro: string };

async function chamar<T>(metodo: "GET" | "POST", params: Record<string, string | number>, corpo?: unknown): Promise<Resp<T>> {
  const b = base();
  if (!csaConfigurada()) return { ok: false, status: 0, erro: "CSA não configurada" };
  const qs = metodo === "GET" ? "?" + new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)] as [string, string])).toString() : "";
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(b.url + qs, {
      method: metodo,
      signal: ctrl.signal,
      headers: { "X-Executivo-Chave": b.chave, "Content-Type": "application/json", "User-Agent": "inframais-executivo/1" },
      body: metodo === "POST" ? JSON.stringify({ ...params, ...(corpo as object) }) : undefined,
    });
    const txt = await res.text();
    let j: unknown = null;
    try { j = JSON.parse(txt); } catch { /* não-JSON */ }
    if (!res.ok) {
      const erro = (j as { erro?: string } | null)?.erro || `HTTP ${res.status}`;
      return { ok: false, status: res.status, erro };
    }
    return { ok: true, dados: j as T };
  } catch (e) {
    logger.warn({ err: (e as Error).message }, "CSA: falha de rede");
    return { ok: false, status: 0, erro: "A CSA não respondeu." };
  } finally {
    clearTimeout(t);
  }
}

export const csa = {
  empresas: () => chamar<{ empresas: { nome: string }[] }>("GET", { acao: "req_empresas" }),
  categorias: (empresa: string, limite = 15) => chamar<{ categorias: { codigo: string; nome: string; uso: number }[] }>("GET", { acao: "req_categorias", empresa, limite }),
  obras: (empresa: string, q = "", limite = 9) => chamar<{ obras: Obra[] }>("GET", { acao: "req_obras", empresa, q, limite }),
  cancelarRequisicao: (empresa: string, cod: number, quem: string) =>
    chamar<{ ok: boolean; erro?: string; virou_pedido?: boolean; numero?: string }>("POST", { acao: "req_cancelar" }, { empresa, cod, quem }),
  anotar: (empresa: string, cod: number, nota: string) =>
    chamar<{ ok: boolean; erro?: string; virou_pedido?: boolean; numero?: string }>("POST", { acao: "req_anotar" }, { empresa, cod, nota }),
  anexar: (empresa: string, cod: number, nome: string, mime: string, base64: string) =>
    chamar<{ ok: boolean; erro?: string; id?: number }>("POST", { acao: "req_anexar" }, { empresa, cod, nome, mime, base64 }),
  criarRequisicao: (d: Record<string, unknown>) => chamar<{ ok: boolean; erro?: string; cod?: number; ref?: string; itens_com_produto?: number; itens_cadastrados?: string[]; itens_para_cadastro?: number; itens_ja_existentes?: number; numero?: string | null }>("POST", { acao: "req_criar" }, d),
  equipBuscar: (q: string, limite = 8) => chamar<{ equipamentos: Equip[] }>("GET", { acao: "equip_buscar", q, limite }),
  prodBuscar: (empresa: string, codigo: string, texto: string, limite = 5, alt = "") => chamar<{ produtos: ProdutoOmie[]; similares?: string }>("GET", { acao: "prod_buscar", empresa, codigo, texto, limite, alt }),
  situacao: (lista: { empresa: string; cod: number }[]) => chamar<{ situacao: Situacao[] }>("POST", { acao: "req_situacao" }, { lista }),
  aprovadores: () => chamar<{ aprovadores: { id: number; nome: string; perfil: string }[] }>("GET", { acao: "aprovadores" }),
  habilitados: () => chamar<{ habilitados: { origem: "painel" | "cadastro" | "teste"; usuario: number; nome: string; fone: string; como?: string | null }[] }>("GET", { acao: "habilitados" }),
  desabilitar: (usuario: number) => chamar<{ ok: boolean }>("POST", { acao: "desabilitar", usuario }),
  // kanban da manutenção (Gerente de Manutenção, 04/12/2026)
  manutencao: () => chamar<QuadroManutencao>("GET", { acao: "manutencao_quadro" }),
  // fila da fiscal (cadastro de itens novos no Omie), para avisar quem cadastra (09/12/2026)
  cadastroFila: () => chamar<FilaFiscal>("GET", { acao: "cadastro_fila" }),
  vincular: (fone: string, usuario: number) => chamar<{ ok: boolean; erro?: string; pendente?: boolean }>("POST", { acao: "vincular", fone, usuario }),
  relogioRodada: () => chamar<{ horario_util: boolean; cobrar: ItemRelogio[]; novas: ItemRelogio[]; dono: ItemRelogio[]; agora: string; atualizacao: unknown }>("POST", { acao: "relogio_rodada" }),
  relogioCobrado: (ids: number[]) => chamar<{ ok: boolean; n: number }>("POST", { acao: "relogio_cobrado" }, { ids }),
  relogioAvisado: (ids: number[]) => chamar<{ ok: boolean; n: number }>("POST", { acao: "relogio_avisado" }, { ids }),
  relogioDe: (usuario: number) => chamar<{ meus: ItemRelogio[]; equipe: ItemRelogio[]; gestor: boolean; agora: string }>("GET", { acao: "relogio_de", usuario }),
  relogioItem: (empresa: string, cod: number, numero: string) => chamar<{ itens: ItemRelogio[]; agora: string }>("GET", { acao: "relogio_item", empresa, cod, numero }),
  relogioPainel: () => chamar<{ itens: ItemRelogio[]; gestores: { suprimentos: number; financeiro: number }; agora: string }>("GET", { acao: "relogio_painel" }),
  relogioAtribuir: (id: number, usuario: number, por: number) =>
    chamar<{ ok: boolean; erro?: string; item?: ItemRelogio; nome?: string }>("POST", { acao: "relogio_atribuir" }, { id, usuario, por }),
  equipe: () => chamar<{ equipe: PessoaEquipe[]; gestores: { suprimentos: number; financeiro: number } }>("GET", { acao: "equipe" }),
  contato: (fone: string) => chamar<Contato>("GET", { acao: "contato", fone }),
  pendencias: (fone: string) => chamar<{ pendencias: Pedido[] }>("GET", { acao: "pendencias", fone }),
  resumo: (fone: string) => chamar<Resumo>("GET", { acao: "resumo", fone }),
  pedido: (fone: string, id: number) => chamar<Pedido>("GET", { acao: "pedido", fone, id }),
  decidir: (fone: string, acao: "aprovar" | "recusar" | "ajuste", id: number, validacao: number, texto: string, ref: string) =>
    chamar<{ ok: boolean; erro?: string; msg?: string; compras?: string; ensaio?: boolean }>("POST", { acao, fone, id, validacao }, { texto, ref }),
};

// Arquivo de um anexo (bytes), para mandar no WhatsApp.
export async function csaAnexo(fone: string, id: number, doc: number): Promise<{ bytes: Buffer; mime: string; nome: string } | null> {
  const b = base();
  if (!csaConfigurada()) return null;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS * 2);
  try {
    const qs = new URLSearchParams({ acao: "anexo", fone, id: String(id), doc: String(doc) });
    const res = await fetch(`${b.url}?${qs}`, { signal: ctrl.signal, headers: { "X-Executivo-Chave": b.chave, "User-Agent": "inframais-executivo/1" } });
    if (!res.ok) return null;
    const disp = res.headers.get("content-disposition") || "";
    const nome = /filename="([^"]+)"/.exec(disp)?.[1] || `anexo-${doc}`;
    return { bytes: Buffer.from(await res.arrayBuffer()), mime: res.headers.get("content-type") || "application/octet-stream", nome };
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

// Arquivo do comprovante de pagamento do pedido que nasceu de uma requisição.
export async function csaComprovante(empresa: string, cod: number, doc: number): Promise<{ bytes: Buffer; mime: string; nome: string } | null> {
  const b = base();
  if (!csaConfigurada()) return null;
  try {
    const qs = new URLSearchParams({ acao: "req_comprovante", empresa, cod: String(cod), doc: String(doc) });
    const res = await fetch(`${b.url}?${qs}`, { headers: { "X-Executivo-Chave": b.chave, "User-Agent": "inframais-executivo/1" } });
    if (!res.ok) return null;
    const nome = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "")?.[1] || `comprovante-${cod}`;
    return { bytes: Buffer.from(await res.arrayBuffer()), mime: res.headers.get("content-type") || "application/octet-stream", nome };
  } catch {
    return null;
  }
}
