// Teste ponta a ponta da Helena (Inframais Executivo, despacho pelo WhatsApp), com a Meta, a CSA e a IA SIMULADAS.
// Banco: um banco de teste vazio com as migrations aplicadas (DATABASE_URL apontando para ele).

import Fastify from "fastify";
import { pool, query } from "../src/db";
import { atender, rodada, type Entrada } from "../src/executivo/helena";
import { painelRoutes } from "../src/executivo/painel";
import { rodadaEquipe } from "../src/executivo/equipe";
import { rodadaGerente, faltaDeDados } from "../src/executivo/mgerente";
import { generica } from "../src/executivo/peca";
import { mudancas } from "../src/executivo/requisicao";
import { rodadaFiscal } from "../src/executivo/fiscal";
import { signToken } from "../src/auth/jwt";
import { registrarCobranca, podeEnviarModelo, gastoDoMes } from "../src/lib/limiteMeta";
import { modelo } from "../src/executivo/envio";
import { sendTemplateCloud } from "../src/whatsapp/cloud";

process.env.CSA_URL = "https://csa.teste";
process.env.CSA_CHAVE = "c".repeat(48);
process.env.WHATSAPP_CLOUD_TOKEN = "tok";
process.env.WHATSAPP_CLOUD_PHONE_NUMBER_ID = "999";
process.env.WHATSAPP_CLOUD_WABA_ID = "777";

const SERGIO = "5567999990001", ESTRANHO = "5567999990002", CAIO = "556792903040";
let falhas = 0;
const ok = (c: boolean, m: string) => { if (!c) falhas++; console.log((c ? "  ok    " : "  FALHA ") + m); };

// ---------- CSA simulada
type P = Record<string, unknown> & { id: number; validacao: number; nivel: number; valor: number };
const pedido = (id: number, vid: number, nivel: number, fornecedor: string, valor: number, desde: string): P => ({
  id, validacao: vid, nivel, titulo: `PED ${id}`, pedido: String(3000 + id), fornecedor, valor, empresa: "INFRA+ S/A", obra: "1.1.2 - CT 099/25 - Obra X", cc: null,
  equipamento: null, prefixo: null, descricao: "Compra de arroz para o refeitório", criticidade: nivel >= 5 ? "P1 Crítico" : nivel === 4 ? "P2 Emergencial" : "P4 Programado",
  etapa: "", solicitante: ["Silvio"], responsavel: [], aberta_em: desde, aguardando_desde: desde,
  pode: { aprovar: true, recusar: true, ajuste: true, ajuste_equipe: false }, recusa_volta_ao_compras: true, mensagens: [],
  anexos: [{ id: 900 + id, nome: `pedido_${id}.pdf`, tipo: "application/pdf", origem: "chamado" }], link: "",
  cotacao: { cotacoes: [{ fornecedor, valor, escolhido: true }, { fornecedor: "OUTRO", valor: valor * 1.1, escolhido: false }], mais_barato_nao_escolhido: false },
});
let fila: P[] = [];
const decisoes: Record<string, unknown>[] = [];
const criadas: Record<string, unknown>[] = [];
const anexos: Record<string, unknown>[] = [];
const cancelados: Record<string, unknown>[] = [];
const anotacoes: Record<string, unknown>[] = [];
const situacoes = new Map<number, Record<string, unknown>>();
const vinculos: Record<string, unknown>[] = [];
const vinculado = new Set<string>();
const AGORA = "2026-11-30 10:00:00";

function csaResponde(url: URL, init?: RequestInit): Response {
  const p = init?.method === "POST" ? JSON.parse(String(init.body)) : Object.fromEntries(url.searchParams);
  const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });
  if ((init?.headers as Record<string, string>)?.["X-Executivo-Chave"] !== "c".repeat(48)) return json({ erro: "não autorizado" }, 401);
  // relógio de prazos (equipe.ts)
  if (p.acao === "equipe") return json({ equipe: EQUIPE, gestores: { suprimentos: 19, financeiro: 14 } });
  if (p.acao === "relogio_rodada") return json({ horario_util: true, agora: "2026-12-01 14:00:00", atualizacao: {},
    cobrar: relItens.filter((x) => x.atrasado && !x.cobradoAgora), novas: relItens.filter((x) => x.sem_dono && !x.avisado),
    dono: relItens.filter((x) => !x.sem_dono && !x.avisado && x.responsavel !== x.gestor) });
  if (p.acao === "relogio_cobrado") { for (const x of relItens) if ((p.ids as number[]).includes(x.id)) { x.cobradoAgora = true; x.cobrancas = Number(x.cobrancas) + 1; } relCobrados.push(...(p.ids as number[])); return json({ ok: true, n: (p.ids as number[]).length }); }
  if (p.acao === "relogio_avisado") { for (const x of relItens) if ((p.ids as number[]).includes(x.id)) x.avisado = true; return json({ ok: true, n: (p.ids as number[]).length }); }
  if (p.acao === "relogio_de") { const u = Number(p.usuario); return json({ meus: relItens.filter((x) => x.responsavel === u), equipe: relItens.filter((x) => x.gestor === u && x.responsavel !== u), gestor: u === 19 || u === 14, agora: "2026-12-01 14:00:00" }); }
  if (p.acao === "relogio_item") { relItemConsultas.push(p); return json({ itens: relItemCob.filter((x) => x.ncodped === Number(p.cod)), agora: "2026-12-01 14:00:00" }); }
  if (p.acao === "relogio_painel") return json({ itens: relItens, gestores: { suprimentos: 19, financeiro: 14 }, agora: "2026-12-01 14:00:00" });
  if (p.acao === "relogio_atribuir") {
    relAtribuicoes.push(p);
    if (Number(p.por) !== 19) return json({ ok: false, erro: "Só o gestor do Suprimentos distribui." }, 422);
    const x = relItens.find((i) => i.id === Number(p.id)); const pe = EQUIPE.find((e) => e.id === Number(p.usuario));
    if (!x || !pe) return json({ ok: false, erro: "não achei" }, 422);
    Object.assign(x, { responsavel: pe.id, responsavel_nome: pe.nome, sem_dono: false, avisado: false });
    return json({ ok: true, item: x, nome: pe.nome });
  }
  if (p.acao === "req_empresas") return json({ empresas: [{ nome: "INFRA+ S/A - Matriz" }, { nome: "INFRA+ S/A - Filial" }] });
  if (p.acao === "req_obras") {
    const todas = [{ codigo: 11, nome: "1.1.2.2 - CT 099/25 - PAV. E DREN URBANA - BONITO/MS", uso: 9 }, { codigo: 12, nome: "1.1.2.1 - CT 090/25 - IMP/PAV MS-324 - AGUA CLARA/MS", uso: 20 }];
    return json({ obras: p.q ? todas.filter((o) => o.nome.toLowerCase().includes(String(p.q).toLowerCase())) : todas });
  }
  if (p.acao === "req_categorias") return json({ categorias: [{ codigo: "2.19.94", nome: "Peças Mecânicas e Periféricas Linha Pesada", uso: 9 }, { codigo: "2.18.95", nome: "Materiais de Construção Diversos", uso: 5 }, { codigo: "2.19.88", nome: "Serviços Prestados Equipamentos Linha Pesada", uso: 4 }] });
  if (p.acao === "req_anotar") { anotacoes.push(p); return json({ ok: true }); }
  if (p.acao === "req_cancelar") { cancelados.push(p); return Number(p.cod) === 777001 ? json({ ok: false, virou_pedido: true, erro: "Essa requisição já virou pedido de compra (3600)." }, 422) : json({ ok: true }); }
  if (p.acao === "req_anexar") { anexos.push(p); return json({ ok: true, id: 1 }); }
  if (p.acao === "req_criar") { criadas.push(p); return json({ ok: true, cod: 777000 + criadas.length, numero: String(3600 + criadas.length), ref: p.ref, itens_com_produto: (p.itens as { produto?: string }[]).filter((i) => i.produto).length }); }
  if (p.acao === "equip_buscar") {
    const q = String(p.q).toUpperCase().replace(/[^A-Z0-9]/g, "");
    return json({ equipamentos: q.includes("VA06") || q === "VA6" ? [EQ_VA06] : q.includes("ACABADORA") ? [EQ_VA06, EQ_VA03] : q.includes("OOJ7E65") ? [EQ_CB] : [] });
  }
  if (p.acao === "prod_buscar") {
    buscasProd.push(p);
    if (String(p.codigo) === "2185177") return json({ similares: "17535679, Fleetguard LF4054, Donaldson P553771, Mann W962", produtos: [
      { cod: 5, codigo: "17535679", descricao: "FILTRO DE ÓLEO DO MOTOR - 17535679 - LF4054", unidade: "UN", ncm: "8421.23.00", familia: "", por: "codigo", nota: 95, via: "17535679", equivalente: true, similares: "17535679, Fleetguard LF4054, Donaldson P553771, Mann W962" },
      { cod: 6, codigo: "076091UN", descricao: "DONALDSON LUB P553771", unidade: "UN", ncm: "8421.23.00", familia: "", por: "codigo", nota: 95, via: "P553771", equivalente: true }] });
    if (String(p.codigo).replace(/\D/g, "") === "0445120123") return json({ produtos: [{ cod: 1, codigo: "0445120123", descricao: "BICO INJETOR BOSCH 0445120123", unidade: "UN", ncm: "8409.99.99", familia: "", por: "codigo", nota: 100 }] });
    if (/CORREIA/i.test(String(p.texto)) && !p.codigo) return json({ produtos: [{ cod: 9, codigo: "PMQ-01302", descricao: "CORREIA TRAPEZOIDAL - T437052", unidade: "UN", ncm: "4010.33.00", familia: "", por: "texto", nota: 90 }] });
    if (/MANGUEIRA/i.test(String(p.texto))) return json({ produtos: [{ cod: 2, codigo: "PRD77", descricao: "MANGUEIRA HIDRAULICA 1/2 R2", unidade: "M", ncm: "", familia: "", por: "texto", nota: 80 },
      { cod: 3, codigo: "PRD78", descricao: "MANGUEIRA HIDRAULICA 3/4 R2", unidade: "M", ncm: "", familia: "", por: "texto", nota: 70 }] });
    return json({ produtos: [] });
  }
  if (p.acao === "req_situacao") return json({ situacao: (p.lista as { empresa: string; cod: number }[]).map((x) => situacoes.get(x.cod) ?? { cod: x.cod, empresa: x.empresa, etapa: "requisicao" }) });
  if (p.acao === "req_comprovante") return new Response(Buffer.from("%PDF comprovante"), { status: 200, headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="comprovante.pdf"' } });
  if (p.acao === "aprovadores") return json({ aprovadores: [{ id: 67, nome: "Sérgio Fenelon", perfil: "Presidência" }] });
  if (p.acao === "manutencao_quadro") return json(quadroMk);
  if (p.acao === "cadastro_fila") return json(filaFiscal);
  if (p.acao === "vincular") {
    vinculos.push(p);
    // 04/12/2026: a CSA deixa o vínculo esperando a confirmação da pessoa na CSA (aqui: o aprovador 70)
    if (Number(p.usuario) === 70) return json({ ok: false, pendente: true, erro: "Falta confirmar na CSA: Fulano (ou a TI) entra na CSA e confirma o número em https://csa.teste/plugins/inframaiscsa/front/vinculo.php (vale por 24 horas)." });
    if (Number(p.usuario) > 0) vinculado.add(String(p.fone));
    return json({ ok: true });
  }
  if (p.acao === "contato" && vinculado.has(String(p.fone))) return json({ id: 67, nome: "Sérgio Fenelon", primeiro_nome: "Sérgio", habilitado: true, ensaio: false, como: 67 });
  if (p.acao === "contato") {
    if (p.fone === SERGIO) return json({ id: 67, nome: "Sérgio Fenelon", primeiro_nome: "Sérgio", habilitado: true, ensaio: false, como: 67 });
    if (p.fone === CAIO) return json({ id: 7, nome: "Caio Barros", primeiro_nome: "Caio", habilitado: true, ensaio: true, como: 67, como_nome: "Sérgio Fenelon" });
    return json({ erro: "número não cadastrado" }, 404);
  }
  if (p.fone !== SERGIO && p.fone !== CAIO && !vinculado.has(String(p.fone))) return json({ erro: "número não habilitado" }, 403);
  if (p.acao === "pendencias") return json({ pendencias: fila, agora: AGORA });
  if (p.acao === "resumo") return json({ hoje: { aprovadas: 0, recusadas: 0 }, aguardando: fila.length, criticos: fila.filter((x) => x.nivel >= 4).length,
    mais_antigo_desde: fila[0]?.aguardando_desde ?? null, pendencias: fila, agora: AGORA });
  if (p.acao === "pedido") { const x = fila.find((f) => f.id === Number(p.id)); return x ? json(x) : json({ erro: "pedido não encontrado" }, 404); }
  if (p.acao === "anexo") return new Response(Buffer.from("%PDF-1.4 teste"), { status: 200, headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="pedido_${p.id}.pdf"` } });
  if (["aprovar", "recusar", "ajuste"].includes(p.acao)) {
    if (p.fone === CAIO) return json({ ok: true, ensaio: true });
    decisoes.push(p);
    const x = fila.find((f) => f.id === Number(p.id) && f.validacao === Number(p.validacao));
    if (!x) return json({ ok: false, erro: "Esta aprovação não está mais aguardando você." }, 422);
    if (p.acao !== "aprovar" && !String(p.texto).trim()) return json({ ok: false, erro: "Diga o motivo da recusa." }, 422);
    fila = fila.filter((f) => f !== x);
    return json(p.acao === "aprovar" ? { ok: true } : { ok: true, compras: "Alex (Compras)" });
  }
  return json({ erro: "ação desconhecida" }, 400);
}
const EQ_VA06 = { id: 6, patrimonio: "VA-06", descricao: "VIBRO ACABADORA VÖGELE SUPER 1300", tipo: "MÁQUINA PESADA", ano: "", placa: "", chassi: "23110023", proprietaria: "GALASSI", medidor: "h" };
const EQ_VA03 = { id: 3, patrimonio: "VA-03", descricao: "VIBRO ACABADORA CIBER AF5000", tipo: "MÁQUINA PESADA", ano: "2021", placa: "", chassi: "CP540044", proprietaria: "BTG", medidor: "h" };
const EQ_CB = { id: 9, patrimonio: "CB-160", descricao: "CAMINHÃO BASCULANTE 16M³ - VOLVO VM330", tipo: "VEÍCULO", ano: "2013", placa: "OOJ7E65", chassi: "93KK0S1D0DE145733", proprietaria: "BTG", medidor: "h", medidores: ["h", "km"] };
const buscasProd: Record<string, unknown>[] = [];
const EQUIPE = [{ id: 19, nome: "Alex Galeano Cristaldo", setor: "suprimentos", gestor: true }, { id: 20, nome: "Alessio Luiz da Silva", setor: "suprimentos", gestor: false },
  { id: 70, nome: "Michael Jullier Gama Alves", setor: "suprimentos", gestor: false }, { id: 14, nome: "Daniela de Oliveira Rodrigues", setor: "financeiro", gestor: true },
  { id: 17, nome: "Fabiana Garcia de Deus", setor: "financeiro", gestor: false }];
type ItemR = Record<string, unknown> & { id: number; responsavel: number; gestor: number; atrasado: boolean; sem_dono: boolean; avisado: boolean; cobradoAgora?: boolean };
const relItens: ItemR[] = [];
const relCobrados: number[] = [];
const relAtribuicoes: Record<string, unknown>[] = [];
const relItemCob: ItemR[] = [];
const relItemConsultas: Record<string, unknown>[] = [];
const itemR = (id: number, o: Partial<ItemR> = {}): ItemR => ({ id, etapa: "requisicao", acao: "cotar e transformar em pedido", grupo: "suprimentos",
  rotulo: `Requisição ${3500 + id} · BICO INJETOR`, empresa: "INFRA+ S/A - Filial", numero: String(3500 + id), ncodped: 9000 + id, tickets_id: 0, nivel: "P2",
  responsavel: 19, responsavel_nome: "Alex Galeano Cristaldo", gestor: 19, entrou_em: "2026-12-01 08:00:00", prazo_em: "2026-12-01 16:00:00",
  atrasado: false, min_atraso: null, cobrancas: 0, sem_dono: true, avisado: false, ...o });
let modeloOk = false;
const filaFiscal = { url: "https://csa.teste/plugins/inframaiscsa/front/cadastro.php", agora: "2026-12-09 15:00:00", itens: [] as Record<string, unknown>[] };
const fichaF = (id: number, criado: string, desc: string) => ({ id, criado_em: criado, descricao: desc, pedido_como: desc + " MERCEDES", solicitante: "Lucas Moraes (Engenharia)",
  equipamento: "CM 114 Cavalo mecânico axor 2544", empresa: "INFRA+ S/A - Filial", erro: false });

// ---------- Meta simulada
interface Saida { to: string; type: string; corpo: string; botoes: string[]; linhas: string[]; modelo?: string; params?: string[]; payloads?: string[] }
let saidas: Saida[] = [];
let janelaFechada = false;
function metaResponde(url: URL, init?: RequestInit): Response {
  if (url.pathname.endsWith("/media")) return new Response(JSON.stringify({ id: "media1" }), { status: 200 });
  if (url.pathname.startsWith("/v21.0/midia-")) return new Response(JSON.stringify({ url: "https://graph.facebook.com/bin/" + url.pathname.split("/").pop(), mime_type: "image/jpeg" }), { status: 200 });
  if (url.pathname.startsWith("/bin/")) return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), { status: 200 });
  if (url.pathname.endsWith("/message_templates")) return new Response(JSON.stringify({ data: [{ name: "exec_cobranca_prazo", status: modeloOk ? "APPROVED" : "PENDING" }] }), { status: 200 });
  if (!init?.body) return new Response("{}", { status: 404 });
  const b = JSON.parse(String(init?.body));
  if (janelaFechada && b.type !== "template") return new Response(JSON.stringify({ error: { code: 131047, message: "janela" } }), { status: 400 });
  const s: Saida = { to: b.to, type: b.type, corpo: b.text?.body ?? b.interactive?.body?.text ?? b.document?.filename ?? "",
    botoes: (b.interactive?.action?.buttons ?? []).map((x: { reply: { id: string } }) => x.reply.id),
    linhas: (b.interactive?.action?.sections?.[0]?.rows ?? []).map((x: { id: string }) => x.id) };
  if (b.type === "template") {
    s.modelo = b.template.name;
    s.params = (b.template.components.find((c: { type: string }) => c.type === "body")?.parameters ?? []).map((x: { text: string }) => x.text);
    s.payloads = b.template.components.filter((c: { type: string }) => c.type === "button").map((c: { parameters: { payload: string }[] }) => c.parameters[0].payload);
  }
  saidas.push(s);
  return new Response(JSON.stringify({ messages: [{ id: "wamid.out" + saidas.length }] }), { status: 200 });
}

// ---------- IA simulada (formato chat/completions): responde "[IA] …"
let iaFerramenta: { texto: string; abrir_mesa?: boolean; foco?: number } = { texto: "" };
let iaReq: Record<string, unknown> = { intencao: "outro" };
let iaFoto: Record<string, unknown> = { legivel: false };
let iaPeca: Record<string, unknown>[] = [];
let iaMaterial: Record<string, unknown> | null = null;
const cartaoMk = (id: string, coluna: string, pedido: string, extra: Record<string, unknown> = {}) => ({ id, coluna, etapa: coluna, acao: "", empresa: "INFRA+ S/A - Filial",
  pedido, requisicao: null, chamado: null, nivel: "P3", com: "Alex Galeano Cristaldo", desde: "2026-12-04 08:00:00", prazo: null, atrasado: false, min_atraso: null,
  categoria: "Peças", equipamento: "CAMINHÃO PIPA", prefixo: "CP-057", itens: "FILTRO DE ÓLEO, CORREIA", fornecedor: "FORN", valor: 500, whatsapp: false, ...extra });
const quadroMk = { colunas: [["requisicao", "Requisição"], ["pedido", "Pedido de compra"], ["pagamento", "Abrir pagamento"], ["compras", "Aprovação do Compras"], ["diretoria", "Diretoria"],
  ["financeiro", "Financeiro"], ["pago", "Pago"]].map(([chave, titulo]) => ({ chave, titulo, sub: "" })), agora: "2026-12-04 10:00:00",
  cards: [cartaoMk("r1", "pedido", "3207", { nivel: "P1", atrasado: true, min_atraso: 1500, prefixo: "MO-04", equipamento: "MICRO ONIBUS", itens: "REPARO BALANCIM CAMBIO EATON" }),
    cartaoMk("r2", "compras", "3466"), cartaoMk("t3", "pago", "3400")] };
const iaFotos: unknown[] = [];
const iaPecas: string[] = [];
const iaPedidos: { sistema: string; user: string }[] = [];
function iaResponde(_url: URL, init?: RequestInit): Response {
  const b = JSON.parse(String(init?.body));
  iaPedidos.push({ sistema: b.messages[0].content, user: b.messages[1].content });
  const nome = b.tools?.[0]?.function?.name;
  if (nome === "foto") iaFotos.push(b.messages[1].content);
  if (nome === "peca") iaPecas.push(String(b.messages[1].content));
  const resp = nome === "requisicao" ? iaReq : nome === "categoria" ? { codigo: "2.18.95" } : nome === "foto" ? iaFoto : nome === "peca" ? (iaPeca.shift() ?? {}) : nome === "material" ? (iaMaterial ?? { itens: [] }) : iaFerramenta;
  const msg = b.tools ? { tool_calls: [{ function: { arguments: JSON.stringify(resp) } }] } : { content: "[IA] " + String(b.messages[1].content).replace(/[{}]/g, "").slice(0, 60) };
  return new Response(JSON.stringify({ choices: [{ message: msg }] }), { status: 200 });
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.host === "csa.teste") return csaResponde(url, init);
  if (url.host === "graph.facebook.com") return metaResponde(url, init);
  if (url.host === "ia.teste") return iaResponde(url, init);
  throw new Error("rede real bloqueada no teste: " + url.host);
}) as typeof fetch;

let n = 0;
const msg = (fone: string, t: Partial<Entrada>): Entrada => ({ fone, wamid: `wamid.in${++n}`, tipo: "texto", ...t });
const toque = (fone: string, botao: string) => atender(msg(fone, { tipo: "botao", botao }));
/** 17/12/2026: o menu de categoria aparece antes do resumo: escolhe a primeira (a sugerida). */
async function cat(fone: string): Promise<void> {
  const u = saidas.at(-1);
  if (u?.linhas?.[0]?.startsWith("req:cat:")) await toque(fone, u.linhas[0]);
}
const passar = async (min: number) => {
  for (const t of ["exec_log SET criado_em = criado_em", "exec_contatos SET ativado_em = ativado_em", "exec_avisos SET ultimo_em = ultimo_em", "exec_despacho SET atualizado_em = atualizado_em"])
    await query(`UPDATE public.${t} - ($1 || ' minutes')::interval`, [String(min)]);
};
const ultima = () => saidas[saidas.length - 1];

async function main(): Promise<void> {
  await query("TRUNCATE public.exec_contatos, public.exec_avisos, public.exec_estado, public.exec_log, public.exec_resumos, public.exec_despacho, public.exec_mk_visto, public.exec_mk_aviso, public.exec_fiscal_visto, public.exec_fiscal_aviso, public.exec_numeros, public.exec_rascunho, public.exec_req_itens, public.exec_evidencias, public.exec_recebimento, public.exec_notas, public.exec_info_estado, public.exec_requisicoes");
  process.env.EXEC_RELOGIO_TESTE = "2026-11-30T10:00";
  fila = [pedido(101, 1001, 5, "SUPERMERCADO PANIAGO LTDA", 4850.5, "2026-11-30 07:10:00"), pedido(102, 1002, 5, "BIOFLEX", 64200, "2026-11-29 16:00:00")];
  for (let i = 0; i < 19; i++) fila.push(pedido(200 + i, 2000 + i, 3, `FORNECEDOR ${i}`, 1000 + i, "2026-11-28 10:00:00"));

  console.log("\n== 1. Número estranho");
  await atender(msg(ESTRANHO, { texto: "oi" }));
  ok(saidas.length === 1 && saidas[0].corpo.includes("não está habilitado"), "avisa uma vez");
  await atender(msg(ESTRANHO, { texto: "aprova tudo" }));
  ok(saidas.length === 1 && decisoes.length === 0, "não insiste, nada decidido");

  console.log("\n== 2. Primeira mensagem do Sr. Sérgio (21 pedidos): UMA mensagem, sem link");
  saidas = [];
  await atender(msg(SERGIO, { texto: "Bom dia" }));
  ok(saidas.length === 1 && saidas[0].corpo.startsWith("[IA]"), `uma mensagem escrita pela IA (foram ${saidas.length})`);
  ok(JSON.stringify(saidas[0].botoes) === JSON.stringify(["desp:todos", "desp:crit", "desp:depois"]), "botões: Despachar agora / Só os críticos / Mais tarde");
  ok(!/https?:\/\//.test(JSON.stringify(saidas)), "nenhum link");
  ok((await query("SELECT count(*)::int AS n FROM public.exec_avisos WHERE fone=$1", [SERGIO])).rows[0].n === 21, "os 21 contam como avisados");
  saidas = [];
  await rodada();
  ok(saidas.length === 0, "rodada logo depois: silêncio");

  console.log("\n== 3. Despachar: um pedido por vez");
  saidas = [];
  await toque(SERGIO, "desp:todos");
  ok(saidas.length === 1 && saidas[0].corpo.includes("*BIOFLEX*") && saidas[0].corpo.includes("1 de 21"), "primeiro: o crítico mais antigo (BIOFLEX), \"1 de 21\"");
  ok(JSON.stringify(saidas[0].botoes) === JSON.stringify(["apv:102:1002", "rec:102:1002", "mais:102:1002"]), "Aprovar / Recusar / Mais opções");
  ok(saidas[0].corpo.includes("Obra X") && saidas[0].corpo.includes("2 orçamentos"), "obra sem código e orçamentos");
  saidas = [];
  await rodada();
  ok(saidas.length === 0, "durante o despacho a rodada não interrompe");
  saidas = [];
  await toque(SERGIO, "apv:102:1002");
  ok(decisoes.at(-1)?.acao === "aprovar" && decisoes.at(-1)?.validacao === 1002, "CSA recebe a aprovação certa");
  ok(saidas.length === 1 && saidas[0].corpo.startsWith("✅ Aprovado: BIOFLEX, R$ 64 mil.") && saidas[0].corpo.includes("2 de 21"), "confirma e já traz o próximo (uma mensagem)");

  console.log("\n== 4. Mais opções: menu nativo");
  saidas = [];
  await toque(SERGIO, "mais:101:1001");
  ok(saidas[0]?.type === "interactive" && JSON.stringify(saidas[0].linhas) === JSON.stringify(["ajt:101:1001", "doc:101", "det:101", "pul:101:1001", "parar"]), "Pedir ajuste / Documentos / Detalhes / Pular / Parar");
  saidas = [];
  await toque(SERGIO, "doc:101");
  ok(saidas[0]?.type === "document" && saidas[1]?.botoes[0] === "apv:101:1001", "manda o PDF e volta ao pedido");
  saidas = [];
  await toque(SERGIO, "det:101");
  ok(saidas.length === 1 && saidas[0].corpo.includes("Orçamentos") && saidas[0].botoes[0] === "apv:101:1001", "detalhes e decisão numa mensagem");

  console.log("\n== 5. Recusar com motivo pronto (menu)");
  saidas = [];
  await toque(SERGIO, "rec:101:1001");
  ok(saidas[0]?.linhas.length === 5 && saidas[0].linhas[0] === "mot:rec:101:1001:0" && saidas[0].corpo.includes("Volta para o Alex"), "menu de motivos + \"Deixa pra lá\"");
  saidas = [];
  await toque(SERGIO, "mot:rec:101:1001:0");
  ok(decisoes.at(-1)?.acao === "recusar" && decisoes.at(-1)?.texto === "Valor acima do esperado", "recusa com o motivo escolhido");
  ok(saidas.length === 1 && saidas[0].corpo.startsWith("❌ Recusado: SUPERMERCADO PANIAGO") && saidas[0].corpo.includes("Alex (Compras)") && saidas[0].corpo.includes("3 de 21"), "confirma e traz o próximo");

  console.log("\n== 6. Pedir ajuste escrevendo o motivo");
  const atual = fila.find((p) => p.nivel === 3)!;
  saidas = [];
  await toque(SERGIO, `mais:${atual.id}:${atual.validacao}`);
  await toque(SERGIO, `ajt:${atual.id}:${atual.validacao}`);
  ok(ultima().linhas[0] === `mot:ajt:${atual.id}:${atual.validacao}:0`, "menu de ajustes");
  await atender(msg(SERGIO, { texto: "Pede desconto de 10%" }));
  ok(decisoes.at(-1)?.acao === "ajuste" && decisoes.at(-1)?.texto === "Pede desconto de 10%", "ajuste com o texto dele");

  console.log("\n== 7. Deixa pra lá, pular e parar");
  const p2 = fila.find((p) => p.nivel === 3)!;
  const antes = decisoes.length;
  saidas = [];
  await toque(SERGIO, `rec:${p2.id}:${p2.validacao}`);
  await toque(SERGIO, "cancelar");
  ok(decisoes.length === antes && ultima().corpo.startsWith("Tudo bem, deixei como estava.") && ultima().botoes[0] === `apv:${p2.id}:${p2.validacao}`, "deixa pra lá: volta ao mesmo pedido");
  saidas = [];
  await toque(SERGIO, `pul:${p2.id}:${p2.validacao}`);
  ok(saidas.length === 1 && !saidas[0].corpo.includes(`*${p2.fornecedor}*`), "pular: vem o seguinte");
  saidas = [];
  await toque(SERGIO, "parar");
  ok(saidas.length === 1 && /Ficam \d+ pedidos esperando/.test(saidas[0].corpo), "parar: " + saidas[0]?.corpo);

  console.log("\n== 8. Só os críticos");
  fila.push(pedido(301, 3001, 5, "MARMITAS AGUA CLARA", 2100, "2026-11-30 09:59:00"));
  saidas = [];
  await toque(SERGIO, "desp:crit");
  ok(saidas[0]?.corpo.includes("*MARMITAS AGUA CLARA*") && saidas[0].corpo.includes("1 de 1"), "só o crítico");
  saidas = [];
  await toque(SERGIO, "apv:301:3001");
  ok(saidas.length === 1 && saidas[0].corpo.includes("Críticos resolvidos") && saidas[0].botoes[0] === "desp:todos", "críticos resolvidos, oferece os outros");

  console.log("\n== 9. Avisos da rodada");
  await passar(15);
  fila.push(pedido(302, 3002, 5, "IPORA AUTO PECAS", 15000, "2026-11-30 10:00:00"));
  saidas = [];
  await rodada();
  ok(saidas.length === 1 && saidas[0].corpo.startsWith("[IA]") && saidas[0].corpo.includes("*IPORA AUTO PECAS*") && saidas[0].botoes[0] === "apv:302:3002", "um pedido novo: chega pronto para decidir, numa mensagem");
  await passar(2);
  fila.push(pedido(303, 3003, 3, "GAZIN", 899, "2026-11-30 10:00:00"));
  saidas = [];
  await rodada();
  ok(saidas.length === 0, "outro comum 2 min depois: segura");
  await passar(15);
  fila.push(pedido(304, 3004, 3, "TOLEDO", 500, "2026-11-30 10:00:00"));
  saidas = [];
  await rodada();
  ok(saidas.length === 1 && saidas[0].botoes[0] === "desp:todos", "dois novos acumulados: um convite para despachar");

  console.log("\n== 10. Janela de 24 h fechada: modelo aprovado");
  await passar(15);
  await query("UPDATE public.exec_contatos SET ultima_msg_em = now() - interval '2 days'");
  janelaFechada = true;
  fila.push(pedido(305, 3005, 3, "BIOFLEX", 999.9, "2026-11-30 10:00:00"));
  saidas = [];
  await rodada();
  ok(saidas.length === 1 && saidas[0].modelo === "exec_novo_pedido" && saidas[0].payloads?.[0] === "ver", "exec_novo_pedido com o botão Ver");
  janelaFechada = false;
  saidas = [];
  await toque(SERGIO, "ver");
  ok(saidas.length === 1 && !!saidas[0].botoes[0]?.startsWith("apv:"), "tocar Ver: começa o despacho");
  await toque(SERGIO, "parar");

  console.log("\n== 11. Fora do horário: silêncio");
  await passar(30);
  process.env.EXEC_RELOGIO_TESTE = "2026-11-30T23:10";
  fila.push(pedido(306, 3006, 5, "X", 1, "2026-11-30 23:00:00"));
  saidas = [];
  await rodada();
  ok(saidas.length === 0, "23h10: nada");
  process.env.EXEC_RELOGIO_TESTE = "2026-11-30T10:00";
  fila = fila.filter((p) => p.id !== 306);

  console.log("\n== 12. Conversa livre");
  iaFerramenta = { texto: "É o da Bioflex, R$ 999,90, pedido pelo Silvio.", foco: 305 };
  saidas = [];
  const d0 = decisoes.length;
  await atender(msg(SERGIO, { texto: "aprova o da bioflex" }));
  ok(saidas.length === 1 && saidas[0].corpo.startsWith("É o da Bioflex") && saidas[0].botoes[0] === "apv:305:3005", "responde e traz o pedido com os botões, numa mensagem");
  ok(decisoes.length === d0, "a IA não aprovou nada");
  iaFerramenta = { texto: "Por enquanto eu acompanho as aprovações da CSA.", abrir_mesa: false };
  saidas = [];
  await atender(msg(SERGIO, { texto: "qual o faturamento do mês?" }));
  ok(saidas.length === 1 && saidas[0].botoes.length === 0, "fora do escopo: só texto");
  saidas = [];
  await atender(msg(SERGIO, { texto: "oi" }));
  ok(saidas.length === 1 && saidas[0].botoes[0] === "desp:todos", "\"oi\": resumo com o convite (não um pedido solto)");
  saidas = [];
  await atender(msg(SERGIO, { texto: "Boa tarde Helena!" }));
  ok(saidas.length === 1 && saidas[0].botoes[0] === "desp:todos", "\"Boa tarde Helena!\": idem");  saidas = [];
  await atender(msg(SERGIO, { texto: "Me da o resumo" }));
  ok(saidas.length === 1 && saidas[0].corpo.startsWith("[IA]") && saidas[0].botoes[0] === "desp:todos", "\"Me da o resumo\": resumo da Helena com o convite, não um pedido solto");
  iaFerramenta = { texto: "A minha voz ainda não foi ligada pela TI, então sigo por escrito.", abrir_mesa: false };
  saidas = [];
  await atender(msg(SERGIO, { texto: "Quero audio" }));
  ok(saidas.length === 1 && iaPedidos.at(-1)!.sistema.includes("voz ainda não foi ligada"), "\"Quero audio\" com a voz desligada: ela sabe e diz");
  saidas = [];
  await atender(msg(SERGIO, { texto: "pedidos" }));
  ok(saidas.length === 1 && !!saidas[0].botoes[0]?.startsWith("apv:"), "\"pedidos\": começa o despacho");
  await toque(SERGIO, "parar");

  console.log("\n== 13. Teste no número do Caio (nada gravado)");
  saidas = [];
  await atender(msg(CAIO, { texto: "oi" }));
  ok(saidas.length === 1 && saidas[0].corpo.includes("Teste:") && saidas[0].botoes[0] === "desp:todos", "convite com o aviso de teste");
  ok(iaPedidos.at(-1)!.sistema.includes("Caio"), "a Helena sabe que fala com o Caio");
  saidas = [];
  await toque(CAIO, "desp:todos");
  const primeiro = saidas[0]?.botoes[0] ?? "";
  const [, t1, v1] = primeiro.split(":");
  saidas = [];
  await toque(CAIO, primeiro);
  ok(saidas.length === 1 && saidas[0].corpo.includes("teste, nada gravado") && !saidas[0].botoes.includes(primeiro) && saidas[0].corpo.includes("2 de"), "aprova no teste e segue para o próximo");
  ok(fila.some((p) => p.id === Number(t1) && p.validacao === Number(v1)), "o pedido continua na fila de verdade");

  console.log("\n== 14. Painel só para administrador");
  const app = Fastify();
  await app.register(painelRoutes);
  ok((await app.inject({ method: "GET", url: "/api/executivo/painel" })).statusCode === 401, "sem login: 401");
  ok((await app.inject({ method: "POST", url: "/api/executivo/painel/redacao", payload: { chave: "x" } })).statusCode === 401, "conectar IA sem login: 401");
  await app.close();

  console.log("\n== 16. Requisição da Engenharia, do WhatsApp ao comprovante");
  const ENG = "5567988887777", MAN = "5567977776666", APR = "5567966665555";
  await query("INSERT INTO public.exec_numeros (canon, fone_digitado, perfil, nome, email) VALUES ('6788887777','(67) 98888-7777','engenharia','Lucas Moraes','lucas@x'), ('6777776666','(67) 97777-6666','manutencao','Pedro Mecânico',NULL)");
  await query("INSERT INTO public.exec_numeros (canon, fone_digitado, perfil, nome, glpi_id, glpi_nome) VALUES ('6766665555','(67) 96666-5555','aprovacao','Sérgio Fenelon',67,'Sérgio Fenelon')");
  iaReq = { intencao: "saudacao" };
  saidas = [];
  await atender(msg(ENG, { texto: "aoba" }));
  ok(saidas.length === 1 && /^(Oi|Opa|Fala), Lucas!/.test(saidas[0].corpo) && saidas[0].corpo.includes("O que você precisa?")
    && JSON.stringify(saidas[0].linhas) === JSON.stringify(["req:nova", "req:minhas", "req:info", "req:cobrar", "rec:chegou", "req:cancelar_uma"]), "\"aoba\": menu fixo com as 6 opções");
  iaReq = { intencao: "status" };
  saidas = [];
  await atender(msg(ENG, { texto: "e as minhas coisas, como tão?" }));
  ok(saidas.length === 1 && (saidas[0].corpo.includes("Suas requisições") || saidas[0].corpo.includes("não tem requisição")), "status nas palavras dele: mostra as requisições");
  iaReq = { intencao: "chegou" };
  saidas = [];
  await atender(msg(ENG, { texto: "a bagaça ja ta aqui" }));
  ok(saidas.length === 1 && saidas[0].corpo.includes("Não achei requisição sua esperando peça"), "\"a bagaça já tá aqui\": vai para o recebimento");
  iaReq = { intencao: "pedir", itens: [{ descricao: "trena", qtde: 1 }], pergunta: "A trena é de quantos metros?" };
  saidas = [];
  await atender(msg(ENG, { texto: "1 trena" }));
  ok(saidas.length === 1 && saidas[0].corpo.includes("Anotei") && saidas[0].corpo.includes("A trena é de quantos metros?") && saidas[0].botoes.length === 0, "item vago: pergunta a medida antes de seguir");
  iaReq = { intencao: "pedir", itens: [{ descricao: "trena 5 m", qtde: 1, unidade: "un" }, { descricao: "filtro de óleo PSL 558", qtde: 2, unidade: "un" }, { descricao: "correia do alternador", qtde: 1 }], obra_texto: "bonito", nivel: 5 };
  saidas = [];
  await atender(msg(ENG, { texto: "5 metros. e mais 2 filtro de óleo PSL 558 e 1 correia pra obra de bonito, urgente" }));
  ok(saidas.length === 1 && saidas[0].corpo.includes("trena 5 m") && saidas[0].corpo.includes("Tá certo?") && JSON.stringify(saidas[0].botoes) === JSON.stringify(["req:itens_ok", "req:fix:itens", "req:mais"]), "confirma a lista antes de seguir");
  saidas = [];
  await toque(ENG, "req:itens_ok");
  ok(saidas.length === 1 && saidas[0].corpo.includes("foto de referência") && saidas[0].botoes[0] === "req:sem_foto", "pede a foto (ou Sem foto)");
  saidas = [];
  await atender(msg(ENG, { tipo: "midia", midia: { mediaId: "midia-1", mime: "image/jpeg" } }));
  ok(saidas.length === 1 && saidas[0].corpo.startsWith("Foto recebida") && saidas[0].botoes[0] === "req:seguir", "recebe a foto e oferece Seguir");
  saidas = [];
  await toque(ENG, "req:seguir");
  ok(saidas.length === 1 && saidas[0].linhas.length === 2 && saidas[0].linhas[1] === "req:emp:1", "só então pergunta a empresa (menu)");
  saidas = [];
  await toque(ENG, "req:emp:1");
  ok(saidas.length === 1 && saidas[0].corpo.includes("categoria de compra") && saidas[0].linhas[0] === "req:cat:2.18.95" && saidas[0].linhas.at(-1) === "req:cat:outra",
    "categoria: a pessoa escolhe num menu, a sugerida primeiro e Procurar outra (como a obra) " + JSON.stringify(saidas[0]?.linhas));
  saidas = [];
  await toque(ENG, "req:cat:2.18.95");
  ok(saidas.length === 1 && saidas[0].corpo.includes("filtro de óleo PSL 558") && saidas[0].corpo.includes("PAV. E DREN URBANA - BONITO/MS") && saidas[0].corpo.includes("P1 Crítico")
    && saidas[0].corpo.includes("Categoria: Materiais de Construção Diversos") && saidas[0].corpo.includes("Fotos: 1") && saidas[0].botoes[0] === "req:enviar", "resumo completo para conferir (obra achada, categoria escolhida, 1 foto)");
  saidas = [];
  iaMaterial = { itens: [{ descricao: "TRENA 5 M", unidade: "UN", familia: "INS", ncm: "9017.80.10", ncm_motivo: "trena" },
    { descricao: "FILTRO DE ÓLEO PSL 558", unidade: "UN", familia: "FLT", ncm: "8421.23.00", ncm_motivo: "filtro de óleo do motor" }, { descricao: "CORREIA DO ALTERNADOR", unidade: "UN", familia: "PMQ", ncm: "" }] };
  await toque(ENG, "req:enviar");
  iaMaterial = null;
  const cr = criadas.at(-1)!;
  const it0 = (cr.itens as Record<string, string>[]);
  ok(it0[0].descricao === "TRENA 5 M" && it0[0].ncm_sugerido === "9017.80.10" && it0[0].familia === "INS" && it0[0].pedido_como === "trena 5 m"
    && it0[1].ncm_sugerido === "8421.23.00" && it0[2].ncm_sugerido === "", "material padronizado pela IA: descrição, família e NCM (vazio quando não tem segurança) " + JSON.stringify(it0));
  ok(cr.empresa === "INFRA+ S/A - Filial" && cr.projeto === 11 && cr.nivel === 5 && cr.categoria === "2.18.95" && Array.isArray(cr.itens) && (cr.itens as unknown[]).length === 3, "CSA recebe empresa, obra (código), urgência, categoria e itens");
  ok(String(cr.fotos).includes("/api/executivo/fotos/") && (cr.solicitante as { nome: string }).nome === "Lucas Moraes" && String(cr.ref).startsWith("WA"), "com o link das fotos, o solicitante e o código de rastro");
  ok(saidas.length === 1 && saidas[0].corpo.startsWith("✅ Requisição aberta no Omie: nº *3601* (INFRA+ S/A - Filial)") && saidas[0].corpo.includes("1 foto anexada"), "confirma a abertura, com a foto anexada");
  ok(anexos.length === 1 && anexos[0].cod === 777001 && anexos[0].mime === "image/jpeg" && String(anexos[0].base64).length > 4, "a foto vai como anexo da requisição no Omie");
  {
    console.log("   … mais informação e cobrança");
    saidas = [];
    await toque(ENG, "req:info");
    ok(saidas[0]?.corpo.includes("Manda o que faltou") && saidas[0].botoes[0] === "inf:pronto", "mais informação: uma requisição só, vai direto");
    saidas = [];
    await atender(msg(ENG, { texto: "a rosca do filtro é M14" }));
    ok(saidas[0]?.corpo.startsWith("Anotei") && saidas[0].corpo.includes("777001"), "texto anotado");
    const ax = anexos.length;
    saidas = [];
    await atender(msg(ENG, { tipo: "midia", midia: { mediaId: "midia-9", mime: "image/jpeg" } }));
    ok(saidas[0]?.corpo.startsWith("Foto anexada") && anexos.length === ax + 1 && anexos.at(-1)?.nome === "foto_referencia_2.jpg", "foto anexada no Omie (foto_referencia_2.jpg)");
    saidas = [];
    await toque(ENG, "inf:pronto");
    ok(saidas[0]?.corpo.includes("Mandei para o Compras"), "Pronto");
    await rodada();
    ok(anotacoes.length === 1 && String(anotacoes[0].nota).includes("INFO ADICIONAL") && String(anotacoes[0].nota).includes("M14") && anotacoes[0].cod === 777001, "a rodada grava a nota na requisição do Omie");
    saidas = [];
    await toque(ENG, "req:cobrar");
    ok(saidas[0]?.corpo.includes("em cotação") && saidas[0].corpo.includes("Registrei sua cobrança"), "cobrar: diz onde está e registra a cobrança");
    saidas = [];
    await toque(ENG, "req:cobrar");
    ok(saidas[0]?.corpo.includes("já cobrou essa hoje"), "cobrar de novo no mesmo dia: não duplica");
    await rodada();
    ok(anotacoes.length === 1, "segunda nota espera 70 s (o Omie não relê a mesma requisição em menos de 60 s)");
    await query("UPDATE public.exec_requisicoes SET nota_enviada_em = now() - interval '2 minutes' WHERE cod_omie=777001");
    await rodada();
    ok(anotacoes.length === 2 && String(anotacoes[1].nota).includes("COBRANÇA"), "depois de 70 s: a cobrança vai para o Omie");
  }
  const ev = await query<{ tipo: string; n: number; sha: number }>("SELECT e.tipo, count(*)::int AS n, count(sha256)::int AS sha FROM public.exec_evidencias e JOIN public.exec_requisicoes r ON r.id = e.requisicao_id WHERE r.cod_omie = 777001 GROUP BY e.tipo ORDER BY e.tipo");
  const evm = Object.fromEntries(ev.rows.map((x) => [x.tipo, x.n]));
  ok(evm.foto === 2 && Object.keys(evm).length === 1 && ev.rows[0].sha === 2, "evidências ligadas à requisição: só fotos, com sha256 " + JSON.stringify(evm));
  const its = await query<{ descricao: string; qtde: string }>("SELECT i.descricao, i.qtde FROM public.exec_req_itens i JOIN public.exec_requisicoes r ON r.id = i.requisicao_id WHERE r.cod_omie = 777001 ORDER BY ordem");
  ok(its.rows.length === 3 && its.rows[1].descricao === "filtro de óleo PSL 558" && Number(its.rows[1].qtde) === 2, "cada item em linha própria (base do catálogo)");
  {
    const fs = await import("node:fs");
    const base = process.env.EXEC_BANCO_DIR!;
    const pastas = fs.readdirSync(`${base}/requisicoes`, { recursive: true }) as string[];
    const pr = pastas.find((x) => /WA\d+_777001$/.test(String(x)))!;
    const ficha = JSON.parse(fs.readFileSync(`${base}/requisicoes/${pr}/requisicao.json`, "utf8"));
    const fotos = fs.readdirSync(`${base}/requisicoes/${pr}/fotos`);
    ok(!!pr && ficha.codigo_omie === 777001 && ficha.itens.length === 3 && ficha.fotos.length === 2 && fotos.length === 2, "banco: pasta da requisição com ficha, lista e fotos");
    ok(fs.readFileSync(`${base}/requisicoes/${pr}/itens.csv`, "utf8").includes("filtro de óleo PSL 558"), "banco: itens.csv da requisição");
    ok(fs.readFileSync(`${base}/itens.csv`, "utf8").split("\n").filter((l: string) => l.includes("777001")).length === 3, "banco: índice geral com os 3 itens");
    ok(fs.existsSync(`${base}/equipamentos/_SEM_PREFIXO/historico.csv`), "banco: histórico por equipamento (sem prefixo)");
    ok(fs.statSync(`${base}/requisicoes/${pr}/fotos/${fotos[0]}`).nlink >= 2, "banco: foto por link físico (sem cópia)");
  }
  const cod = 777001;
  situacoes.set(cod, { cod, empresa: "INFRA+ S/A - Filial", etapa: "pedido", pedido: { numero: "3600", fornecedor: "AUTO PEÇAS X", valor: 820, etapa: "Pedido de Compra", previsao: null } });
  saidas = [];
  await rodada();
  ok(saidas.some((x) => x.to === ENG && x.corpo.includes("Virou o *pedido 3600*") && x.corpo.includes("AUTO PEÇAS X")), "aviso: virou pedido");
  situacoes.set(cod, { ...situacoes.get(cod)!, etapa: "aprovacao", chamado: { id: 900, status: 10, pendente: false, solucionado: false, aguardando: "Sr. Sérgio (Presidência)", comprovantes: [],
    aprovacoes: [{ id: 1, quem: "Alex (Compras)", situacao: "aprovada", quando: null, comentario: "" }, { id: 2, quem: "Sr. Sérgio (Presidência)", situacao: "aguardando", quando: null, comentario: "" }] } });
  saidas = [];
  await rodada();
  const av = saidas.find((x) => x.to === ENG);
  ok(!!av && av.corpo.includes("entrou na CSA") && av.corpo.includes("Aprovado por Alex (Compras)"), "aviso: entrou na CSA e aprovado pelo Alex (uma mensagem)");
  saidas = [];
  await rodada();
  ok(!saidas.some((x) => x.to === ENG), "sem mudança: silêncio");
  situacoes.set(cod, { ...situacoes.get(cod)!, etapa: "pago", chamado: { id: 900, status: 5, pendente: false, solucionado: true, aguardando: null, comprovantes: [{ id: 55, nome: "comprovante.pdf", mime: "application/pdf" }],
    aprovacoes: [{ id: 1, quem: "Alex (Compras)", situacao: "aprovada", quando: null, comentario: "" }, { id: 2, quem: "Sr. Sérgio (Presidência)", situacao: "aprovada", quando: null, comentario: "" }, { id: 3, quem: "supervisão do Financeiro", situacao: "aprovada", quando: null, comentario: "" }] } });
  saidas = [];
  await rodada();
  const paraEng = saidas.filter((x) => x.to === ENG);
  ok(paraEng.some((x) => x.corpo.includes("Aprovado por Sr. Sérgio") && x.corpo.includes("Pago!")) && paraEng.some((x) => x.type === "document"), "aviso: aprovações, pago e o comprovante em PDF");
  ok((await query("SELECT encerrada FROM public.exec_requisicoes WHERE cod_omie=$1", [cod])).rows[0].encerrada === true, "requisição encerrada depois do comprovante");
  console.log("\n== 16b. A peça chegou: fotos dela recebida e instalada");
  ok(paraEng.some((x) => x.botoes.includes("rec:chegou")), "o aviso de pago traz o botão A peça chegou");
  saidas = [];
  await atender(msg(ENG, { texto: "a peça chegou" }));
  ok(saidas.length === 1 && saidas[0].corpo.includes("Manda a foto da peça"), "pede a foto da peça que chegou (uma requisição só: vai direto)");
  await atender(msg(ENG, { tipo: "midia", midia: { mediaId: "midia-2", mime: "image/jpeg" } }));
  ok(ultima().botoes[0] === "rec:pronto", "recebe a foto e oferece Pronto");
  const anexosAntes = anexos.length;
  saidas = [];
  await toque(ENG, "rec:pronto");
  ok(anexos.length === anexosAntes + 1 && anexos.at(-1)?.nome === "peca_recebida_1.jpg", "anexa no Omie como peca_recebida_1.jpg (só a nova)");
  ok(saidas[0]?.corpo.includes("foto dela instalada") && saidas[0].botoes[0] === "rec:nao_instalei", "pede a foto instalada (ou Ainda não instalei)");
  saidas = [];
  await toque(ENG, "rec:nao_instalei");
  ok(saidas[0]?.corpo.includes("Amanhã eu te lembro"), "ainda não instalou: lembra amanhã");
  await query("UPDATE public.exec_requisicoes SET lembrete_instalacao_em = now() - interval '21 hours' WHERE cod_omie=777001");
  saidas = [];
  await rodada();
  const lemb = saidas.find((x) => x.to === ENG && x.corpo.includes("já foi instalada"));
  ok(!!lemb && lemb.botoes[0].startsWith("rec:instalar:"), "no dia seguinte: lembrete com Mandar foto");
  await toque(ENG, lemb!.botoes[0]);
  await atender(msg(ENG, { tipo: "midia", midia: { mediaId: "midia-3", mime: "image/jpeg" } }));
  saidas = [];
  await toque(ENG, "rec:pronto");
  ok(saidas[0]?.corpo.startsWith("Pronto, registrei") && anexos.at(-1)?.nome === "peca_instalada_1.jpg", "foto instalada: registra e anexa no Omie como peca_instalada_1.jpg");
  const rr = (await query<{ recebida_em: Date | null; instalada_em: Date | null }>("SELECT recebida_em, instalada_em FROM public.exec_requisicoes WHERE cod_omie=777001")).rows[0];
  ok(!!rr.recebida_em && !!rr.instalada_em, "datas de recebimento e instalação gravadas");
  {
    const fs = await import("node:fs");
    const base = process.env.EXEC_BANCO_DIR!;
    const pr = (fs.readdirSync(`${base}/requisicoes`, { recursive: true }) as string[]).find((x) => /WA\d+_777001$/.test(String(x)))!;
    const fotosPasta = fs.readdirSync(`${base}/requisicoes/${pr}/fotos`);
    const ficha = JSON.parse(fs.readFileSync(`${base}/requisicoes/${pr}/requisicao.json`, "utf8"));
    ok(fotosPasta.some((f: string) => f.startsWith("recebida_01_")) && fotosPasta.some((f: string) => f.startsWith("instalada_01_")), "banco: fotos recebida_ e instalada_ na pasta da requisição");
    ok(ficha.recebimento.peca_instalada_em && ficha.fotos.filter((f: { fase: string }) => f.fase !== "referencia").length === 2, "banco: ficha com as datas e as fotos por fase");
  }

  iaReq = { intencao: "status" };
  saidas = [];
  await atender(msg(ENG, { texto: "status" }));
  ok(saidas.length === 1 && saidas[0].corpo.includes("Suas requisições") && saidas[0].corpo.includes("pago"), "\"status\": lista as requisições dele");

  console.log("\n== 17. Manutenção: peça para máquina (equipamento, plaqueta, horímetro, código, cadastro do Omie)");
  iaReq = { intencao: "pedir", itens: [{ descricao: "bico injetor", qtde: 1 }], empresa: "INFRA+ S/A - Filial", obra_texto: "agua clara", prefixo: "VA-06", nivel: 5 };
  saidas = [];
  await atender(msg(MAN, { texto: "1 bico injetor pra va 06 em agua clara, ta parada" }));
  ok(saidas[0]?.corpo.includes("Tá certo?"), "confirma os itens");
  saidas = [];
  await toque(MAN, "req:itens_ok");
  ok(saidas.length === 1 && saidas[0].corpo.includes("Achei no cadastro") && saidas[0].corpo.includes("*VA-06* · VIBRO ACABADORA VÖGELE SUPER 1300") && saidas[0].corpo.includes("série/chassi 23110023")
    && JSON.stringify(saidas[0].botoes) === JSON.stringify(["eq:sel:6", "eq:outro"]), "acha a VA-06 no cadastro pelo prefixo e mostra o cartão para confirmar");
  saidas = [];
  await toque(MAN, "eq:sel:6");
  saidas = [];
  await toque(MAN, "nat:peca");
  ok(saidas.length === 1 && saidas[0].corpo.includes("plaqueta de identificação") && saidas[0].botoes[0] === "plq:sem", "pede a foto da plaqueta (ou Não consigo agora)");
  iaFoto = { legivel: true, fabricante: "Vögele", modelo: "Super 1300-2", numero_serie: "23110023", motor: "DEUTZ TCD 2013 L04" };
  saidas = [];
  await Promise.all([atender(msg(MAN, { tipo: "midia", midia: { mediaId: "midia-p1", mime: "image/jpeg" } })), atender(msg(MAN, { tipo: "midia", midia: { mediaId: "midia-p2", mime: "image/jpeg" } }))]);
  ok(saidas.filter((x) => x.corpo.startsWith("Plaqueta recebida ✓ Série 23110023")).length === 1 && saidas.filter((x) => x.corpo === "Recebi mais uma ✓").length === 1,
    "duas fotos juntas da plaqueta: lê uma vez, a outra entra no lote " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 30))));
  ok(saidas.some((x) => x.corpo.includes("horímetro") && x.botoes[0] === "lt:sem"), "depois pede o horímetro (foto ou número)");
  const plq = await query<{ n: number }>("SELECT count(*)::int AS n FROM public.exec_evidencias WHERE fone=$1 AND fase='plaqueta' AND requisicao_id IS NULL", [MAN]);
  ok(plq.rows[0].n === 2, "as duas fotos ficam como plaqueta");
  await query("UPDATE public.exec_evidencias SET criado_em = criado_em - interval '10 seconds'"); // a pessoa leva mais que 5 s para a próxima foto
  iaFoto = { legivel: true, horas: 5432.5 };
  saidas = [];
  await atender(msg(MAN, { tipo: "midia", midia: { mediaId: "midia-h1", mime: "image/jpeg" } }));
  ok(saidas.length === 1 && saidas[0].corpo.includes("Li *5.432,5 h*") && saidas[0].botoes[0] === "lt:ok", "a IA lê o horímetro na foto e pede confirmação");
  saidas = [];
  await toque(MAN, "lt:ok");
  ok(saidas.length === 1 && saidas[0].corpo.includes("*bico injetor*") && saidas[0].corpo.includes("código da peça") && saidas[0].botoes[0] === "pc:semcod:0", "pede o código da peça (escrito ou foto)");
  await query("UPDATE public.exec_evidencias SET criado_em = criado_em - interval '10 seconds'"); // a pessoa leva mais que 5 s para a próxima foto
  iaFoto = { legivel: true, codigo: "0445120123", marca: "Bosch" };
  iaPeca = [{ pergunta: "", descricao: "bico injetor motor Deutz TCD 2013" }];
  saidas = [];
  await atender(msg(MAN, { tipo: "midia", midia: { mediaId: "midia-c1", mime: "image/jpeg" } }));
  ok(saidas[0]?.corpo === "Li o código *0445120123* (Bosch) ✓", "lê o código e a marca na foto da peça");
  ok(saidas[1]?.corpo.includes("Achei no cadastro do Omie: *BICO INJETOR BOSCH 0445120123*") && saidas[1].botoes[0] === "pr:ok:0", "o código bate com um produto do Omie: pergunta se é essa");
  ok(iaPecas.length === 1 && iaPecas[0].includes("23110023") && iaPecas[0].includes("DEUTZ"), "a IA técnica recebe a máquina, a série e o motor lido na plaqueta");
  ok(buscasProd.at(-1)?.codigo === "0445120123", "busca no cadastro pelo código");
  saidas = [];
  await toque(MAN, "pr:ok:0");
  await cat(MAN);
  const rs = saidas.at(-1)!;
  ok(rs.corpo.includes("Máquina: VA-06 · VIBRO ACABADORA VÖGELE SUPER 1300") && rs.corpo.includes("Plaqueta: foto ✓ · 5.432,5 h") && rs.corpo.includes("cód. 0445120123 · Bosch")
    && rs.corpo.includes("✓ no cadastro do Omie") && rs.corpo.includes("Fotos: 4") && rs.botoes[0] === "req:enviar", "resumo com máquina, plaqueta, horímetro, código e produto do Omie");
  saidas = [];
  await toque(MAN, "req:enviar");
  const c17 = criadas.at(-1)! as Record<string, any>;
  ok(c17.equip?.patrimonio === "VA-06" && c17.equip?.chassi === "23110023" && c17.leitura?.valor === 5432.5 && c17.leitura?.unidade === "h", "CSA recebe o equipamento (série) e o horímetro");
  ok(c17.itens[0].codigo_peca === "0445120123" && c17.itens[0].marca === "Bosch" && c17.itens[0].produto === "0445120123" && c17.itens[0].descricao === "BICO INJETOR MOTOR DEUTZ TCD 2013"
    && String(c17.itens[0].especificacao).includes("MOTOR: DEUTZ TCD 2013 L04"), "item com código, marca, produto do Omie, descrição padronizada e o motor da plaqueta " + JSON.stringify(c17.itens[0]));
  ok(saidas[0]?.corpo.startsWith("✅ Requisição aberta no Omie: nº *3602*") && saidas[0].corpo.includes("VA-06 · ") && saidas[0].corpo.includes("Peça já ligada ao cadastro do Omie"), "confirma, dizendo que a peça já foi ligada ao cadastro");
  const nomes17 = anexos.filter((x) => x.cod === 777002).map((x) => x.nome).sort();
  ok(JSON.stringify(nomes17) === JSON.stringify(["horimetro_hodometro_1.jpg", "peca_item1_1.jpg", "plaqueta_1.jpg", "plaqueta_2.jpg"]), "fotos anexadas com nome claro: " + JSON.stringify(nomes17));
  const db17 = (await query<{ leitura: string; tipo: string; equip_id: number; codigo_peca: string; produto_codigo: string }>(
    "SELECT r.leitura, r.tipo, r.equip_id, i.codigo_peca, i.produto_codigo FROM public.exec_requisicoes r JOIN public.exec_req_itens i ON i.requisicao_id = r.id WHERE r.cod_omie = 777002")).rows[0];
  ok(Number(db17.leitura) === 5432.5 && db17.tipo === "peca" && db17.equip_id === 6 && db17.codigo_peca === "0445120123" && db17.produto_codigo === "0445120123", "gravado: tipo peça, equipamento, horímetro, código e produto");
  {
    const fs = await import("node:fs");
    const h = fs.readFileSync(`${process.env.EXEC_BANCO_DIR}/equipamentos/VA-06/historico.csv`, "utf8");
    ok(h.includes("bico injetor"), "banco: equipamentos/VA-06/historico.csv com o bico");
  }

  console.log("\n== 17a. Cancelar pelo WhatsApp");
  saidas = [];
  await atender(msg(MAN, { texto: "quero cancelar a requisição do pneu" }));
  ok(saidas.length === 1 && saidas[0].corpo.includes("Cancelar a requisição nº 3602") && saidas[0].botoes[0]?.startsWith("req:canc_ok:"), "pede confirmação mostrando a requisição");
  const idCanc = saidas[0].botoes[0];
  saidas = [];
  await toque(MAN, "req:canc_nao");
  ok(cancelados.length === 0 && saidas[0]?.corpo.includes("continua"), "\"Não\": nada é cancelado");
  saidas = [];
  await toque(MAN, idCanc);
  ok(cancelados.at(-1)?.cod === 777002 && saidas[0]?.corpo.startsWith("🚫 Requisição nº 3602 cancelada"), "\"Sim\": CSA exclui e a Helena confirma");
  ok((await query("SELECT etapa, encerrada FROM public.exec_requisicoes WHERE cod_omie=777002")).rows[0].etapa === "cancelada", "fica registrada como cancelada (não some do histórico)");
  saidas = [];
  await toque(MAN, idCanc);
  ok(cancelados.length === 1 && saidas[0]?.corpo.includes("não dá mais pra cancelar"), "botão repetido: não cancela de novo");
  await query("UPDATE public.exec_requisicoes SET encerrada=false, etapa='requisicao' WHERE cod_omie=777001");
  saidas = [];
  const idEng = (await query<{ id: number }>("SELECT id FROM public.exec_requisicoes WHERE cod_omie=777001")).rows[0].id;
  await toque(ENG, `req:canc_ok:${idEng}`);
  ok(saidas[0]?.corpo.includes("já virou pedido") && saidas[0].corpo.includes("Compras"), "já virou pedido no Omie: não cancela, manda falar com o Compras");
  await toque(MAN, `req:canc_ok:${idEng}`);
  ok(cancelados.filter((c) => c.cod === 777001).length === 1, "outra pessoa não cancela a requisição de quem abriu");

  console.log("\n== 17b. Mesma máquina de novo: não pede a plaqueta; peça sem código: pergunta técnica e sugestões");
  iaReq = { intencao: "pedir", itens: [{ descricao: "mangueira hidráulica", qtde: 2 }], empresa: "INFRA+ S/A - Filial", obra_texto: "bonito", equipamento: "vibro acabadora", nivel: 4 };
  await atender(msg(ENG, { texto: "2 mangueira hidraulica pra acabadora em bonito" }));
  saidas = [];
  await toque(ENG, "req:itens_ok");
  ok(saidas[0]?.corpo.includes("Achei 2 com") && JSON.stringify(saidas[0].linhas) === JSON.stringify(["eq:sel:6", "eq:sel:3", "eq:outro"]), "Engenharia cita a máquina: vira peça; duas acabadoras: menu para escolher");
  saidas = [];
  await toque(ENG, "eq:sel:6");
  saidas = [];
  await toque(ENG, "nat:peca");
  ok(saidas.length === 1 && saidas[0].corpo.includes("horímetro"), "a VA-06 já tem plaqueta: vai direto para o horímetro");
  saidas = [];
  await atender(msg(ENG, { texto: "5.440" }));
  ok(saidas[0]?.corpo.includes("*Item 1") === false && saidas[0]?.corpo.includes("*mangueira hidráulica*") && saidas[0].botoes[0] === "pc:semcod:0", "horímetro digitado (5.440): segue para o item");
  saidas = [];
  await toque(ENG, "pc:semcod:0");
  ok(saidas[0]?.corpo.includes("foto da peça") && saidas[0].botoes[0] === "pc:semfoto:0", "sem código: pede a foto da peça");
  await query("UPDATE public.exec_evidencias SET criado_em = criado_em - interval '10 seconds'"); // a pessoa leva mais que 5 s para a próxima foto
  iaFoto = { legivel: false };
  iaPeca = [{ pergunta: "Qual a bitola, o comprimento e os terminais das duas pontas?", descricao: "MANGUEIRA HIDRÁULICA" }, { pergunta: "", descricao: "MANGUEIRA HIDRÁULICA 1/2 R2 1,20 M TERMINAIS JIC 90°", especificacao: "1/2; 1,20 M; JIC 90° NAS DUAS PONTAS" }];
  saidas = [];
  await atender(msg(ENG, { tipo: "midia", midia: { mediaId: "midia-m1", mime: "image/jpeg" } }));
  ok(!!saidas.at(-1)?.corpo.includes("Qual a bitola, o comprimento e os terminais"), "com a foto, a IA técnica pergunta o que falta para a mangueira");
  saidas = [];
  await atender(msg(ENG, { texto: "1/2, 1,20 m, JIC 90 nas duas" }));
  await cat(ENG);
  const r17b = saidas.at(-1)!;
  ok(r17b.corpo.includes("Plaqueta: já temos") && r17b.corpo.includes("5.440 h") && r17b.corpo.includes("1/2; 1,20 M; JIC 90°") && r17b.botoes[0] === "req:enviar", "resumo: plaqueta já temos, horímetro, especificação respondida (atributos limpos pela IA)");
  saidas = [];
  await toque(ENG, "req:enviar");
  const c17b = criadas.at(-1)! as Record<string, any>;
  ok(!c17b.itens[0].produto && c17b.itens[0].descricao === "MANGUEIRA HIDRÁULICA 1/2 R2 1,20 M TERMINAIS JIC 90°" && c17b.itens[0].parecidos === "PRD77, PRD78"
    && c17b.itens[0].especificacao === "1/2; 1,20 M; JIC 90° NAS DUAS PONTAS",
    "sem produto igual: descrição padrão, só os atributos limpos (sem a pergunta) e os parecidos em campo próprio " + JSON.stringify(c17b.itens[0]));
  ok(c17b.leitura?.valor === 5440 && c17b.equip?.patrimonio === "VA-06", "horímetro e máquina na requisição");
  ok(!saidas[0]?.corpo.includes("ligada ao cadastro"), "sem produto ligado: não diz que ligou");
  await query("UPDATE public.exec_requisicoes SET encerrada=true WHERE cod_omie=777003");

  console.log("\n== 17b2. Peça sem código, mas com cadastro quase igual: pergunta se é ele (04/12/2026)");
  iaReq = { intencao: "pedir", itens: [{ descricao: "correia trapezoidal", qtde: 1 }], empresa: "INFRA+ S/A - Filial", obra_texto: "bonito", equipamento: "vibro acabadora", nivel: 4 };
  await atender(msg(ENG, { texto: "1 correia trapezoidal pra acabadora em bonito" }));
  await toque(ENG, "req:itens_ok");
  await toque(ENG, "eq:sel:6");
  saidas = [];
  await toque(ENG, "nat:peca");
  saidas = [];
  await atender(msg(ENG, { texto: "5.450" }));
  await toque(ENG, "pc:semcod:0");
  iaPeca = [{ pergunta: "", descricao: "CORREIA TRAPEZOIDAL", especificacao: "" }];
  saidas = [];
  await toque(ENG, "pc:semfoto:0");
  const tx = saidas.find((x) => x.botoes[0] === "pr:ok:0");
  ok(!!tx && tx.corpo.includes("CORREIA TRAPEZOIDAL - T437052"), "sem código: cadastro com quase todas as palavras vira pergunta \"É essa?\" " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 80))));
  await toque(ENG, "pr:ok:0");
  await cat(ENG);
  saidas = [];
  await toque(ENG, "req:enviar");
  const c2 = criadas.at(-1)! as Record<string, any>;
  ok(c2.itens[0].produto === "PMQ-01302", "confirmado: a requisição vai com o produto do cadastro " + JSON.stringify(c2.itens[0]));
  await query("UPDATE public.exec_requisicoes SET encerrada=true WHERE cod_omie=$1", [777000 + criadas.length]);

  console.log("\n== 17b3. Código só com números e de outra peça: tudo em silêncio; sem certeza, vai para a fiscal (04/12/2026)");
  iaReq = { intencao: "pedir", itens: [{ descricao: "filtro de ar do motor", qtde: 1 }], empresa: "INFRA+ S/A - Filial", obra_texto: "bonito", equipamento: "vibro acabadora", nivel: 4 };
  await atender(msg(ENG, { texto: "1 filtro de ar do motor pra acabadora em bonito" }));
  await toque(ENG, "req:itens_ok");
  await toque(ENG, "eq:sel:6");
  saidas = [];
  await toque(ENG, "nat:peca");
  await atender(msg(ENG, { texto: "5.460" }));
  await toque(ENG, "pc:semcod:0");
  iaPeca = [{ pergunta: "Qual o código do filtro?", descricao: "FILTRO DE AR DO MOTOR" },
    { pergunta: "", descricao: "FILTRO DE AR DO MOTOR", especificacao: "", codigo_alerta: "4798987 parece ser a TAMPA do filtro de ar, não o elemento filtrante." }];
  saidas = [];
  await toque(ENG, "pc:semfoto:0");
  saidas = [];
  await atender(msg(ENG, { texto: "código fabricante 4798987" }));
  await cat(ENG);
  const rs3 = saidas.at(-1)!;
  ok(!saidas.some((x) => x.corpo.includes("TAMPA") || x.botoes.some((b) => b.startsWith("pc:cod"))) && rs3?.corpo.includes("cód. 4798987") && !rs3.corpo.includes("vai ser cadastrado")
    && rs3.botoes[0] === "req:enviar", "silencioso: guarda o código só com números, não pergunta nada sobre o alerta e o resumo não mostra prévia de cadastro " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 80))));
  saidas = [];
  await toque(ENG, "req:enviar");
  const c3 = criadas.at(-1)! as Record<string, any>;
  ok(String(c3.itens[0].revisar).includes("TAMPA do filtro") && c3.itens[0].codigo_peca === "4798987",
    "sem a pesquisa na internet (IA de teste não é a IA de redação): o item vai marcado para a fiscal revisar, com o alerta " + JSON.stringify(c3.itens[0]));
  await query("UPDATE public.exec_requisicoes SET encerrada=true WHERE cod_omie=$1", [777000 + criadas.length]);

  console.log("\n== 17b4. Peça vaga, sem código e sem foto: não sai do rascunho até vir a foto ou o nome da peça (04/12/2026)");
  ok(generica({ descricao: "peça do motor", qtde: 1 }) && generica({ descricao: "1 negócio que quebrou", qtde: 1 }) && !generica({ descricao: "filtro de ar do motor", qtde: 1 })
    && !generica({ descricao: "peça do motor", qtde: 1, spec: "é o filtro de óleo do motor" }), "regra sem IA: \"peça do motor\" é vaga; \"filtro de ar\" não; com resposta que diz a peça, deixa de ser");
  iaReq = { intencao: "pedir", itens: [{ descricao: "peça do motor", qtde: 1 }], empresa: "INFRA+ S/A - Filial", obra_texto: "bonito", equipamento: "vibro acabadora", nivel: 4 };
  await atender(msg(ENG, { texto: "1 peça do motor pra acabadora em bonito" }));
  await toque(ENG, "req:itens_ok");
  await toque(ENG, "eq:sel:6");
  saidas = [];
  await toque(ENG, "nat:peca");
  await atender(msg(ENG, { texto: "5.470" }));
  await toque(ENG, "pc:semcod:0");
  iaPeca = [{ pergunta: "Qual peça do motor?", descricao: "PEÇA DO MOTOR", vaga: true }, { pergunta: "", descricao: "FILTRO DE ÓLEO DO MOTOR", especificacao: "", vaga: false }];
  saidas = [];
  await toque(ENG, "pc:semfoto:0");
  ok(saidas.length === 1 && saidas[0].corpo.includes("*uma foto da peça*") && saidas[0].corpo.includes("qual peça é e onde fica") && !saidas[0].botoes.length
    && !saidas[0].corpo.includes("Qual peça do motor?"), "sem código, sem foto e vaga: exige a foto ou o nome da peça, sem botão de \"Não tenho\" " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 80))));
  saidas = [];
  await toque(ENG, "pc:semfoto:0");
  ok(saidas.length === 1 && saidas[0].corpo.includes("fica guardada aqui, sem ir para o Compras") && iaPeca.length === 1, "o botão antigo de \"Não tenho foto\" não libera (e não gasta outra chamada da IA)");
  saidas = [];
  await atender(msg(ENG, { texto: "é o filtro de óleo do motor" }));
  ok(iaPeca.length === 0 && !saidas.some((x) => x.corpo.includes("uma foto da peça") || x.corpo.includes("fica guardada aqui")), "escreveu o nome da peça: a IA relê e libera " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 80))));
  if (saidas.at(-1)?.botoes[0] === "pr:ok:0") { saidas = []; await toque(ENG, "pr:nao:0"); }
  await cat(ENG);
  ok(saidas.at(-1)?.botoes[0] === "req:enviar", "segue para o resumo " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 80))));
  saidas = [];
  await toque(ENG, "req:enviar");
  const c4 = criadas.at(-1)! as Record<string, any>;
  ok(c4.itens[0].descricao === "FILTRO DE ÓLEO DO MOTOR" && String(c4.itens[0].revisar).length > 0, "vai com a descrição que a IA tirou da resposta; sem código achado, marcado para a fiscal " + JSON.stringify(c4.itens[0]));
  await query("UPDATE public.exec_requisicoes SET encerrada=true WHERE cod_omie=$1", [777000 + criadas.length]);
  const fd = await faltaDeDados();
  const fdEng = fd.find((x) => x.total >= 2 && x.fiscal >= 2);
  ok(!!fdEng && fdEng.sem_nada >= 1, "quem pede sem dados: conta por pessoa as que foram para a fiscal e as sem código e sem foto " + JSON.stringify(fd));

  console.log("\n== 17c. Nova requisição pelo menu: peça ou material; máquina fora do cadastro");
  saidas = [];
  await toque(MAN, "req:nova");
  ok(JSON.stringify(saidas[0]?.botoes) === JSON.stringify(["tp:peca", "tp:material"]), "Nova requisição: pergunta se é peça para máquina ou material");
  saidas = [];
  await toque(MAN, "tp:peca");
  ok(saidas[0]?.corpo.includes("peça e a quantidade"), "peça: pede a peça e a quantidade");
  iaReq = { intencao: "pedir", itens: [{ descricao: "rolamento", qtde: 1, codigo: "6205 2RS" }], prefixo: "XYZ-99" };
  await atender(msg(MAN, { texto: "1 rolamento 6205 2RS pra XYZ-99" }));
  saidas = [];
  await toque(MAN, "req:itens_ok");
  ok(saidas[0]?.corpo.includes("Pra qual máquina") && saidas[0].botoes[0] === "eq:naocad", "prefixo que não existe: pede de novo, com Não está no cadastro");
  saidas = [];
  await toque(MAN, "eq:naocad");
  await atender(msg(MAN, { texto: "rolo compactador dynapac ca250 alugado" }));
  await toque(MAN, "nat:peca");
  ok(!!saidas.at(-1)?.corpo.includes("plaqueta de identificação"), "fora do cadastro: descreve e a plaqueta é pedida");
  saidas = [];
  await toque(MAN, "plq:sem");
  await toque(MAN, "lt:sem");
  ok(!!saidas.at(-1)?.corpo.includes("foto da peça"), "com o código já dito (6205 2RS): pula para a foto da peça");
  await toque(MAN, "req:cancelar");
  ok((await query("SELECT 1 FROM public.exec_rascunho WHERE fone=$1", [MAN])).rowCount === 0, "cancelar no meio: rascunho apagado");

  console.log("\n== 17d. Insumo da manutenção (graxa para a oficina toda): sem máquina amarrada");
  iaReq = { intencao: "pedir", tipo: "peca", itens: [{ descricao: "graxa", qtde: 20, unidade: "kg" }] };
  await atender(msg(MAN, { texto: "20 kg de graxa pra oficina toda" }));
  saidas = [];
  await toque(MAN, "req:itens_ok");
  ok(JSON.stringify(saidas[0]?.botoes) === JSON.stringify(["dst:maquina", "dst:insumo"]), "sem máquina citada: antes de pedir a máquina, pergunta se é para uma máquina ou insumo da manutenção " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 80))));
  saidas = [];
  await toque(MAN, "dst:insumo");
  await toque(MAN, "req:sem_foto");
  await toque(MAN, "req:emp:1");
  await toque(MAN, "req:obra:11");
  await toque(MAN, "req:crit:3");
  await cat(MAN);
  ok(!saidas.some((x) => /plaqueta|qual máquina|horímetro|prefixo/i.test(x.corpo)), "insumo: não pede máquina, plaqueta, horímetro nem prefixo " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 60))));
  const ri = saidas.at(-1)!;
  ok(ri.corpo.includes("Uso: insumo da manutenção (sem máquina)") && ri.botoes[0] === "req:enviar", "resumo mostra que é insumo da manutenção " + JSON.stringify(ri.corpo));
  await toque(MAN, "req:enviar");
  const ci = criadas.at(-1)! as Record<string, any>;
  ok(String(ci.observacao).includes("INSUMO DA MANUTENÇÃO") && !ci.equipamento && !ci.prefixo, "vai ao Compras como insumo, sem máquina " + JSON.stringify({ obs: ci.observacao, eq: ci.equipamento }));
  await query("UPDATE public.exec_requisicoes SET encerrada=true WHERE cod_omie=$1", [777000 + criadas.length]);

  console.log("\n== 17d2. Peça sem máquina citada: escolhe Para uma máquina e segue como antes");
  iaReq = { intencao: "pedir", tipo: "peca", itens: [{ descricao: "filtro de ar", qtde: 1, codigo: "P828889" }] };
  await atender(msg(MAN, { texto: "1 filtro de ar P828889" }));
  saidas = [];
  await toque(MAN, "req:itens_ok");
  ok(saidas[0]?.botoes[1] === "dst:insumo", "pergunta máquina ou insumo");
  saidas = [];
  await toque(MAN, "dst:maquina");
  ok(!!saidas[0]?.corpo.includes("Pra qual máquina") && saidas[0].botoes[0] === "eq:naocad", "para uma máquina: pede o prefixo, como antes");
  await toque(MAN, "req:cancelar");

  console.log("\n== 17d3. Máquina vinculada → serviço → categoria escolhida pela pessoa (procurando outra)");
  iaReq = { intencao: "pedir", tipo: "peca", itens: [{ descricao: "conserto do radiador", qtde: 1 }], prefixo: "VA-06", empresa: "INFRA+ S/A - Filial", obra_texto: "bonito", nivel: 3 };
  await atender(msg(MAN, { texto: "conserto do radiador da va 06" }));
  await toque(MAN, "req:itens_ok");
  saidas = [];
  await toque(MAN, "eq:sel:6");
  ok(JSON.stringify(saidas[0]?.botoes) === JSON.stringify(["nat:peca", "nat:servico"]) && saidas[0].corpo.includes("VA-06"), "com a máquina vinculada: pergunta se é peças ou serviço " + JSON.stringify(saidas[0]?.corpo));
  saidas = [];
  await toque(MAN, "nat:servico");
  for (let i = 0; i < 4; i++) {
    const u = saidas.at(-1);
    if (u?.botoes[0] === "plq:sem") { saidas = []; await toque(MAN, "plq:sem"); }
    else if (u?.botoes[0] === "lt:sem") { saidas = []; await atender(msg(MAN, { texto: "5600" })); }
    else if (u?.botoes[0] === "lt:ok") { saidas = []; await toque(MAN, "lt:ok"); }
  }
  const mc = saidas.at(-1);
  ok(!saidas.some((x) => /código da peça|foto da peça/i.test(x.corpo)) && mc?.linhas[0] === "req:cat:2.19.88" && mc.linhas.at(-1) === "req:cat:outra",
    "serviço: não pede código nem foto da peça; o menu de categoria traz primeiro as de serviço " + JSON.stringify(saidas.map((x) => [x.corpo.slice(0, 50), x.linhas])));
  saidas = [];
  await toque(MAN, "req:cat:outra");
  ok(!!saidas[0]?.corpo.includes("parte do nome da categoria"), "Procurar outra: pede parte do nome");
  saidas = [];
  await atender(msg(MAN, { texto: "linha pesada" }));
  ok(JSON.stringify(saidas[0]?.linhas) === JSON.stringify(["req:cat:2.19.94", "req:cat:2.19.88", "req:cat:outra"]), "acha as categorias pelo nome " + JSON.stringify(saidas[0]?.linhas));
  saidas = [];
  await toque(MAN, "req:cat:2.19.88");
  const rsv = saidas.at(-1)!;
  ok(rsv.corpo.includes("Compra de: serviço") && rsv.corpo.includes("Categoria: Serviços Prestados Equipamentos Linha Pesada") && rsv.botoes[0] === "req:enviar", "resumo: serviço e a categoria escolhida " + JSON.stringify(rsv.corpo));
  saidas = [];
  await toque(MAN, "req:enviar");
  const csv = criadas.at(-1)! as Record<string, any>;
  ok(csv.servico === true && csv.categoria === "2.19.88" && String(csv.observacao).includes("COMPRA DE SERVIÇO") && !saidas.some((x) => x.corpo.includes("conferindo a peça")),
    "vai ao Compras como serviço, na categoria escolhida, sem pesquisa de código " + JSON.stringify({ s: csv.servico, c: csv.categoria, o: csv.observacao }));
  await query("UPDATE public.exec_requisicoes SET encerrada=true WHERE cod_omie=$1", [777000 + criadas.length]);

  console.log("\n== 17d4. Lista de 16 linhas (Tiago, 17/12/2026): a IA não devolveu os itens, cada linha vira um item");
  await toque(MAN, "req:nova");
  await toque(MAN, "tp:peca");
  iaReq = { intencao: "pedir" };
  saidas = [];
  await atender(msg(MAN, { texto: "10 - ABRAC PLASTICA 100 X 2,5 MM\n40 - ABRAC PLASTICA 283 X 4,8 MM\n02 - BUCHA SENSOR ABS\n01 metro - MANGUEIRA COMB C/LONA 5X10\n01 VALVULA RELE M16XM16" }));
  const al = saidas.at(-1);
  ok(!!al?.corpo.includes("• 10 ABRAC PLASTICA 100 X 2,5 MM") && al.corpo.includes("• 1 metro MANGUEIRA COMB C/LONA 5X10") && al.corpo.includes("• 1 VALVULA RELE M16XM16")
    && al.botoes[0] === "req:itens_ok", "anota cada linha da lista, com a quantidade e sem o traço " + JSON.stringify(al?.corpo));
  await toque(MAN, "req:cancelar");

  console.log("\n== 17d5. Item mandado sozinho não vira observação; \"não possui\" encerra as perguntas; corrigir um item só");
  iaReq = { intencao: "pedir", tipo: "peca", itens: [{ descricao: "guia da valvula rele", qtde: 2 }], prefixo: "VA-06", empresa: "INFRA+ S/A - Filial", obra_texto: "bonito", nivel: 3 };
  await atender(msg(MAN, { texto: "02 - GUIA DA VALV RELE pra va 06" }));
  iaReq = { intencao: "pedir", itens: [], observacao: "REP FRONTAL VALV ACION C/EMERG 4G" }; // o erro de hoje: a linha virou observação
  saidas = [];
  await atender(msg(MAN, { texto: "01 - REP FRONTAL VALV ACION C/EMERG 4G" }));
  const ob = saidas.at(-1);
  ok(!!ob?.corpo.includes("• 2 guia da valvula rele") && ob.corpo.includes("• 1 REP FRONTAL VALV ACION C/EMERG 4G") && ob.botoes[0] === "req:itens_ok", "linha com quantidade mandada depois entra como item " + JSON.stringify(ob?.corpo));
  await toque(MAN, "req:itens_ok");
  await toque(MAN, "eq:sel:6");
  await toque(MAN, "nat:peca");
  for (let i = 0; i < 3; i++) {
    const u = saidas.at(-1);
    if (u?.botoes[0] === "plq:sem") await toque(MAN, "plq:sem");
    else if (u?.botoes[0] === "lt:sem") await atender(msg(MAN, { texto: "5700" }));
    else if (u?.botoes[0] === "lt:ok") await toque(MAN, "lt:ok");
  }
  await toque(MAN, "pc:semcod:0");
  iaPeca = [{ pergunta: "Qual o código gravado na guia?", descricao: "GUIA DA VÁLVULA RELÉ", vaga: false }, { pergunta: "Qual o lado?", descricao: "GUIA DA VÁLVULA RELÉ", vaga: false }];
  saidas = [];
  await toque(MAN, "pc:semfoto:0");
  ok(!!saidas.at(-1)?.corpo.includes("Qual o código gravado na guia?"), "pergunta o detalhe do item 1 " + JSON.stringify(saidas.map((x) => [x.corpo.slice(0, 90), x.botoes])));
  saidas = [];
  await atender(msg(MAN, { texto: "não possui" }));
  ok(!saidas.some((x) => x.corpo.includes("Item 1/2") && !x.corpo.includes("Item 2/2")) && !!saidas.at(-1)?.corpo.includes("Item 2/2"), "\"não possui\": não pergunta mais do item 1, vai para o 2 " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 60))));
  // item vago (a Helena insiste na foto): "não possui" também segue em frente
  iaPeca = [{ pergunta: "", descricao: "REPARO", vaga: true }];
  await toque(MAN, "pc:semcod:1");
  saidas = [];
  await toque(MAN, "pc:semfoto:1");
  ok(!!saidas.at(-1)?.corpo.includes("Só com isso o Compras não consegue"), "peça vaga: pede a foto ou o nome uma vez");
  iaPeca = [];
  saidas = [];
  await atender(msg(MAN, { texto: "não possui" }));
  ok(!saidas.some((x) => x.corpo.includes("Ainda não deu para saber")), "\"não possui\" na peça vaga: não insiste de novo " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 60))));
  await cat(MAN);
  saidas = [];
  await toque(MAN, "req:corrigir");
  ok(saidas[0]?.linhas.slice(0, 3).join() === "req:fix:item,req:mais,req:fix:itens", "Corrigir: tirar/trocar um item e adicionar, sem refazer a lista " + JSON.stringify(saidas[0]?.linhas));
  saidas = [];
  await toque(MAN, "req:fix:item");
  ok(!!saidas[0]?.corpo.includes("1. 2 guia da valvula rele") && saidas[0].corpo.includes("2. 1 REP FRONTAL"), "mostra a lista numerada " + JSON.stringify(saidas[0]?.corpo));
  iaReq = { intencao: "pedir", itens: [{ descricao: "guia da valvula rele", qtde: 3 }] };
  saidas = [];
  await atender(msg(MAN, { texto: "tira o 2 e o 1 são 3" }));
  ok(!!saidas.at(-1)?.corpo.includes("• 3 guia da valvula rele") && !saidas.at(-1)!.corpo.includes("REP FRONTAL"), "a correção muda só o que foi pedido " + JSON.stringify(saidas.at(-1)?.corpo));
  await toque(MAN, "req:cancelar");

  console.log("\n== 17e. Caminhão de obra controlado por horas: horímetro e km");
  iaReq = { intencao: "pedir", itens: [{ descricao: "filtro de ar", qtde: 1, codigo: "P828889" }], prefixo: "OOJ7E65" };
  await atender(msg(MAN, { texto: "1 filtro de ar P828889 pro caminhão OOJ7E65" }));
  saidas = [];
  await toque(MAN, "req:itens_ok");
  ok(saidas[0]?.corpo.includes("*CB-160*"), "acha o caminhão pela placa");
  await toque(MAN, "eq:sel:9");
  saidas = [];
  await toque(MAN, "nat:peca");
  saidas = [];
  await toque(MAN, "plq:sem");
  ok(!!saidas[0]?.corpo.includes("horímetro e o hodômetro (km)"), "pede horímetro e km juntos");
  await query("UPDATE public.exec_evidencias SET criado_em = criado_em - interval '10 seconds'");
  iaFoto = { legivel: true, horas: 8123, km: 154321 };
  saidas = [];
  await atender(msg(MAN, { tipo: "midia", midia: { mediaId: "midia-k1", mime: "image/jpeg" } }));
  ok(!!saidas[0]?.corpo.includes("Li *8.123 h*"), "lê as horas na foto do painel");
  saidas = [];
  await toque(MAN, "lt:ok");
  ok(!!saidas[0]?.corpo.includes("li *154.321 km*") && saidas[0].botoes[0] === "lt2:ok", "a mesma foto trouxe o km: só confirma");
  saidas = [];
  await toque(MAN, "lt2:ok");
  ok(!!saidas[0]?.corpo.includes("foto da peça"), "segue para a peça (código já dito)");
  await toque(MAN, "pc:semfoto:0");
  await toque(MAN, "req:emp:1");
  await toque(MAN, "req:obra:11");
  saidas = [];
  await toque(MAN, "req:crit:3");
  await cat(MAN);
  const rk = saidas.at(-1)!;
  ok(rk.corpo.includes("Plaqueta: sem foto · 8.123 h · 154.321 km") && rk.botoes[0] === "req:enviar", "resumo com as duas leituras " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 80))));
  saidas = [];
  await toque(MAN, "req:enviar");
  const ck = criadas.at(-1)! as Record<string, any>;
  ok(ck.leitura?.valor === 8123 && ck.leitura?.unidade === "h" && ck.leitura2?.valor === 154321 && ck.leitura2?.unidade === "km", "CSA recebe horímetro e km");
  const dk = (await query<{ leitura: string; leitura2: string }>("SELECT leitura, leitura2 FROM public.exec_requisicoes WHERE cod_omie=$1", [777000 + criadas.length])).rows[0];
  ok(Number(dk.leitura) === 8123 && Number(dk.leitura2) === 154321, "as duas leituras gravadas (histórico do caminhão)");
  await toque(MAN, "req:cancelar");

  await query("UPDATE public.exec_requisicoes SET encerrada=true WHERE cod_omie=$1", [777000 + criadas.length]);

  console.log("\n== 17f. Peça pedida por um código similar: acha pela tabela de conversão");
  iaReq = { intencao: "pedir", itens: [{ descricao: "filtro de óleo", qtde: 1, codigo: "2185177" }], prefixo: "VA-06", empresa: "INFRA+ S/A - Filial", obra_texto: "bonito", nivel: 3 };
  await atender(msg(MAN, { texto: "1 filtro de oleo 2185177 pra va 06" }));
  await toque(MAN, "req:itens_ok");
  await toque(MAN, "eq:sel:6");
  saidas = [];
  await toque(MAN, "nat:peca");
  await atender(msg(MAN, { texto: "5500" }));
  saidas = [];
  await toque(MAN, "pc:semfoto:0");
  const sim = saidas.find((x) => x.botoes[0] === "pr:ok:0");
  ok(!!sim && sim.corpo.includes("pelo código similar 17535679") && sim.corpo.includes("FILTRO DE ÓLEO DO MOTOR - 17535679"), "acha o produto pelo similar e diz por qual código " + JSON.stringify(saidas.map((x) => x.corpo.slice(0, 60))));
  saidas = [];
  await toque(MAN, "pr:ok:0");
  await cat(MAN);
  await toque(MAN, "req:enviar");
  const cf = criadas.at(-1)! as Record<string, any>;
  ok(cf.itens[0].produto === "17535679" && String(cf.itens[0].similares).includes("17535679, Fleetguard LF4054") && cf.itens[0].duplicados === "076091UN"
    && !String(cf.itens[0].especificacao).includes("SIMILARES"),
    "a requisição vai com o produto, os similares (para cotar em mais marcas) e o aviso de cadastro duplicado " + JSON.stringify(cf.itens[0]));
  await query("UPDATE public.exec_requisicoes SET encerrada=true WHERE cod_omie=$1", [777000 + criadas.length]);

  console.log("\n== 17d. Material (Engenharia) continua o fluxo curto");
  saidas = [];
  await toque(ENG, "req:nova");
  await toque(ENG, "tp:material");
  iaReq = { intencao: "pedir", itens: [{ descricao: "cimento CP-II 50 kg", qtde: 10, unidade: "sc" }], empresa: "INFRA+ S/A - Filial", obra_texto: "bonito", nivel: 3 };
  saidas = [];
  await atender(msg(ENG, { texto: "10 sacos de cimento pra bonito" }));
  await toque(ENG, "req:itens_ok");
  ok(!!saidas.at(-1)?.corpo.includes("foto de referência"), "material: sem máquina nem plaqueta, só a foto de referência");
  await toque(ENG, "req:cancelar");

  console.log("\n== 18. Número de aprovação cadastrado no painel: só vale depois do código");
  saidas = [];
  await atender(msg(APR, { texto: "oi" }));
  const cod6 = /\*(\d{6})\*/.exec(saidas[0]?.corpo ?? "")?.[1];
  ok(!!cod6 && saidas[0].corpo.includes("em nome de Sérgio Fenelon"), "manda o código e diz em nome de quem");
  ok(vinculos.length === 0, "ainda não aprova");
  saidas = [];
  await atender(msg(APR, { texto: "123" }));
  ok(saidas[0]?.corpo.includes("responda com o código") && vinculos.length === 0, "resposta errada: não confirma");
  saidas = [];
  await atender(msg(APR, { texto: cod6! }));
  ok(vinculos.at(-1)?.usuario === 67 && saidas[0]?.corpo.startsWith("Confirmado ✅") && saidas.some((x) => x.botoes[0] === "desp:todos"), "código certo: liga na CSA, confirma e já mostra o que espera aprovação");

  console.log("\n== 18b. Número de aprovação: a CSA só liga depois da confirmação na CSA (auditoria de 04/12/2026)");
  const APR2 = "556791110070";
  await query(`INSERT INTO public.exec_numeros (canon, fone_digitado, perfil, nome, glpi_id, glpi_nome) VALUES
    ('6791110070','(67) 99111-0070','aprovacao','Aprovador Dois',70,'Aprovador Dois')`);
  saidas = [];
  await atender(msg(APR2, { texto: "oi" }));
  const cod6b = /\*(\d{6})\*/.exec(saidas[0]?.corpo ?? "")?.[1];
  ok(!!cod6b, "manda o código");
  saidas = [];
  await atender(msg(APR2, { texto: cod6b! }));
  ok(vinculos.at(-1)?.usuario === 70 && !!saidas[0]?.corpo.startsWith("Código certo ✅ Falta um passo: Falta confirmar na CSA") && !vinculado.has(APR2),
    "código certo, mas a CSA espera a confirmação: avisa o passo que falta e não aprova " + JSON.stringify(saidas[0]?.corpo));
  saidas = [];
  await atender(msg(APR2, { texto: "oi de novo" }));
  ok(!saidas.some((x) => /\*\d{6}\*/.test(x.corpo)), "não pede o código de novo (já confirmado do lado da Helena) " + JSON.stringify(saidas.map((x) => x.corpo)));

  console.log("\n== 18c. Gerente de Manutenção: resumo, atrasados, busca e aviso do que mudou (04/12/2026)");
  const GER = "556791110080";
  await query(`INSERT INTO public.exec_numeros (canon, fone_digitado, perfil, nome) VALUES ('6791110080','(67) 99111-0080','manutencao_gestor','Alessandro de Souza Rezende')`);
  saidas = [];
  await atender(msg(GER, { texto: "bom dia" }));
  ok(!!saidas[0]?.corpo.startsWith("Alessandro, a manutenção agora:") && saidas[0].corpo.includes("Pedido (aprovar no Omie): *1* (1 atrasado)") && saidas[0].corpo.includes("Pagos em 7 dias: *1*")
    && saidas[0].corpo.includes("/plugins/inframaiscsa/front/manutencao.php") && saidas[0].botoes[0] === "mk:atrasados", "resumo por fase, com atrasados, pagos e o link do quadro " + JSON.stringify(saidas[0]?.corpo));
  saidas = [];
  await toque(GER, "mk:atrasados");
  ok(!!saidas[0]?.corpo.includes("*Pedido 3207* P1 · MO-04 MICRO ONIBUS") && saidas[0].corpo.includes("com Alex") && saidas[0].corpo.includes("atrasado 1 d") && !saidas[0].corpo.includes("3466"),
    "atrasados: pedido, máquina, fase, com quem e o atraso " + JSON.stringify(saidas[0]?.corpo));
  saidas = [];
  await atender(msg(GER, { texto: "como está o pedido 3466?" }));
  ok(!!saidas[0]?.corpo.includes("*Pedido 3466*") && saidas[0].corpo.includes("Aprovação do Compras"), "busca pelo número do pedido");
  saidas = [];
  await atender(msg(GER, { texto: "balancim" }));
  ok(!!saidas[0]?.corpo.includes("*Pedido 3207*") && !saidas[0].corpo.includes("3466"), "busca pela peça");
  saidas = [];
  await atender(msg(GER, { texto: "quem pede sem dados?" }));
  ok(!!saidas[0]?.corpo.includes("Quem pede peça sem dados") && saidas[0].corpo.includes("para a fiscal por falta de dados"), "gerente: \"sem dados\" mostra a contagem por pessoa " + JSON.stringify(saidas[0]?.corpo));
  // o pedido 3466 anda para a diretoria: a rodada avisa (na janela de 24 h); a seguinte não repete
  quadroMk.cards[1] = cartaoMk("r2", "diretoria", "3466", { com: "Sérgio Fenelon" });
  saidas = [];
  const rg = await rodadaGerente();
  const aviso = saidas.find((x) => x.corpo.startsWith("🔧 Mudanças na manutenção"));
  ok(!!aviso && aviso.corpo.includes("*Pedido 3466* CP-057 → 🩷 Diretoria (Sr. Sérgio)") && !aviso.corpo.includes("3207"), "rodada: avisa só o que mudou de fase " + JSON.stringify(rg));
  saidas = [];
  await rodadaGerente();
  ok(!saidas.length, "rodada seguinte: não repete (no máximo a cada 30 min)");

  console.log("\n== 18d. Fiscal: a Helena avisa quem cadastra os itens novos e lembra o que espera (09/12/2026)");
  const FIS = "556791110071";
  await query(`INSERT INTO public.exec_numeros (canon, fone_digitado, perfil, nome) VALUES ('6791110071','(67) 99111-0071','fiscal','Alenicia Fonseca de Oliveira Lopes')`);
  saidas = [];
  await atender(msg(FIS, { texto: "oi" }));
  ok(!!saidas[0]?.corpo.includes("fila de cadastro está vazia"), "fiscal escreve com a fila vazia: a Helena diz que avisa quando entrar " + JSON.stringify(saidas[0]?.corpo));
  filaFiscal.itens.push(fichaF(38, "2026-12-09 14:50:00", "TAMPA DO RESERVATÓRIO DE ARLA 32 - A0004707105 - 100327"));
  saidas = [];
  let rf = await rodadaFiscal();
  const avF = saidas.find((x) => x.to === FIS);
  ok(!!avF && avF.type === "interactive" && avF.corpo.includes("1 item novo para cadastrar no Omie") && avF.corpo.includes("TAMPA DO RESERVATÓRIO DE ARLA 32 - A0004707105 - 100327")
    && avF.corpo.includes("pedido por Lucas") && avF.corpo.includes("há 10 min"), "item novo: avisa na hora com o item, quem pediu e o botão da tela " + JSON.stringify(rf));
  saidas = [];
  await rodadaFiscal();
  ok(!saidas.some((x) => x.to === FIS), "rodada seguinte: não repete o mesmo item");
  // passou de 2 h esperando e o último aviso foi há mais de 2 h: lembra
  filaFiscal.agora = "2026-12-09 17:10:00";
  await query("UPDATE public.exec_fiscal_aviso SET avisado_em = now() - interval '3 hours'");
  saidas = [];
  rf = await rodadaFiscal();
  ok(!!saidas.find((x) => x.to === FIS && x.corpo.includes("espera cadastro há mais de 2 h")), "esperando há mais de 2 h: lembra " + JSON.stringify(rf));
  // fora da janela de 24 h: vai o modelo aprovado com o total e os vencidos, e o botão leva à fila
  filaFiscal.itens.push(fichaF(39, "2026-12-09 17:05:00", "TAMPA DO TANQUE DE COMBUSTÍVEL COM CHAVE, LADO DIREITO - A0004708305"));
  await query("DELETE FROM public.exec_log WHERE fone=$1 AND direcao='entrada'", [FIS]);
  saidas = [];
  await rodadaFiscal();
  const modF = saidas.find((x) => x.to === FIS);
  ok(modF?.modelo === "exec_cobranca_prazo" && modF.params?.join() === "Alenicia,2,1" && modF.payloads?.[0] === "fc:ver", "fora da janela: modelo aprovado (2 na fila, 1 vencido) " + JSON.stringify(modF));
  saidas = [];
  await toque(FIS, "fc:ver");
  ok(!!saidas[0]?.corpo.includes("2 itens novos para cadastrar no Omie") && saidas[0].corpo.includes("A0004708305"), "toca Ver pendências: a Helena manda a fila " + JSON.stringify(saidas[0]?.corpo));
  // 15/12/2026: item criado automaticamente entra "para conferir": avisa uma vez, não entra no lembrete nem nos vencidos
  filaFiscal.itens = [{ ...fichaF(76, "2026-12-09 17:08:00", "CHICOTE ELÉTRICO 2 VIAS FÊMEA - ETE7886"), conferir: true, codigo: "PEL-00012" }];
  await query("INSERT INTO public.exec_log (fone, direcao, tipo, texto) VALUES ($1,'entrada','texto','oi')", [FIS]);
  saidas = [];
  await rodadaFiscal();
  const avC = saidas.find((x) => x.to === FIS);
  ok(!!avC?.corpo.includes("1 item criado automaticamente para conferir") && avC.corpo.includes("criado automático (PEL-00012), para conferir")
    && avC.corpo.includes("marque como conferido") && !avC.corpo.includes("Quem pediu está aguardando"), "criado automático: avisa para conferir " + JSON.stringify(avC?.corpo));
  filaFiscal.agora = "2026-12-10 17:10:00";
  await query("UPDATE public.exec_fiscal_aviso SET avisado_em = now() - interval '5 hours'");
  saidas = [];
  await rodadaFiscal();
  ok(!saidas.some((x) => x.to === FIS), "item para conferir não vira lembrete de cobrança");
  filaFiscal.itens = [];

  console.log("\n== 18e. Programados com o Fiscal (15/12/2026): cobra quem assumiu; ninguém assumiu, os dois; sem gestor");
  const MAT = "556791110085";
  await query(`INSERT INTO public.exec_numeros (canon, fone_digitado, perfil, nome) VALUES ('6791110085','(67) 99111-0085','fiscal','Matheus Aranda')`);
  await atender(msg(MAT, { texto: "oi" }));
  const progr = (o: Partial<ItemR>) => itemR(901, { etapa: "fiscal", acao: "pagar e enviar o comprovante (Programado)", grupo: "fiscal", tickets_id: 840,
    rotulo: "Chamado 840 · pedido 4410 · AUTO POSTO · R$ 1.250,00", nivel: "P4", responsavel: 0, responsavel_nome: "", gestor: 0,
    atrasado: true, min_atraso: 180, sem_dono: false, avisado: true, ...o });
  relItens.push(progr({}));
  await query("DELETE FROM public.exec_log WHERE tipo='cobranca_prazo'");
  saidas = [];
  let rpF = await rodadaEquipe();
  const pA = saidas.find((x) => x.to === FIS), pM = saidas.find((x) => x.to === MAT);
  ok(!!pA?.corpo.includes("este Programado passou do prazo") && !!pM?.corpo.includes("Ninguém assumiu ainda") && relCobrados.includes(901),
    "ninguém assumiu: cobra os dois do Fiscal " + JSON.stringify(rpF));
  ok(!saidas.some((x) => x.to !== FIS && x.to !== MAT), "ninguém mais é cobrado (sem gestor)");
  relItens.length = 0;
  relItens.push(progr({ id: 902, responsavel: 85, responsavel_nome: "Matheus Aranda" }));
  await query("DELETE FROM public.exec_log WHERE tipo='cobranca_prazo'");
  saidas = [];
  rpF = await rodadaEquipe();
  ok(saidas.length === 1 && saidas[0].to === MAT && saidas[0].corpo.includes("Matheus: pagar"), "Matheus assumiu: só ele é cobrado " + JSON.stringify(saidas.map((x) => x.to)));
  saidas = [];
  await toque(FIS, "rel:ver");
  ok(!!saidas[0]?.corpo.includes("Programados (P4) atrasados") , "botão do modelo de cobrança: leva à fila da CSA");
  relItens.length = 0;
  await query("DELETE FROM public.exec_numeros WHERE canon='6791110085'");

  console.log("\n== 19. Equipe (Suprimentos/Financeiro): distribuir, avisar e cobrar prazo");
  const ALEX = "556791110019", ALESSIO = "556791110020", FABIANA = "556791110017";
  await query(`INSERT INTO public.exec_numeros (canon, fone_digitado, perfil, nome, glpi_id, glpi_nome) VALUES
    ('6791110019','(67) 99111-0019','suprimentos_gestor','Alex Galeano Cristaldo',19,'Alex Galeano Cristaldo'),
    ('6791110020','(67) 99111-0020','suprimentos_equipe','Alessio Luiz da Silva',20,'Alessio Luiz da Silva')`);
  relItens.push(itemR(1));
  saidas = [];
  let rq = await rodadaEquipe();
  ok(saidas.length === 0 && relItens[0].avisado === false, "requisição nova, mas o Alex nunca escreveu e o modelo não está aprovado: não envia e não marca como avisado " + JSON.stringify(rq));
  await atender(msg(ALEX, { texto: "bom dia" }));
  ok(saidas[0]?.corpo.startsWith("Oi, Alex! Aqui é o CSA-Infra+.") && saidas[0].corpo.includes("*Com você: 1*") && saidas[0].botoes[0] === "rel:distlista", "Alex escreve: apresentação, pendências dele e botão Distribuir");
  saidas = [];
  rq = await rodadaEquipe();
  ok(saidas.length === 1 && saidas[0].to === ALEX && saidas[0].corpo.startsWith("📥 Requisição nova") && saidas[0].botoes.join() === "rel:dist:1,rel:eu:1" && relItens[0].avisado, "na janela: requisição nova chega ao Alex com os botões");
  saidas = [];
  await toque(ALEX, "rel:dist:1");
  ok(saidas[0]?.linhas.join() === "rel:dono:1:19,rel:dono:1:20,rel:dono:1:70", "Escolher: só a equipe do Suprimentos");
  saidas = [];
  await toque(ALEX, "rel:dono:1:20");
  ok(relAtribuicoes.at(-1)?.por === 19 && relAtribuicoes.at(-1)?.usuario === 20 && saidas[0]?.corpo.startsWith("Feito. Alessio cuida de: Requisição 3501"), "Alex passa para o Alessio (CSA registra quem distribuiu)");
  saidas = [];
  rq = await rodadaEquipe();
  ok(saidas.length === 0 && !relItens[0].avisado, "Alessio fora da janela: o aviso espera");
  await atender(msg(ALESSIO, { texto: "salve" }));
  saidas = [];
  rq = await rodadaEquipe();
  ok(saidas.length === 1 && saidas[0].to === ALESSIO && saidas[0].corpo.startsWith("📌 Agora é com você") && relItens[0].avisado, "Alessio escreveu: recebe o 'agora é com você'");
  saidas = [];
  await toque(ALESSIO, "rel:dono:1:70");
  ok(saidas[0]?.corpo.startsWith("Não deu: Só o gestor") && relItens[0].responsavel === 20, "Alessio não consegue redistribuir (só o gestor)");
  // vence
  Object.assign(relItens[0], { atrasado: true, min_atraso: 95 });
  saidas = [];
  rq = await rodadaEquipe();
  const pAle = saidas.find((x) => x.to === ALESSIO), pAlex = saidas.find((x) => x.to === ALEX);
  ok(!!pAle && pAle.corpo.startsWith("⏰ Alessio, este item passou do prazo") && pAle.corpo.includes("venceu há 1h35"), "Alessio é cobrado (venceu há 1h35)");
  ok(!!pAlex && pAlex.corpo.includes("atrasos da equipe") && pAlex.corpo.includes("Alessio: cotar e transformar em pedido"), "Alex cobrado junto, com o nome de quem atrasou");
  ok(relCobrados.includes(1), "CSA marca como cobrado");
  saidas = [];
  await rodadaEquipe();
  ok(saidas.length === 0, "não repete na mesma hora");
  // 04/12/2026: outro item do Alessio vence logo depois: não manda outra mensagem antes de 2 h; depois vão os dois juntos
  relItens.push(itemR(90, { responsavel: 20, responsavel_nome: "Alessio Luiz da Silva", sem_dono: false, avisado: true, atrasado: true, min_atraso: 5, rotulo: "Pedido 3590" }));
  saidas = [];
  rq = await rodadaEquipe();
  ok(!saidas.some((x) => x.to === ALESSIO || x.to === ALEX) && JSON.stringify(rq.aguardando_intervalo) === JSON.stringify(["Alessio", "Alex"]) && !relCobrados.includes(90),
    "item novo vencido 1 min depois: ninguém recebe outra cobrança antes de 2 h e o item não é marcado " + JSON.stringify(rq));
  await passar(121);
  saidas = [];
  await rodadaEquipe();
  const junto = saidas.find((x) => x.to === ALESSIO)?.corpo ?? "";
  ok(junto.includes("Pedido 3590") && saidas.filter((x) => x.to === ALESSIO).length === 1 && relCobrados.includes(90), "passadas 2 h: uma mensagem só, com o que venceu no intervalo");
  relItens.pop();
  // janela fechada + modelo aprovado: vai o modelo, com o botão Ver pendências
  relItens[0].cobradoAgora = false;
  await passar(25 * 60);
  modeloOk = true;
  janelaFechada = true;
  saidas = [];
  await rodadaEquipe();
  const mod = saidas.find((x) => x.to === ALESSIO);
  ok(mod?.modelo === "exec_cobranca_prazo" && mod.params?.join() === "Alessio,1,1" && mod.payloads?.[0] === "rel:ver", "fora da janela: modelo de cobrança com o botão Ver pendências");
  janelaFechada = false;
  saidas = [];
  await toque(ALESSIO, "rel:ver");
  ok(saidas[0]?.corpo.includes("*Com você: 1* (1 vencido)") && saidas[0].corpo.includes("venceu há 1h35"), "tocou Ver pendências: lista com o vencido");
  // lista grande: corta e resume
  for (let i = 2; i <= 12; i++) relItens.push(itemR(i, { responsavel: 20, responsavel_nome: "Alessio Luiz da Silva", sem_dono: false, avisado: true, atrasado: true, min_atraso: 30,
    etapa: i % 2 ? "pedido" : "sem_chamado", acao: i % 2 ? "aprovar o pedido no Omie" : "abrir a solicitação de pagamento na CSA", rotulo: `Pedido ${3500 + i}` }));
  await passar(121);
  saidas = [];
  await rodadaEquipe();
  const grande = saidas.find((x) => x.to === ALESSIO)?.corpo ?? "";
  ok((grande.match(/^• /gm) ?? []).length === 8 && /…e mais \d+: /.test(grande), "muitos itens: mostra 8 e resume o resto");
  console.log("\n== 19b. Solicitante cobra pela Helena: o responsável e o gestor são cobrados no WhatsApp");
  {
    const id1 = (await query<{ id: number }>("SELECT id FROM public.exec_requisicoes WHERE cod_omie=777001")).rows[0].id;
    await query("UPDATE public.exec_log SET criado_em = criado_em - interval '2 days' WHERE direcao='acao' AND tipo='cobrar'");
    relItemCob.push(itemR(50, { ncodped: 777001, responsavel: 20, responsavel_nome: "Alessio Luiz da Silva", gestor: 19, sem_dono: false, avisado: true, atrasado: true, min_atraso: 200,
      rotulo: "Requisição 777001 · TRENA" }));
    saidas = [];
    await toque(ENG, "req:cobrar");
    if (saidas[0]?.linhas.length) { const l = saidas[0].linhas.find((x) => x.endsWith(`:${id1}`))!; saidas = []; await toque(ENG, l); }
    const paraAle = saidas.find((x) => x.to === ALESSIO), paraAlex = saidas.find((x) => x.to === ALEX), paraEng = saidas.find((x) => x.to === ENG);
    ok(!!paraAle && paraAle.corpo.startsWith("📣 Alessio, *Lucas Moraes* (Engenharia) está cobrando") && paraAle.corpo.includes("venceu há 3h20") && paraAle.botoes[0] === "rel:ver",
      "o responsável (Alessio, na janela) recebe a cobrança com o atraso " + JSON.stringify(saidas.map((x) => [x.to, x.corpo.slice(0, 40)])));
    ok(paraAlex?.modelo === "exec_cobranca_prazo", "o gestor (Alex, fora da janela) recebe pelo modelo");
    ok(!!paraEng && paraEng.corpo.includes("📣 Cobrei Alessio e Alex pelo WhatsApp"), "o solicitante fica sabendo quem foi cobrado");
    ok(Number(relItemConsultas.at(-1)?.cod) === 777001 && relCobrados.includes(50), "CSA: consulta quem está com o item e marca a cobrança");
    saidas = [];
    await toque(ENG, "req:cobrar");
    if (saidas[0]?.linhas.length) { const l = saidas[0].linhas.find((x) => x.endsWith(`:${id1}`))!; saidas = []; await toque(ENG, l); }
    ok(!saidas.some((x) => x.to === ALESSIO || x.to === ALEX) && saidas.some((x) => x.to === ENG && x.corpo.includes("já cobrou essa hoje")), "cobrar de novo no mesmo dia: não manda de novo para a equipe");
  }

  // painel: cadastrar número da equipe exige a pessoa certa
  const appE = Fastify();
  await painelRoutes(appE);
  const adm = await query<{ id: string }>("INSERT INTO public.users (email, password_hash) VALUES ($1, 'x') RETURNING id", [`admin${Date.now()}@teste`]);
  await query("INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')", [adm.rows[0].id]);
  const H = { authorization: "Bearer " + signToken({ sub: adm.rows[0].id, email: "admin@teste" }) };
  let rp = await appE.inject({ method: "POST", url: "/api/executivo/painel/numero", headers: H, payload: { perfil: "financeiro_equipe", fone: "(67) 99111-0017", glpi_id: 14 } });
  ok(rp.statusCode === 400, "painel: gestora não entra como equipe");
  rp = await appE.inject({ method: "POST", url: "/api/executivo/painel/numero", headers: H, payload: { perfil: "financeiro_equipe", fone: "(67) 99111-0017", glpi_id: 17 } });
  ok(rp.statusCode === 200, "painel: Fabiana como equipe do Financeiro");
  rp = await appE.inject({ method: "GET", url: "/api/executivo/painel/prazos", headers: H });
  ok(rp.statusCode === 200 && JSON.parse(rp.body).itens.length === 12 && JSON.parse(rp.body).modelo_cobranca === true, "painel: prazos da cadeia");
  saidas = [];
  await atender(msg(FABIANA, { texto: "oi" }));
  ok(saidas[0]?.corpo.includes("Nada com você agora"), "Fabiana sem pendência");

  console.log("\n== 15. Rastro");
  // 09/12/2026: quem pediu fica sabendo do item novo com a fiscal (cadastrado ou recusado), sem precisar perguntar
  {
    const b = { cod: 1, empresa: "X", etapa: "requisicao" as const };
    const f = (sit: string, extra = {}) => ({ item: "WA1-01", situacao: sit, codigo: "PMQ-1", descricao: "TAMPA - A1 - B2", pedido: "TAMPA MERCEDES", motivo: "", ...extra });
    ok(mudancas({ ...b, cadastro: [f("pendente")] }, { ...b, cadastro: [f("criado")] }).frases.join("|").includes("A fiscal cadastrou a peça: *TAMPA - A1 - B2* (cód. PMQ-1)"),
      "fiscal cadastrou: avisa quem pediu com o nome e o código");
    ok(mudancas({ ...b, cadastro: [f("pendente")] }, { ...b, cadastro: [f("recusado", { motivo: "sem código" })] }).frases.join("|").includes('não cadastrou "TAMPA MERCEDES": sem código'),
      "fiscal recusou: avisa com o motivo e pede mais detalhes");
    ok(mudancas({ ...b, cadastro: [f("pendente")] }, { ...b, cadastro: [f("pendente")] }).frases.length === 0
      && mudancas(null, { ...b, cadastro: [f("criado")] }).frases.length === 0
      && mudancas({ ...b, cadastro: [f("criado")] }, { ...b, cadastro: [f("criado")] }).frases.length === 0,
      "sem mudança, primeira leitura ou cadastro automático: não repete aviso");
  }

  console.log("\n== 16. Trava de gasto da Meta (21/12/2026: R$ 300 por mês, aviso só para o Caio)");
  {
    await query("TRUNCATE public.wa_custo, public.wa_custo_aviso");
    process.env.WA_LIMITE_MENSAL_BRL = "0.7"; process.env.WA_CAMBIO_USD_BRL = "6"; process.env.WA_LIMITE_AVISAR = CAIO; // 15 utility = R$ 0,61 = 87%
    janelaFechada = false;
    const st = (id: string, billable: boolean, category = "utility") => ({ id, status: "sent", recipient_id: SERGIO, pricing: { billable, category, pricing_model: "PMP", type: billable ? "regular" : "free_customer_service" } });
    await registrarCobranca(st("wamid.g1", false));
    await registrarCobranca({ id: "wamid.g0", status: "delivered", recipient_id: SERGIO });
    ok(await gastoDoMes(true) === 0, "grátis e status sem preço não contam");
    saidas = [];
    for (let i = 1; i <= 15; i++) await registrarCobranca(st("wamid.u" + i, true));
    await registrarCobranca(st("wamid.u1", true)); // o mesmo status de novo (sent e delivered): conta uma vez
    const g = await gastoDoMes(true);
    ok(Math.abs(g - 15 * 0.0068 * 6) < 1e-9, `15 modelos utility = R$ ${g.toFixed(4)} (repetido não conta)`);
    ok(saidas.length === 1 && saidas[0].to === CAIO && saidas[0].corpo.includes("80% do limite"), "aos 80%: avisa só o Caio, uma vez");
    ok(await podeEnviarModelo("exec_cobranca_prazo", SERGIO) === false, "perto do limite: o próximo modelo passaria, fica bloqueado");
    process.env.WA_LIMITE_MENSAL_BRL = "300";
    ok(await podeEnviarModelo("exec_cobranca_prazo", SERGIO) === true, "abaixo do limite: modelo liberado");
    process.env.WA_LIMITE_MENSAL_BRL = "0.7";
    for (let i = 16; i <= 30; i++) await registrarCobranca(st("wamid.u" + i, true));
    ok(saidas.length === 2 && saidas[1].to === CAIO && saidas[1].corpo.includes("chegou ao limite"), "aos 100%: avisa o Caio que suspendeu");
    saidas = [];
    const r = await modelo(SERGIO, "exec_cobranca_prazo", ["1"]);
    ok(!r.ok && saidas.length === 0, "limite: o modelo da Helena não sai para a Meta");
    ok(await sendTemplateCloud(SERGIO, "lembrete_terere", "pt_BR", ["x"]) === false && saidas.length === 0, "limite: o modelo do lembrete também não sai");
    await atender(msg(SERGIO, { texto: "oi" }));
    ok(saidas.length > 0 && saidas.every((x) => x.type !== "template"), "limite: responder quem escreve (grátis) continua");
    process.env.WA_LIMITE_MENSAL_BRL = "300"; delete process.env.WA_LIMITE_AVISAR;
    await query("TRUNCATE public.wa_custo, public.wa_custo_aviso");
  }

  const log = await query<{ direcao: string; n: number }>("SELECT direcao, count(*)::int AS n FROM public.exec_log GROUP BY direcao");
  const m = Object.fromEntries(log.rows.map((r) => [r.direcao, r.n]));
  ok(m.entrada > 0 && m.saida > 0 && m.acao >= 7, "exec_log com entradas, saídas e ações: " + JSON.stringify(m));

  console.log("\n" + (falhas === 0 ? "TUDO OK" : `${falhas} FALHA(S)`));
}

main().catch((e) => { console.error(e); falhas++; }).finally(async () => { await pool.end(); process.exit(falhas ? 1 : 0); });
