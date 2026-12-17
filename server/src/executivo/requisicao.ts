// Requisições pelo WhatsApp (Inframais Executivo, 30/11/2026): Engenharia e Manutenção pedem material à Helena.
//
// Conversa: a pessoa escreve do jeito dela ("preciso de 2 filtros de óleo pra MN-08 da obra de Bonito, urgente") e manda fotos;
// a IA extrai o que der (itens, empresa, obra, equipamento, criticidade) e a Helena pergunta só o que faltar, com menus nativos.
// No fim, um resumo com [Enviar ao Compras] [Corrigir] [Cancelar]. Enviado: a requisição entra no Omie na hora (CSA).
//
// Acompanhamento (rodada a cada minuto): requisição → pedido de compra (mesmo código no Omie) → chamado da CSA → aprovações →
// Financeiro → pago, com o comprovante entregue no WhatsApp. Uma mensagem por mudança; silêncio das 22h às 6h30.

import { query } from "../db";
import { logSystem } from "../lib/syslog";
import { logger } from "../logger";
import { downloadCloudMedia } from "../whatsapp/cloud";
import { csa, csaComprovante, type Obra, type Situacao } from "./csa";
import { botoes, documento, menu, modelo, registrar, texto } from "./envio";
import { guardarFotos, linkGaleria, novoToken } from "./fotos";
import { arquivar, gravarFicha } from "./banco";
import { dizer, escrever, GLOSSARIO_OBRA, PERSONA_OBRA, variar } from "./estilo";
import { atenderRecebimento, iniciarRecebimento, lembrarInstalacao, usarAnexador } from "./recebimento";
import { atenderAcompanhamento, enviarNotas, escolher, usarAnexadorInfo } from "./acompanhar";
import { arquivosDaRequisicao, arquivosSoltos, descartarSoltas, guardarArquivo, ligarARequisicao } from "./evidencias";
import { perguntar } from "./ia";
import { PERFIS, type Numero } from "./numeros";
import { apagarRascunho, fotosSoltas, gravarRascunho, lerRascunho, vazio, type Item, type Rascunho } from "./rascunho";
import * as peca from "./peca";

const FUSO = "America/Campo_Grande";
const NIVEIS: Record<number, { nome: string; desc: string }> = {
  5: { nome: "P1 Crítico", desc: "Equipamento parado, aplicação imediata" },
  4: { nome: "P2 Emergencial", desc: "Corretiva, resolver em até 1 dia" },
  3: { nome: "P3 Prioritário", desc: "Precisa nesta semana" },
  2: { nome: "P4 Programado", desc: "Preventiva ou para programar" },
};

export interface Midia { bytes?: Buffer; mediaId?: string; mime: string; nome?: string; legenda?: string }

const horaLocal = () => new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
const horarioComercial = () => { const h = horaLocal(); return h >= "06:30" && h < "22:00"; };
const primeiro = (n: { nome: string }) => n.nome.split(/\s+/)[0];
const reais = (v: number | null | undefined) => (v === null || v === undefined ? "valor a definir" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/\s/g, " "));
const obraCurta = (o: string) => o.replace(/^[\d.]+\s*-\s*/, "").replace(/^CT\s*[\d/]+\s*-\s*/i, "").trim();
const qt = (q: number) => (Number.isInteger(q) ? String(q) : q.toLocaleString("pt-BR"));
const itensTexto = (it: Item[]) => it.map((i) => `• ${qt(i.qtde)}${i.unidade ? " " + i.unidade : ""} ${i.descricao}`).join("\n");
const resumoCurto = (it: Item[]) => (it.length === 1 ? `${qt(it[0].qtde)} ${it[0].descricao}` : `${it.length} itens (${it[0].descricao}…)`).slice(0, 80);

let cacheEmpresas: { em: number; lista: string[] } | null = null;
async function empresas(): Promise<string[]> {
  if (cacheEmpresas && Date.now() - cacheEmpresas.em < 30 * 60_000) return cacheEmpresas.lista;
  const r = await csa.empresas();
  if (!r.ok) return cacheEmpresas?.lista ?? [];
  cacheEmpresas = { em: Date.now(), lista: r.dados.empresas.map((e) => e.nome) };
  return cacheEmpresas.lista;
}

// ---------------------------------------------------------------- IA: entender o pedido

const EXTRAIR = `Você ajuda o CSA-Infra+, atendimento do Compras do Grupo Inframais, a montar uma REQUISIÇÃO DE COMPRA a partir do que um funcionário de obra escreve no WhatsApp.
Devolva SOMENTE pela ferramenta. Regras:
- itens: a lista COMPLETA de materiais depois desta mensagem (junte com os itens que já estavam, aplicando correções como "troca", "tira", "muda para 4").
  "O 3", "item 5": número do item na ordem de "Já anotado", contando de 1. Item que ele não mudou: devolva com a descricao EXATAMENTE igual à de "Já anotado".
  Toda linha que começa com quantidade ("01 - REP VALV", "2 filtro") é um ITEM, nunca observação.
  Cada item: descricao (clara, com medida/modelo/marca se ele disse), qtde (número; se não disse, 1), unidade (un, pç, m, kg, l, cx, rolo, par, jogo, sc...; se não disse, deixe vazio).
- empresa: só se ele citar claramente uma das empresas da lista (devolva o nome exato da lista).
- obra_texto: o que ele disse sobre a obra/local (cidade, rodovia, contrato), se disse.
- equipamento e prefixo: máquina/veículo (ex.: "motoniveladora", prefixo "MN-08"; "patrol" é motoniveladora), se disse. Placa de veículo também vai em prefixo.
- tipo: "peca" se é peça, componente, filtro, óleo ou pneu PARA UMA MÁQUINA OU VEÍCULO (manutenção de equipamento); "material" se é material de obra,
  ferramenta, EPI, escritório, alojamento ou outro. Na dúvida e citou máquina, "peca".
- em cada item, codigo (o código da peça/do fabricante, se ele disse, ex.: "PSL 558", "8PK1275") e marca, se disse.
- nivel: 5 se parado/urgente/imediato/crítico; 4 se corretiva/emergencial; 3 se para esta semana; 2 se preventiva/programado; vazio se não disse.
- observacao: outra informação útil para o comprador que ELE DISSE (prazo, local de entrega, fornecedor sugerido, o que aconteceu). Use as palavras dele; não acrescente nada (ex.: não escreva "máquina parada" se ele não disse). Vazio se não houver.
- intencao: "pedir" (está pedindo ou corrigindo material), "status" (quer saber como estão as requisições dele), "cancelar" (desistiu ou quer cancelar uma requisição),
  "chegou" (avisa que a peça/material chegou ou foi instalado), "cobrar" (reclama da demora ou quer cobrar o Compras: "cadê", "tá demorando", "e aí, novidade?"),
  "saudacao" (só cumprimentou ou puxou conversa), "outro".
- Quem escreve é gente de obra e de oficina: gíria, abreviação, erro de digitação e brincadeira são normais ("aoba", "salve", "fala tu", "bão?", "blz",
  "manda aí 2 daquele", "o trem chegou", "a bagaça já tá aqui", "esquece aquele pedido"). Entenda pelo sentido, não pela palavra.
  Cumprimento ou conversa sem material = "saudacao". Só é "pedir" se houver material de verdade.
- pergunta: se algum item estiver vago demais para o comprador cotar (falta medida, tamanho, modelo, especificação, marca ou aplicação), UMA pergunta curta e objetiva cobrindo os itens vagos (ex.: "A trena é de quantos metros?"). Se dá para cotar, vazio. Não pergunte sobre empresa, obra ou urgência.
Nunca invente material, quantidade, obra ou máquina.

${GLOSSARIO_OBRA}`;

const FERRAMENTA = {
  type: "object",
  properties: {
    itens: { type: "array", items: { type: "object", properties: { descricao: { type: "string" }, qtde: { type: "number" }, unidade: { type: "string" }, codigo: { type: "string" }, marca: { type: "string" } }, required: ["descricao", "qtde"] } },
    tipo: { type: "string", enum: ["peca", "material"] },
    empresa: { type: "string" }, obra_texto: { type: "string" }, equipamento: { type: "string" }, prefixo: { type: "string" },
    nivel: { type: "integer" }, observacao: { type: "string" }, intencao: { type: "string", enum: ["pedir", "status", "cancelar", "chegou", "cobrar", "saudacao", "outro"] },
    pergunta: { type: "string" },
  },
  required: ["intencao"],
};

interface Extraido { tipo?: "peca" | "material"; itens?: Item[]; empresa?: string; obra_texto?: string; equipamento?: string; prefixo?: string; nivel?: number; observacao?: string; intencao?: string; pergunta?: string }

async function extrair(r: Rascunho, msg: string, perfil: string): Promise<Extraido | null> {
  const lista = await empresas();
  const contexto = `Perfil: ${perfil}. Empresas: ${JSON.stringify(lista)}.\nJá anotado: ${JSON.stringify({ itens: r.itens.map((i) => ({ descricao: i.descricao, qtde: i.qtde, unidade: i.unidade, codigo: i.codigo, marca: i.marca })), empresa: r.empresa, obra: r.obra?.nome ?? r.obra_texto, equipamento: r.equipamento, prefixo: r.prefixo, nivel: r.nivel })}\nMensagem: ${msg}`;
  const out = await perguntar(EXTRAIR, contexto, true, { nome: "requisicao", descricao: "Dados da requisição", schema: FERRAMENTA });
  return (out?.dados as Extraido | undefined) ?? null;
}

/** Lista escrita uma por linha, com a quantidade na frente ("10 - ABRAC PLASTICA", "02 BUCHA"): 2 ou mais linhas assim. */
/** Mensagem que é só lista: toda linha começa com quantidade e tem nome ("01 - REP VALV RELE", "2 filtro de ar", "01 metro - MANGUEIRA"). */
const LINHA_ITEM = /^\s*[-•*]?\s*\d+(?:[.,]\d+)?\s*(?:x\s*)?(?:[-–:]\s*)?\S*\s*[-–:]?\s*\p{L}{2,}/u;
const listaPura = (msg: string) => { const l = msg.split(/\n/).map((x) => x.trim()).filter(Boolean); return l.length > 0 && l.length <= 40 && l.every((x) => LINHA_ITEM.test(x) && /^\s*[-•*]?\s*\d+(?:[.,]\d+)?(\s|-|–|x)/i.test(x)); };
const pareceLista = (msg: string) => msg.split(/\n/).filter((l) => /^\s*[-•*]?\s*\d+(?:[.,]\d+)?\s*\S/.test(l)).length >= 2;

/** Sem IA: cada linha "2 filtro de óleo" vira um item. */
function itensSemIa(msg: string): Item[] {
  return msg.split(/\n|;/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = /^(\d+(?:[.,]\d+)?)\s*(?:x\s+)?(un|und|unid|pç|pc|pcs|peças?|m|mt|metros?|kg|l|lt|litros?|cx|caixas?|rolos?|pares?|jogos?|sc|sacos?)?\.?\s*[-–:]?\s+(?:de\s+)?(.+)$/i.exec(l.replace(/^[-•*]\s*/, ""));
    return m ? { qtde: Number(m[1].replace(",", ".")), unidade: m[2]?.toLowerCase(), descricao: m[3] } : { qtde: 1, descricao: l };
  }).filter((i) => i.descricao.length >= 2).slice(0, 40);
}

function aplicar(r: Rascunho, x: Extraido, empresasValidas: string[]): void {
  if (Array.isArray(x.itens)) {
    const it = x.itens.filter((i) => i && typeof i.descricao === "string" && i.descricao.trim() && Number(i.qtde) > 0)
      .map((i) => ({ descricao: i.descricao.trim().slice(0, 300), qtde: Number(i.qtde), unidade: (i.unidade || "").trim().slice(0, 10) || undefined,
        codigo: (i.codigo || "").trim().toUpperCase().slice(0, 60) || undefined, marca: (i.marca || "").trim().slice(0, 60) || undefined }));
    const chave = (l: Item[]) => JSON.stringify(l.map((i) => [i.descricao, i.qtde, i.unidade ?? null]));
    if (it.length && chave(it) !== chave(r.itens)) {
      // itens que continuam iguais guardam o que já foi detalhado (código, fotos, respostas)
      const antes = new Map(r.itens.map((i) => [i.descricao.toLowerCase(), i]));
      r.itens = it.slice(0, 40).map((i) => { const a = antes.get(i.descricao.toLowerCase()); return a ? { ...a, qtde: i.qtde, unidade: i.unidade, codigo: i.codigo ?? a.codigo, marca: i.marca ?? a.marca } : i; });
      r.itens_ok = false; // mudou a lista: confirma de novo
      r.pergunta = (x.pergunta || "").trim().slice(0, 200) || undefined;
      r.perguntou = false;
    }
  }
  if (x.empresa && empresasValidas.includes(x.empresa) && x.empresa !== r.empresa) { r.empresa = x.empresa; r.obra = undefined; }
  if (x.obra_texto && !r.obra) r.obra_texto = x.obra_texto.slice(0, 120);
  if (x.equipamento) r.equipamento = x.equipamento.slice(0, 120);
  if (x.prefixo) r.prefixo = x.prefixo.toUpperCase().slice(0, 20);
  if (x.nivel && NIVEIS[x.nivel]) r.nivel = x.nivel;
  if (!r.tipo) r.tipo = x.tipo ?? (x.prefixo || x.equipamento ? "peca" : undefined);
  if (x.observacao) r.observacao = x.observacao.slice(0, 600);
}

// ---------------------------------------------------------------- conversa

export async function atenderRequisitante(n: Numero, e: { fone: string; wamid: string; tipo: string; texto?: string; botao?: string; midia?: Midia }): Promise<void> {
  const fone = e.fone;
  // peça chegou / instalada: tem prioridade quando está em andamento
  if (await atenderRecebimento(n, e)) return;
  // mais informação / cobrar o Compras sobre uma requisição já aberta
  if (await atenderAcompanhamento(n, e)) return;
  let r = await lerRascunho(fone);

  // fotos: em qualquer momento; guardadas na chegada (o link da Meta expira). A contagem vem do banco: várias fotos chegam juntas.
  if (e.midia) {
    if (!/^image\/|application\/pdf/.test(e.midia.mime) || !e.midia.mediaId) return void (await texto(fone, "Esse arquivo eu não consigo anexar. Manda como foto que eu guardo."));
    const d = await downloadCloudMedia(e.midia.mediaId);
    const ev = d ? await guardarArquivo(fone, /^image\//.test(e.midia.mime) ? "foto" : "documento", d.bytes, d.mime || e.midia.mime, e.wamid, e.midia.legenda) : null;
    if (!ev) return void (await texto(fone, "Não consegui receber essa foto agora. Pode mandar de novo?"));
    const total = await fotosSoltas(fone);
    if (!r) { r = vazio(); r.esperando = "itens"; await gravarRascunho(fone, r); }
    // peça para equipamento: a foto responde a pergunta em aberto (plaqueta, horímetro, peça)
    let f = peca.faseDaFoto(r);
    // lote: a foto anterior (menos de 5 s) já foi para uma pergunta da peça; vale mesmo se a Helena estiver no meio de avançar
    if (!f && r.tipo === "peca") {
      const ant = await query<{ fase: string; item_ordem: number | null }>(
        `SELECT fase, item_ordem FROM public.exec_evidencias WHERE fone=$1 AND id<$2 AND requisicao_id IS NULL AND descartada_em IS NULL
            AND fase IN ('plaqueta','horimetro','peca') AND criado_em > now() - interval '5 seconds' ORDER BY id DESC LIMIT 1`, [fone, ev.id]);
      if (ant.rows[0]) f = { fase: ant.rows[0].fase as "plaqueta" | "horimetro" | "peca", item: ant.rows[0].item_ordem ? ant.rows[0].item_ordem - 1 : undefined };
    }
    if (f) {
      // várias fotos de uma vez: chegam com menos de 5 s entre uma e outra (ninguém lê a próxima pergunta e fotografa outra coisa
      // nesse tempo). As seguintes vão para a mesma pergunta da primeira, sem repetir a leitura. Só uma foto mais antiga decide.
      const viz = await query<{ fase: string; item_ordem: number | null; seg: number }>(
        `SELECT fase, item_ordem, extract(epoch FROM now() - criado_em)::float AS seg FROM public.exec_evidencias WHERE fone=$1 AND id<$2 AND requisicao_id IS NULL AND descartada_em IS NULL
            AND criado_em > now() - interval '5 seconds' ORDER BY id DESC LIMIT 1`, [fone, ev.id]);
      const v = viz.rows[0];
      if (v) {
        const fase = v.fase === "referencia" ? f.fase : v.fase;
        const item = v.fase === "referencia" ? (f.item !== undefined ? f.item + 1 : null) : v.item_ordem;
        await query("UPDATE public.exec_evidencias SET fase=$2, item_ordem=$3 WHERE id=$1", [ev.id, fase, item]);
        if (fase === "peca" && item && r.itens[item - 1]) { r.itens[item - 1].foto_ok = true; await gravarRascunho(fone, r); }
        return void (await texto(fone, "Recebi mais uma ✓"));
      }
      const leg = (e.midia.legenda ?? "").trim();
      if (leg && f.fase === "peca" && f.item !== undefined) {
        const it = r.itens[f.item];
        if (it && !it.codigo && peca.pareceCodigo(leg)) it.codigo = leg.toUpperCase().slice(0, 60);
        else if (it) it.spec = [it.spec, leg.slice(0, 300)].filter(Boolean).join("; ");
      }
      const rr = r;
      return void (await peca.fotoPeca(fone, rr, ev.id, f, () => proximo(n, fone, rr)));
    }
    if (e.midia.legenda) return void (await conversa(n, fone, r, e.midia.legenda));
    if (r.esperando === "foto") {
      if (total === 1) return void (await botoes(fone, "Foto recebida. Se tiver mais, manda; quando acabar, toca em Seguir.", [{ id: "req:seguir", titulo: "Seguir" }]));
      return void (await texto(fone, `Recebi a ${total}ª.`));
    }
    if (!r.itens.length) return void (await texto(fone, `Foto guardada. Agora me fala o material e a quantidade (pode ser áudio).`));
    return void (await texto(fone, `Foto junto (${total}).`));
  }

  if (e.tipo === "botao" && e.botao) return void (await botao(n, fone, r, e.botao));
  const msg = (e.texto ?? "").trim();
  if (!msg) return;
  if (!r) {
    // sem conversa em andamento: palavras explícitas vão direto; o resto a IA entende (gíria inclusive). Não é pedido de material? Menu.
    const t = msg.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    if (/\bcancel/.test(t)) return void (await escolherCancelamento(fone, n));
    if (/^(status|minhas requisi|requisi[cç]oes)\b/.test(t)) return void (await minhas(fone, n));
    if (/\bcobr/.test(t)) return void (await escolher(fone, n, "cobrar"));
    // agradecimento, risada, "blz": resposta curta (o menu inteiro de novo cansa)
    if (/^(vlw+|valeu+|obrigad[oa]|brigad[oa]|tmj|tamo junto|k{2,}|rs+|blz|beleza|show|top|ok|okay|certo|fechou|joia|👍|🙏|👊)\W*$/u.test(t)) {
      return void (await texto(fone, ["Tamo junto! Qualquer coisa é só chamar.", "Por nada! Precisando, é só mandar.", "Fechou! Tô por aqui."][Math.floor(Math.random() * 3)]));
    }
    const x = await extrair(vazio(), msg, PERFIS[n.perfil]);
    if (x?.intencao === "status") return void (await minhas(fone, n));
    if (x?.intencao === "cancelar") return void (await escolherCancelamento(fone, n));
    if (x?.intencao === "chegou") return void (await iniciarRecebimento(fone, n));
    if (x?.intencao === "cobrar") return void (await escolher(fone, n, "cobrar"));
    const pedindo = x ? (x.intencao === "pedir" && (x.itens?.length ?? 0) > 0) || pareceLista(msg) : /\d/.test(msg) && itensSemIa(msg).length > 0;
    if (!pedindo) {
      if (x?.intencao === "outro" && msg.length > 12) return void (await responderLivre(n, fone, msg, e.tipo === "audio"));
      return void (await saudar(n, fone, e.tipo === "audio"));
    }
    r = vazio();
    return void (await conversa(n, fone, r, msg, x));
  }
  await conversa(n, fone, r, msg);
}

/** O que a Helena faz para o solicitante: dito no texto e no menu (abrir, status, peça chegou, cancelar). */
/** Menu fixo do solicitante: o que a Helena faz, sempre igual (simples e previsível). */
export const MENU_SOLICITANTE = [
  { id: "req:nova", titulo: "📝 Nova requisição", descricao: "Material, quantidade, obra, máquina e foto" },
  { id: "req:minhas", titulo: "📋 Minhas requisições", descricao: "Em que pé está cada uma" },
  { id: "req:info", titulo: "➕ Mandar mais informação", descricao: "Foto, medida ou detalhe de uma requisição" },
  { id: "req:cobrar", titulo: "⏰ Cobrar o Compras", descricao: "Registra a cobrança e mostra o andamento" },
  { id: "rec:chegou", titulo: "📦 A peça chegou", descricao: "Foto da peça recebida e instalada" },
  { id: "req:cancelar_uma", titulo: "🚫 Cancelar requisição", descricao: "Só enquanto não virou pedido" },
];

async function saudar(n: Numero, fone: string, _emAudio = false): Promise<void> {
  const abertas = await query<{ n: number }>("SELECT count(*)::int AS n FROM public.exec_requisicoes WHERE fone=$1 AND NOT encerrada AND etapa NOT IN ('cancelada','removida')", [fone]);
  const k = abertas.rows[0].n;
  await menu(fone, `${variar(["Oi", "Opa", "Fala"])}, ${primeiro(n)}! Aqui é o CSA-Infra+, do Compras.`
    + (k ? ` Você tem ${k} requisição${k > 1 ? "ões" : ""} em andamento.` : "")
    + "\n\nO que você precisa? Pode escrever do seu jeito, mandar áudio ou escolher aqui.", "Ver opções", MENU_SOLICITANTE);
}

/** Pergunta ou conversa fora do roteiro: a IA responde com os dados das requisições dele. */
async function responderLivre(n: Numero, fone: string, msg: string, emAudio: boolean): Promise<void> {
  const r = await query<{ cod_omie: string; itens: Item[]; projeto_nome: string; etapa: string; situacao: Situacao | null; criado_em: Date; recebida_em: Date | null; instalada_em: Date | null }>(
    "SELECT cod_omie, itens, projeto_nome, etapa, situacao, criado_em, recebida_em, instalada_em FROM public.exec_requisicoes WHERE fone=$1 ORDER BY id DESC LIMIT 10", [fone]);
  const dados = r.rows.map((x) => ({ numero: x.cod_omie, itens: x.itens.map((i) => `${i.qtde} ${i.descricao}`), obra: obraCurta(x.projeto_nome || ""), situacao: descreverEtapa(x.situacao, x.etapa),
    pedido: x.situacao?.pedido ? { numero: x.situacao.pedido.numero, fornecedor: x.situacao.pedido.fornecedor, previsao_entrega: x.situacao.pedido.previsao } : null,
    aberta_em: x.criado_em, peca_recebida: !!x.recebida_em, peca_instalada: !!x.instalada_em }));
  const fala = await escrever(PERSONA_OBRA, `${primeiro(n)} escreveu: "${msg.slice(0, 500)}". Responda o que ele perguntou usando só os dados das requisições dele. Se não der para responder com isso, diga com naturalidade o que você faz (abrir requisição, contar o andamento, registrar a peça que chegou, cancelar) e que para outros assuntos é com o Compras.`,
    { requisicoes: dados }, "");
  if (!fala) return void (await saudar(n, fone, emAudio));
  await dizer(fone, fala, emAudio);
}

const ESPERA_PECA = new Set(["eq", "eq_livre", "plaqueta", "leitura", "leitura_conf", "leitura2", "leitura2_conf", "peca_codigo", "peca_foto", "peca_spec"]);

async function conversa(n: Numero, fone: string, r: Rascunho, msg: string, pronta?: Extraido | null): Promise<void> {
  if (r.tipo === "peca" && r.esperando && ESPERA_PECA.has(r.esperando)) {
    const t = msg.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    if (/^(cancela|cancelar|desisto|esquece)\b/.test(t)) { await apagarRascunho(fone); await descartarSoltas(fone); return void (await texto(fone, "Beleza, descartei.")); }
    if (await peca.textoPeca(fone, r, msg, () => proximo(n, fone, r))) return;
  }
  const lista = await empresas();
  if (r.esperando === "categoria_busca") {
    r.esperando = null;
    await gravarRascunho(fone, r);
    return void (await menuCategoria(n, fone, r, msg.slice(0, 60)));
  }
  if (r.esperando === "obra_busca") {
    r.esperando = null; r.obra_texto = msg.slice(0, 120); r.obra = undefined;
    await gravarRascunho(fone, r);
    return void (await proximo(n, fone, r));
  }
  if (r.esperando === "equipamento") {
    r.esperando = null;
    const pf = /\b([A-Z]{1,4}\s?-?\s?\d{1,4})\b/i.exec(msg)?.[1];
    if (pf) {
      r.prefixo = pf.toUpperCase().replace(/\s/g, "").replace(/^([A-Z]+)(\d)/, "$1-$2");
      r.equipamento = msg.replace(pf, "").replace(/^[\s,.-]+|[\s,.-]+$/g, "").slice(0, 120) || r.equipamento;
    } else if (/n[aã]o\s*(tem|sei|possui|há)|sem prefixo/i.test(msg)) {
      r.sem_prefixo = true;
    } else if (r.equipamento) {
      r.prefixo = msg.trim().toUpperCase().slice(0, 20); // ele respondeu só o prefixo, num formato diferente
    } else {
      r.equipamento = msg.replace(/^[\s,.-]+|[\s,.-]+$/g, "").slice(0, 120);
    }
    await gravarRascunho(fone, r);
    return void (await proximo(n, fone, r));
  }
  if (r.esperando === "observacao") {
    r.esperando = null; r.observacao = msg.slice(0, 600);
    await gravarRascunho(fone, r);
    return void (await proximo(n, fone, r));
  }
  let x: Extraido | null;
  if (!r.corrigindo && r.esperando !== "detalhe" && listaPura(msg)) {
    // 17/12/2026: linhas com quantidade na frente são itens novos, somados aos que já estavam. A IA só lê estas linhas (sem juntar
    // com a lista anterior, que era onde um item sumia ou virava observação); se ela não devolver uma linha por item, vale cada linha.
    const y = pronta !== undefined ? pronta : await extrair(vazio(), msg, PERFIS[n.perfil]);
    const linhas = msg.split(/\n/).map((l) => l.trim()).filter(Boolean).length;
    const novos = y?.itens?.length === linhas ? y.itens : itensSemIa(msg);
    x = { ...(y ?? {}), intencao: "pedir", observacao: undefined, pergunta: y?.itens?.length === linhas ? y.pergunta : undefined, itens: [...r.itens.map((i) => ({ ...i })), ...novos] };
  } else {
    x = pronta !== undefined ? pronta : await extrair(r, r.esperando === "detalhe" && r.pergunta ? `(Resposta à pergunta "${r.pergunta}") ${msg}` : msg, PERFIS[n.perfil]);
  }
  r.corrigindo = undefined;
  if (x?.intencao === "cancelar" && !r.itens.length) { await apagarRascunho(fone); return void (await escolherCancelamento(fone, n)); }
  if (x?.intencao === "cancelar") { await apagarRascunho(fone); await descartarSoltas(fone); return void (await texto(fone, variar(["Beleza, descartei.", "Tranquilo, apaguei esse rascunho.", "Fechou, descartado."]))); }
  if (x?.intencao === "status" && !r.itens.length) return void (await minhas(fone, n));
  if (x?.intencao === "chegou" && !r.itens.length) { await apagarRascunho(fone); return void (await iniciarRecebimento(fone, n)); }
  if (x?.intencao === "saudacao" && !r.itens.length) { await apagarRascunho(fone); return void (await saudar(n, fone)); }
  const antes = JSON.stringify(r.itens);
  if (x) aplicar(r, x, lista);
  if (!r.tipo && r.itens.length) r.tipo = n.perfil === "manutencao" ? "peca" : "material";
  if (!x || (!x.itens?.length && pareceLista(msg) && r.esperando !== "detalhe")) {
    // 17/12/2026: sem IA, ou a IA não devolveu a lista (Tiago mandou 16 linhas e nada foi anotado): cada linha vira um item
    const it = itensSemIa(msg);
    if (it.length) { r.itens = r.esperando === "detalhe" ? r.itens : [...r.itens, ...it]; r.itens_ok = false; }
  }
  if (r.esperando === "detalhe") { r.perguntou = true; r.pergunta = undefined; if (JSON.stringify(r.itens) === antes) r.itens_ok = false; }
  if (r.esperando === "itens" || r.esperando === "detalhe") r.esperando = null;
  await gravarRascunho(fone, r);
  await proximo(n, fone, r);
}

/** Pergunta o que falta, uma coisa por vez, confirmando o que entendeu; com tudo, mostra o resumo para enviar. */
async function proximo(n: Numero, fone: string, r: Rascunho): Promise<void> {
  if (!r.itens.length) {
    r.esperando = "itens";
    await gravarRascunho(fone, r);
    return void (await texto(fone, "Do que você precisa? Manda o material e a quantidade, um por linha (tipo \"2 filtro de óleo PSL 558\"). Pode ser áudio."));
  }
  // 1) itens: tira a dúvida de especificação (uma vez) e confirma a lista antes de seguir
  if (!r.itens_ok) {
    if (r.pergunta && !r.perguntou && r.tipo !== "peca") {
      r.esperando = "detalhe";
      await gravarRascunho(fone, r);
      return void (await texto(fone, `Anotei assim:\n${itensTexto(r.itens)}\n\n${r.pergunta}`));
    }
    await gravarRascunho(fone, r);
    return void (await botoes(fone, `Anotei assim:\n${itensTexto(r.itens)}\n\nTá certo?`,
      [{ id: "req:itens_ok", titulo: "✅ Está certo" }, { id: "req:fix:itens", titulo: "✏️ Corrigir" }, { id: "req:mais", titulo: "➕ Adicionar item" }]));
  }
  // peça para equipamento: máquina, plaqueta, horímetro e cada item (código, foto, especificação, cadastro do Omie)
  if (r.tipo === "peca") {
    if (await peca.passoPeca(fone, r)) return;
    r.foto_ok = true;
  }
  // 2) foto de referência: pede de verdade (fica guardada no histórico do item)
  if (!r.foto_ok) {
    if ((await fotosSoltas(fone)) > 0) r.foto_ok = true;
    else {
      r.esperando = "foto";
      await gravarRascunho(fone, r);
      return void (await botoes(fone, r.insumo
        ? "Manda uma foto de referência: do produto, da embalagem ou da etiqueta (marca, tamanho). O comprador acerta a cotação de primeira e a foto fica no histórico.\n\nSem foto? Toca em Sem foto."
        : "Manda uma foto de referência: da peça velha, da plaqueta, da etiqueta ou de onde vai. O comprador acerta a cotação de primeira e a foto fica no histórico.\n\nSem foto? Toca em Sem foto.",
        [{ id: "req:sem_foto", titulo: "Sem foto" }]));
    }
  }
  if (r.esperando === "foto") r.esperando = null;
  if (!r.empresa) {
    const lista = await empresas();
    if (lista.length === 1) r.empresa = lista[0];
    else {
      await gravarRascunho(fone, r);
      return void (await menu(fone, "É compra de qual empresa?", "Escolher empresa",
        lista.slice(0, 10).map((nome, i) => ({ id: `req:emp:${i}`, titulo: nome.slice(0, 24), descricao: nome.length > 24 ? nome : undefined }))));
    }
  }
  if (!r.obra) {
    const q = r.obra_texto || "";
    const o = await csa.obras(r.empresa!, q, 9);
    let obras: Obra[] = o.ok ? o.dados.obras : [];
    if (q && obras.length === 1) {
      r.obra = { codigo: obras[0].codigo, nome: obras[0].nome };
    } else {
      if (!obras.length) { const t = await csa.obras(r.empresa!, "", 9); obras = t.ok ? t.dados.obras : []; }
      await gravarRascunho(fone, r);
      const linhas = obras.slice(0, 9).map((x) => ({ id: `req:obra:${x.codigo}`, titulo: obraCurta(x.nome).slice(0, 24), descricao: x.nome.slice(0, 72) }));
      linhas.push({ id: "req:obra:outra", titulo: "🔎 Procurar outra", descricao: "Escreva parte do nome da obra" });
      return void (await menu(fone, q && o.ok && !o.dados.obras.length ? `Não achei obra com "${q}". Escolha da lista ou procure de novo.` : q ? `Achei estas obras com "${q}". Qual é?` : "Para qual obra é? (as mais usadas)", "Escolher obra", linhas));
    }
  }
  // citou uma máquina sem prefixo: pede o prefixo (é a chave do futuro cadastro de equipamentos)
  if (r.tipo !== "peca" && r.equipamento && !r.prefixo && !r.sem_prefixo) {
    r.esperando = "equipamento";
    await gravarRascunho(fone, r);
    return void (await botoes(fone, `Qual o prefixo da ${r.equipamento}? (ex.: "VA-03")`, [{ id: "req:sem_prefixo", titulo: "Não tem prefixo" }]));
  }
  if (r.tipo !== "peca" && n.perfil === "manutencao" && !r.prefixo && !r.equipamento && !r.insumo) {
    if (!r.destino_ok) return void (await peca.perguntarDestino(fone, r));
    r.esperando = "equipamento";
    await gravarRascunho(fone, r);
    return void (await texto(fone, "Pra qual máquina? Me passa o prefixo e o que ela é (tipo \"MN-08 patrol\")."));
  }
  if (r.tipo !== "peca" && n.perfil === "manutencao" && !r.insumo && (r.prefixo || r.equipamento) && !r.natureza) return void (await peca.perguntarNatureza(fone, r));
  if (!r.nivel) {
    await gravarRascunho(fone, r);
    return void (await menu(fone, "Qual a urgência?", "Escolher urgência", [5, 4, 3, 2].map((k) => ({ id: `req:crit:${k}`, titulo: NIVEIS[k].nome, descricao: NIVEIS[k].desc }))));
  }
  if (!r.categoria) return void (await menuCategoria(n, fone, r));
  r.esperando = null;
  await gravarRascunho(fone, r);
  await resumo(fone, r);
}

/** Categoria financeira: a IA escolhe entre as que o Compras já usa na empresa (a mais usada, se a IA não responder). */
type Categoria = { codigo: string; nome: string; uso?: number };
/** As categorias que cabem nesta compra (17/12/2026): serviço, peças, insumo da oficina ou todas (as mais usadas primeiro). */
function categoriasDoCaso(r: Rascunho, lista: Categoria[]): Categoria[] {
  const filtro = r.insumo ? /insumo|limpeza|lubrifica|combust|ferrament|epi|uniforme|conserva/i
    : r.natureza === "servico" ? /servi[cç]|reforma|borrach|torno/i
    : r.natureza === "peca" || r.tipo === "peca" ? /pe[cç]as|pneu|lubrifica|desgaste/i : null;
  const cabem = filtro ? lista.filter((x) => filtro.test(x.nome)) : lista;
  return cabem.length ? cabem : lista;
}

/** Menu da categoria de compra, como o da obra: a sugerida primeiro, as que cabem no caso e "Procurar outra". */
async function menuCategoria(n: Numero, fone: string, r: Rascunho, busca = ""): Promise<void> {
  const c = await csa.categorias(r.empresa!, 60);
  const todas: Categoria[] = c.ok ? c.dados.categorias : [];
  if (!todas.length) { r.categoria = undefined; r.esperando = null; await gravarRascunho(fone, r); return void (await resumo(fone, r)); }
  let lista: Categoria[];
  if (busca) {
    const pal = busca.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase().split(/\s+/).filter((w) => w.length >= 3);
    const plano = (s: string) => s.normalize("NFD").replace(/\p{Mn}/gu, "").toLowerCase();
    lista = todas.filter((x) => pal.some((w) => plano(x.nome).includes(w) || x.codigo.startsWith(busca.trim())));
  } else {
    if (!r.cat_sugerida) r.cat_sugerida = (await escolherCategoria(r, n, categoriasDoCaso(r, todas)))?.codigo ?? "";
    const caso = categoriasDoCaso(r, todas);
    const sug = todas.find((x) => x.codigo === r.cat_sugerida);
    lista = [...(sug ? [sug] : []), ...caso.filter((x) => x.codigo !== sug?.codigo)];
  }
  r.esperando = null;
  await gravarRascunho(fone, r);
  const linhas = lista.slice(0, 9).map((x) => ({ id: `req:cat:${x.codigo}`, titulo: x.nome.slice(0, 24), descricao: `${x.codigo}${x.nome.length > 24 ? " · " + x.nome : ""}`.slice(0, 72) }));
  linhas.push({ id: "req:cat:outra", titulo: "🔎 Procurar outra", descricao: "Escreva parte do nome da categoria" });
  await menu(fone, busca && !lista.length ? `Não achei categoria com "${busca}". Escolha da lista ou procure de novo.`
    : busca ? `Achei estas categorias com "${busca}". Qual é?` : "Em qual *categoria de compra* lançar? (a primeira é a que eu sugiro)", "Escolher categoria", linhas);
}

async function escolherCategoria(r: Rascunho, n: Numero, opcoes?: Categoria[]): Promise<{ codigo: string; nome: string } | null> {
  const c = opcoes ? null : await csa.categorias(r.empresa!, 15);
  const lista = opcoes ?? (c?.ok ? c.dados.categorias : []);
  if (!lista.length) return null;
  const out = await perguntar("Escolha a categoria financeira desta compra entre as opções (as que o Compras já usa). Responda só pela ferramenta, com o código exato de uma das opções.",
    JSON.stringify({ perfil: PERFIS[n.perfil], natureza: r.natureza === "servico" ? "serviço" : r.natureza === "peca" ? "peças" : undefined, itens: r.itens, maquina: r.insumo ? "nenhuma: insumo da manutenção (uso geral da oficina)" : [r.prefixo, r.equipamento].filter(Boolean).join(" "), opcoes: lista.map((x) => ({ codigo: x.codigo, nome: x.nome })) }), true,
    { nome: "categoria", descricao: "Categoria escolhida", schema: { type: "object", properties: { codigo: { type: "string" } }, required: ["codigo"] } });
  const cod = String((out?.dados as { codigo?: string } | undefined)?.codigo ?? "");
  const x = lista.find((y) => y.codigo === cod) ?? lista[0];
  return { codigo: x.codigo, nome: x.nome };
}

async function resumo(fone: string, r: Rascunho): Promise<void> {
  const fotos = await fotosSoltas(fone);
  const l = r.tipo === "peca"
    ? ["*Confira a requisição*", "", ...peca.resumoPeca(r), "", r.itens.map(peca.itemTexto).join("\n"), "", `Empresa: ${r.empresa}`, `Obra: ${r.obra ? obraCurta(r.obra.nome) : "-"}`]
    : ["*Confira a requisição*", "", itensTexto(r.itens), "", `Empresa: ${r.empresa}`, `Obra: ${r.obra ? obraCurta(r.obra.nome) : "-"}`];
  if (r.tipo !== "peca" && (r.prefixo || r.equipamento)) l.push(`Máquina: ${[r.prefixo, r.equipamento].filter(Boolean).join(" · ")}`);
  else if (r.insumo) l.push("Uso: insumo da manutenção (sem máquina)");
  if (r.natureza) l.push(`Compra de: ${r.natureza === "servico" ? "serviço" : "peças"}`);
  l.push(`Urgência: ${NIVEIS[r.nivel!].nome}`);
  if (r.categoria) l.push(`Categoria: ${r.categoria.nome}`);
  if (r.observacao) l.push(`Obs.: ${r.observacao}`);
  l.push(`Fotos: ${fotos || "nenhuma"}`);
  l.push("", "Se estiver tudo certo, toque Enviar ao Compras.");
  await botoes(fone, l.join("\n"), [{ id: "req:enviar", titulo: "✅ Enviar ao Compras" }, { id: "req:corrigir", titulo: "✏️ Corrigir" }, { id: "req:cancelar", titulo: "Cancelar" }]);
}

async function botao(n: Numero, fone: string, r: Rascunho | null, id: string): Promise<void> {
  if (id === "req:nova") {
    await gravarRascunho(fone, { ...vazio(), esperando: "itens" });
    return void (await botoes(fone, "É peça pra máquina ou veículo, ou material e outras coisas?", [{ id: "tp:peca", titulo: "🔧 Peça p/ máquina" }, { id: "tp:material", titulo: "📦 Material/outros" }]));
  }
  if (id.startsWith("tp:") && !r) { const nr = { ...vazio(), esperando: "itens" as const }; if (await peca.botaoPeca(fone, nr, id, async () => {})) return; }
  if (id === "req:minhas" || id === "ver") return void (await minhas(fone, n));
  if (id === "req:cancelar_uma") return void (await escolherCancelamento(fone, n));
  let mc = /^req:canc:(\d+)$/.exec(id);
  if (mc) return void (await confirmarCancelamento(fone, n, Number(mc[1])));
  mc = /^req:canc_ok:(\d+)$/.exec(id);
  if (mc) return void (await cancelar(fone, n, Number(mc[1])));
  if (id === "req:canc_nao") return void (await texto(fone, "Beleza, ela continua com o Compras."));
  if (!r) return void (await saudar(n, fone));
  { const rr = r; if (await peca.botaoPeca(fone, rr, id, () => proximo(n, fone, rr))) return; }
  if (id === "req:itens_ok") { r.itens_ok = true; await gravarRascunho(fone, r); return void (await proximo(n, fone, r)); }
  if (id === "req:mais") { r.itens_ok = false; r.esperando = "itens"; await gravarRascunho(fone, r); return void (await texto(fone, "Manda o que falta.")); }
  if (id === "nat:peca" || id === "nat:servico") {
    r.natureza = id === "nat:servico" ? "servico" : "peca";
    r.categoria = undefined; r.cat_sugerida = undefined;
    r.esperando = null;
    await gravarRascunho(fone, r);
    return void (await proximo(n, fone, r));
  }
  if (id === "dst:maquina" || id === "dst:insumo") {
    r.destino_ok = true;
    r.insumo = id === "dst:insumo";
    // insumo da manutenção: segue como material, sem máquina (nada de plaqueta, horímetro nem prefixo)
    if (!r.insumo && r.tipo_antes) { r.tipo = r.tipo_antes; r.tipo_antes = undefined; }
    if (r.insumo) Object.assign(r, { tipo_antes: r.tipo_antes ?? r.tipo, tipo: "material", eq: undefined, eq_livre: undefined, eq_opcoes: undefined, prefixo: undefined, equipamento: undefined });
    r.esperando = null;
    await gravarRascunho(fone, r);
    return void (await proximo(n, fone, r));
  }
  if (id === "req:sem_prefixo") { r.sem_prefixo = true; r.esperando = null; await gravarRascunho(fone, r); return void (await proximo(n, fone, r)); }
  if (id === "req:sem_foto" || id === "req:seguir") { r.foto_ok = true; r.esperando = null; await gravarRascunho(fone, r); return void (await proximo(n, fone, r)); }
  let m = /^req:emp:(\d+)$/.exec(id);
  if (m) {
    const nome = (await empresas())[Number(m[1])];
    if (nome) { if (nome !== r.empresa) { r.obra = undefined; r.categoria = undefined; } r.empresa = nome; }
    await gravarRascunho(fone, r);
    return void (await proximo(n, fone, r));
  }
  if (id === "req:obra:outra") { r.esperando = "obra_busca"; await gravarRascunho(fone, r); return void (await texto(fone, "Escreve um pedaço do nome da obra (cidade, rodovia ou contrato) que eu acho.")); }
  m = /^req:obra:(\d+)$/.exec(id);
  if (m && r.empresa) {
    const o = await csa.obras(r.empresa, "", 100);
    const x = o.ok ? o.dados.obras.find((y) => y.codigo === Number(m![1])) : undefined;
    if (x) r.obra = { codigo: x.codigo, nome: x.nome };
    await gravarRascunho(fone, r);
    return void (await proximo(n, fone, r));
  }
  m = /^req:crit:(\d)$/.exec(id);
  if (m) { r.nivel = Number(m[1]); await gravarRascunho(fone, r); return void (await proximo(n, fone, r)); }
  if (id === "req:cat:outra") { r.esperando = "categoria_busca"; await gravarRascunho(fone, r); return void (await texto(fone, "Escreve parte do nome da categoria (ex.: \"serviços\", \"peças linha pesada\", \"insumos\").")); }
  m = /^req:cat:(.+)$/.exec(id);
  if (m && r.empresa) {
    const c = await csa.categorias(r.empresa, 60);
    const x = c.ok ? c.dados.categorias.find((y) => y.codigo === m![1]) : undefined;
    if (x) r.categoria = { codigo: x.codigo, nome: x.nome };
    await gravarRascunho(fone, r);
    return void (await proximo(n, fone, r));
  }
  if (id === "req:cancelar") { await apagarRascunho(fone); await descartarSoltas(fone); return void (await texto(fone, variar(["Beleza, descartei.", "Tranquilo, apaguei esse rascunho.", "Fechou, descartado."]))); }
  if (id === "req:corrigir") {
    return void (await menu(fone, "O que você quer corrigir?", "Corrigir", [
      { id: "req:fix:item", titulo: "Tirar ou trocar item", descricao: "Muda um item sem refazer a lista" }, { id: "req:mais", titulo: "Adicionar item", descricao: "Os outros itens continuam" },
      { id: "req:fix:itens", titulo: "Refazer a lista toda" }, { id: "req:fix:foto", titulo: "Fotos" }, { id: "req:fix:empresa", titulo: "Empresa" }, { id: "req:fix:obra", titulo: "Obra" },
      { id: "req:fix:equipamento", titulo: "Máquina / prefixo" }, { id: "req:fix:nivel", titulo: "Urgência" }, { id: "req:fix:categoria", titulo: "Categoria" }, { id: "req:fix:obs", titulo: "Observação" },
    ]));
  }
  m = /^req:fix:(\w+)$/.exec(id);
  if (m) {
    const c = m[1];
    if (c === "item") {
      r.esperando = "itens";
      r.corrigindo = true;
      await gravarRascunho(fone, r);
      return void (await texto(fone, `Qual item muda? Escreve o número e o que fazer (ex.: "tira o 3", "o 5 são 4", "troca o 2 por sensor ABS 400 mm").\n\n${r.itens.map((i, k) => `${k + 1}. ${qt(i.qtde)}${i.unidade ? " " + i.unidade : ""} ${i.descricao}`).join("\n")}`));
    }
    if (c === "itens") { r.itens = []; r.itens_ok = false; r.perguntou = false; r.esperando = "itens"; await gravarRascunho(fone, r); return void (await texto(fone, "Mande a lista de novo, completa (um item por linha, com a quantidade).")); }
    if (c === "foto") {
      await descartarSoltas(fone); r.foto_ok = false;
      if (r.tipo === "peca") { if (r.plaqueta === "ok") r.plaqueta = undefined; for (const it of r.itens) { it.foto_ok = false; it.pronto = false; it.buscado = false; } }
    }
    if (c === "empresa") { r.empresa = undefined; r.obra = undefined; r.obra_texto = undefined; r.categoria = undefined; r.cat_sugerida = undefined; }
    if (c === "obra") { r.obra = undefined; r.obra_texto = undefined; }
    if (c === "nivel") r.nivel = undefined;
    if (c === "categoria" && r.empresa) return void (await menuCategoria(n, fone, r));
    if (c === "equipamento" && r.tipo === "peca") {
      Object.assign(r, { eq: undefined, eq_livre: undefined, eq_opcoes: undefined, eq_lido: undefined, plaqueta: undefined, leitura: undefined, leitura_sem: undefined, leitura_lida: undefined, leitura2: undefined, leitura2_sem: undefined, leitura2_lida: undefined, prefixo: undefined, equipamento: undefined, eq_tentativas: 1, destino_ok: undefined, insumo: undefined });
      await gravarRascunho(fone, r);
      return void (await proximo(n, fone, r));
    }
    if (c === "equipamento" && n.perfil === "manutencao") { Object.assign(r, { equipamento: undefined, prefixo: undefined, destino_ok: undefined, insumo: undefined }); await gravarRascunho(fone, r); return void (await proximo(n, fone, r)); }
    if (c === "equipamento") { r.equipamento = undefined; r.prefixo = undefined; r.esperando = "equipamento"; await gravarRascunho(fone, r); return void (await texto(fone, "Qual a máquina? Prefixo e equipamento (ex.: \"MN-08 motoniveladora\").")); }
    if (c === "obs") { r.esperando = "observacao"; await gravarRascunho(fone, r); return void (await texto(fone, "Escreva a observação para o comprador (prazo, local de entrega, fornecedor sugerido…).")); }
    await gravarRascunho(fone, r);
    return void (await proximo(n, fone, r));
  }
  if (id === "req:enviar") return void (await enviar(n, fone, r));
  await texto(fone, "Esse botão é de uma conversa antiga. Me fala o que você precisa.");
}

const PADRONIZADOR = `Você padroniza itens de requisição de compra do Grupo Inframais (obras de terraplenagem e pavimentação) para o cadastro do Omie.
Para cada item, na mesma ordem, devolva:
- "descricao": nome padronizado em MAIÚSCULAS, curto, com os atributos que a pessoa disse (medida, material, embalagem, norma), sem quantidade,
  sem obra e sem verbos (ex.: "10 sacos de cimento pra bonito" → "CIMENTO CP-II 50 KG"). Nunca invente atributo que não foi dito.
  Nome GENÉRICO: sem marca de fabricante e sem marca/modelo de máquina ou veículo (o mesmo item serve a várias marcas);
- "unidade": UN, PC, JG, KIT, PAR, CX, PCT, M, M2, M3, KG, L, GL, BD, TB, RL, SC ou T (a de compra: saco = SC, balde = BD, litro = L);
- "familia": INS (insumo de obra), EPI, ALO (alojamento), MEQ (máquina/equipamento para obra), FLT (filtro), LUB (óleo, graxa, fluido) ou PMQ (peça);
- "ncm": o NCM mais provável (formato 0000.00.00, tabela TIPI) e "ncm_motivo" em poucas palavras; vazio se não tiver segurança.`;

/** Itens de material com a descrição padrão, a unidade, a família e o NCM sugeridos pela IA. Sem IA: como vieram. */
async function padronizarMaterial(itens: Item[]): Promise<Record<string, unknown>[]> {
  const base = itens.map((it) => ({ descricao: it.descricao, qtde: it.qtde, unidade: it.unidade ?? "" }));
  try {
    const out = await perguntar(PADRONIZADOR, JSON.stringify({ itens: base }), true, { nome: "material", descricao: "Itens padronizados",
      schema: { type: "object", properties: { itens: { type: "array", items: { type: "object", properties: { descricao: { type: "string" }, unidade: { type: "string" },
        familia: { type: "string" }, ncm: { type: "string" }, ncm_motivo: { type: "string" } } } } }, required: ["itens"] } });
    const lista = ((out?.dados as { itens?: Record<string, string>[] } | undefined)?.itens) ?? [];
    if (!lista.length) return base;
    return base.map((b, i) => {
      const x = lista[i] ?? {};
      const ncm = typeof x.ncm === "string" && /^\d{4}\.\d{2}\.\d{2}$/.test(x.ncm.trim()) ? x.ncm.trim() : "";
      return { ...b, descricao: (x.descricao || b.descricao).toString().trim().toUpperCase().slice(0, 200), unidade: x.unidade || b.unidade,
        familia: x.familia || "", ncm_sugerido: ncm, ncm_motivo: ncm ? String(x.ncm_motivo ?? "").slice(0, 200) : "", pedido_como: b.descricao };
    });
  } catch (e) {
    logger.warn({ err: (e as Error).message }, "Executivo: padronizar material falhou");
    return base;
  }
}

async function enviar(n: Numero, fone: string, r: Rascunho): Promise<void> {
  if (!r.itens.length || !r.itens_ok || !r.foto_ok || !r.empresa || !r.obra || !r.nivel || !r.categoria
    || (r.tipo === "peca" && ((!r.eq && !r.eq_livre) || r.itens.some((i) => !i.pronto)))) return void (await proximo(n, fone, r));
  // fotos: baixa do WhatsApp e guarda na galeria (o link vai na observação interna)
  let token: string | null = null;
  let nFotos = 0;
  const soltas = await arquivosSoltos(fone);
  if (soltas.length) { token = novoToken(); nFotos = await guardarFotos(token, soltas); }
  const seq = await query<{ n: number }>("SELECT count(*)::int + 1 AS n FROM public.exec_requisicoes WHERE criado_em::date = now()::date");
  const d = new Date();
  const ref = `WA${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}${String(seq.rows[0].n).padStart(3, "0")}${Math.floor(Math.random() * 90 + 10)}`;
  // peça: o código que falta (ou que a IA acha que é de outra peça) é pesquisado na internet, sem perguntar nada à pessoa (04/12/2026)
  if (r.tipo === "peca" && peca.precisaPesquisa(r)) await texto(fone, "Estou conferindo a peça nos catálogos e no cadastro do Omie. Em alguns minutos abro a requisição e te mando o número.").catch(() => undefined);
  if (r.tipo === "peca" && r.natureza !== "servico") {
    // 09/12/2026: sem silêncio. Se a pesquisa passar de 75 s, a pessoa recebe um segundo recado (o teto é 4 min e a requisição sai de qualquer jeito)
    const ainda = setTimeout(() => { texto(fone, "Ainda conferindo os códigos da peça, falta pouco. Sua requisição não se perdeu: já já te mando o número.").catch(() => undefined); }, 75000);
    await peca.pesquisarCodigos(r).catch((e) => logger.warn({ err: (e as Error).message }, "Executivo: pesquisa de código falhou")).finally(() => clearTimeout(ainda));
  }
  // material: a IA padroniza a descrição e sugere unidade, família e NCM (a CSA cadastra no Omie o que não existir; 04/12/2026)
  const itensEnvio = r.tipo === "peca" ? r.itens : await padronizarMaterial(r.itens);
  const res = await csa.criarRequisicao({
    ref, empresa: r.empresa, projeto: r.obra.codigo, itens: itensEnvio, nivel: r.nivel, equipamento: r.equipamento ?? "", prefixo: r.prefixo ?? "",
    observacao: [r.insumo ? "INSUMO DA MANUTENÇÃO (USO GERAL, SEM MÁQUINA)" : "", r.natureza === "servico" ? "COMPRA DE SERVIÇO" : "", r.observacao ?? ""].filter(Boolean).join(" | "), fotos: token && nFotos ? linkGaleria(token) : "", categoria: r.categoria.codigo,
    solicitante: { nome: n.nome, perfil: PERFIS[n.perfil], fone, email: n.email ?? "" },
    ...(r.tipo === "peca" ? peca.dadosEnvio(r) : {}),
    servico: r.natureza === "servico",
  });
  await registrar(fone, "acao", "requisicao", null, ref, res.ok ? res.dados : { erro: res.erro, status: res.status });
  if (!res.ok || !res.dados.ok || !res.dados.cod) {
    const erro = res.ok ? res.dados.erro : res.erro;
    logger.warn({ erro, ref }, "Executivo: requisição não aberta");
    await logSystem("executivo", "error", "Requisição não aberta no Omie", { ref, erro: String(erro || "").slice(0, 300) });
    return void (await botoes(fone, "O Omie não aceitou agora. Sua requisição ficou guardada aqui e a TI já sabe. Tenta de novo daqui a pouco.",
      [{ id: "req:enviar", titulo: "Tentar de novo" }, { id: "req:cancelar", titulo: "Cancelar" }]));
  }
  const ins = await query<{ id: number }>(`INSERT INTO public.exec_requisicoes (ref, fone, perfil, nome, empresa, projeto_cod, projeto_nome, itens, nivel, equipamento, prefixo, observacao, fotos_token, fotos, cod_omie,
      tipo, equip_id, equip, leitura, leitura_unidade, leitura2, leitura2_unidade, numero_omie)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19,$20,$21,$22,$23) RETURNING id`,
    [ref, fone, n.perfil, n.nome, r.empresa, r.obra.codigo, r.obra.nome, JSON.stringify(r.itens), r.nivel, r.equipamento ?? null, r.prefixo ?? null, r.observacao ?? null, token, nFotos, res.dados.cod,
      r.tipo ?? "material", r.eq?.id ?? null, r.eq || r.eq_livre ? JSON.stringify({ ...(r.eq ?? { descricao: r.eq_livre, fora_do_cadastro: true }), plaqueta: r.eq_lido ?? null }) : null,
      r.leitura?.valor ?? null, r.leitura?.unidade ?? null, r.leitura2?.valor ?? null, r.leitura2?.unidade ?? null, res.dados.numero ?? null]);
  // rastreabilidade: as evidências da conversa e cada item em linha própria (base do catálogo com código próprio)
  const reqId = ins.rows[0].id;
  await ligarARequisicao(fone, reqId);
  for (const [i, it] of r.itens.entries()) {
    await query(`INSERT INTO public.exec_req_itens (requisicao_id, ordem, descricao, qtde, unidade, prefixo, equipamento, obra_cod, codigo_peca, marca, especificacao, produto_codigo, produto_desc, sugestoes, sem_foto)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15)`,
      [reqId, i + 1, it.descricao, it.qtde, it.unidade ?? null, r.prefixo ?? null, r.equipamento ?? null, r.obra.codigo, it.codigo ?? null, it.marca ?? null,
        [it.padrao && `PADRÃO: ${it.padrao}`, it.spec].filter(Boolean).join("; ") || null, it.produto?.codigo ?? null, it.produto?.descricao ?? null,
        it.sugestoes?.length ? JSON.stringify(it.sugestoes) : null, !!it.sem_foto]);
  }
  await apagarRascunho(fone);
  // fotos como anexo da requisição no Omie (o link da galeria continua na observação interna)
  const anexadas = await anexarNoOmie(reqId, r.empresa, res.dados.cod);
  await arquivar(reqId); // banco de informações: pasta da requisição, lista, fotos e índices por equipamento e geral
  // 16/12/2026: só os que já existiam no cadastro (os cadastrados agora aparecem em "itens novos")
  const ligados = res.dados.itens_ja_existentes ?? res.dados.itens_com_produto ?? 0;
  const novos = res.dados.itens_cadastrados ?? [];
  const paraFiscal = Number(res.dados.itens_para_cadastro ?? 0);
  await texto(fone, `✅ Requisição aberta no Omie: nº *${res.dados.numero || res.dados.cod}* (${r.empresa}).\n${r.eq ? r.eq.patrimonio + " · " : ""}${resumoCurto(r.itens)} · ${obraCurta(r.obra.nome)} · ${NIVEIS[r.nivel].nome}${anexadas ? ` · ${anexadas} foto${anexadas > 1 ? "s" : ""} anexada${anexadas > 1 ? "s" : ""}` : nFotos ? ` · ${nFotos} foto${nFotos > 1 ? "s" : ""}` : ""}\n\n${ligados ? `${ligados === r.itens.length ? (ligados === 1 ? "Peça já ligada" : "Itens já ligados") : `${ligados} de ${r.itens.length} itens ligados`} ao cadastro do Omie.\n` : ""}${novos.length ? `${novos.length === 1 ? "Item novo cadastrado" : "Itens novos cadastrados"} no Omie no padrão: ${novos.join(", ")}.\n` : ""}${paraFiscal ? `${paraFiscal === 1 ? "1 item novo foi" : `${paraFiscal} itens novos foram`} para a fiscal cadastrar no Omie. Você não precisa fazer nada: eu te aviso assim que estiver cadastrado.\n` : ""}O Compras já vê no Kanban. Eu te aviso quando virar pedido, a cada aprovação e quando for pago, com o comprovante.`);
}

// ---------------------------------------------------------------- cancelar (só quem abriu, só enquanto é requisição)

interface ReqLinha { id: number; empresa: string; cod_omie: string; numero_omie: string | null; itens: Item[]; projeto_nome: string; etapa: string }

async function canceláveis(fone: string): Promise<ReqLinha[]> {
  const r = await query<ReqLinha>("SELECT id, empresa, cod_omie, numero_omie, itens, projeto_nome, etapa FROM public.exec_requisicoes WHERE fone=$1 AND NOT encerrada AND etapa='requisicao' AND cod_omie IS NOT NULL ORDER BY id DESC LIMIT 9", [fone]);
  return r.rows;
}

async function escolherCancelamento(fone: string, n: Numero): Promise<void> {
  const l = await canceláveis(fone);
  if (!l.length) return void (await texto(fone, "Não achei requisição sua que ainda dê pra cancelar por aqui. Se já virou pedido de compra, aí é com o Compras."));
  if (l.length === 1) return void (await confirmarCancelamento(fone, n, l[0].id));
  await menu(fone, "Qual delas você quer cancelar?", "Escolher", l.map((x) => ({ id: `req:canc:${x.id}`, titulo: resumoCurto(x.itens).slice(0, 24), descricao: `nº ${x.numero_omie || x.cod_omie} · ${obraCurta(x.projeto_nome || "")}`.slice(0, 72) })));
}

async function confirmarCancelamento(fone: string, _n: Numero, id: number): Promise<void> {
  const x = (await canceláveis(fone)).find((y) => y.id === id);
  if (!x) return void (await texto(fone, "Essa não dá mais pra cancelar por aqui: já virou pedido ou já foi encerrada."));
  await botoes(fone, `Cancelar a requisição nº ${x.numero_omie || x.cod_omie}?\n${itensTexto(x.itens)}\n${obraCurta(x.projeto_nome || "")}\n\nEla será excluída do Omie.`,
    [{ id: `req:canc_ok:${x.id}`, titulo: "Sim, cancelar" }, { id: "req:canc_nao", titulo: "Não" }]);
}

async function cancelar(fone: string, n: Numero, id: number): Promise<void> {
  const x = (await canceláveis(fone)).find((y) => y.id === id);
  if (!x) return void (await texto(fone, "Essa não dá mais pra cancelar por aqui: já virou pedido ou já foi encerrada."));
  const r = await csa.cancelarRequisicao(x.empresa, Number(x.cod_omie), `${n.nome} (${PERFIS[n.perfil]}, +${fone})`);
  await registrar(fone, "acao", "cancelar_requisicao", null, String(x.cod_omie), r.ok ? r.dados : { erro: r.erro, status: r.status });
  if (!r.ok || !r.dados.ok) {
    const erro = r.ok ? r.dados.erro : r.erro;
    const virou = /virou pedido/i.test(String(erro));
    return void (await texto(fone, virou ? `${erro} Agora o cancelamento é com o Compras.` : "Não consegui cancelar no Omie agora. Tente de novo em alguns minutos."));
  }
  await query("UPDATE public.exec_requisicoes SET etapa='cancelada', encerrada=true, situacao=jsonb_build_object('etapa','cancelada','cancelada_em',now(),'por',$2::text), atualizado_em=now() WHERE id=$1",
    [id, n.nome]);
  await gravarFicha(id).catch(() => {});
  await texto(fone, `🚫 Requisição nº ${x.numero_omie || x.cod_omie} cancelada e excluída do Omie.\n${resumoCurto(x.itens)} · ${obraCurta(x.projeto_nome || "")}`);
}

/** Anexa no Omie as fotos da requisição. Devolve quantas entraram. */
export async function anexarNoOmie(reqId: number, empresa: string, cod: number): Promise<number> {
  let n = 0;
  const jaPorFase = new Map<string, number>();
  for (const x of (await query<{ fase: string; n: number }>("SELECT fase, count(*)::int AS n FROM public.exec_evidencias WHERE requisicao_id=$1 AND anexado_omie_em IS NOT NULL GROUP BY fase", [reqId])).rows) jaPorFase.set(x.fase, x.n);
  for (const f of await arquivosDaRequisicao(reqId, true)) {
    const ext = f.mime === "application/pdf" ? "pdf" : f.mime === "image/png" ? "png" : "jpg";
    const k = (jaPorFase.get(f.fase) ?? 0) + 1;
    jaPorFase.set(f.fase, k);
    const base: Record<string, string> = { referencia: "foto_referencia", recebida: "peca_recebida", instalada: "peca_instalada", plaqueta: "plaqueta", horimetro: "horimetro_hodometro" };
    const nome = `${f.fase === "peca" ? `peca_item${f.item_ordem ?? 0}` : base[f.fase] ?? f.fase}_${k}.${ext}`;
    const r = await csa.anexar(empresa, cod, nome, f.mime, f.bytes.toString("base64"));
    if (r.ok && r.dados.ok) { n++; await query("UPDATE public.exec_evidencias SET anexado_omie_em=now() WHERE id=$1", [f.id]); }
    else await logSystem("executivo", "warn", "Foto não anexada no Omie", { cod, evidencia: f.id, erro: r.ok ? r.dados.erro : r.erro });
  }
  return n;
}

async function minhas(fone: string, n: Numero): Promise<void> {
  const r = await query<{ ref: string; cod_omie: string; itens: Item[]; projeto_nome: string; etapa: string; situacao: Situacao | null; criado_em: Date; recebida_em: Date | null; instalada_em: Date | null }>(
    "SELECT ref, cod_omie, itens, projeto_nome, etapa, situacao, criado_em, recebida_em, instalada_em FROM public.exec_requisicoes WHERE fone=$1 AND (NOT encerrada OR instalada_em IS NULL OR criado_em > now() - interval '7 days') AND etapa <> 'cancelada' OR (fone=$1 AND etapa='cancelada' AND criado_em > now() - interval '7 days') ORDER BY criado_em DESC LIMIT 8", [fone]);
  if (!r.rowCount) return void (await botoes(fone, "Você não tem requisição em andamento agora.", [{ id: "req:nova", titulo: "Nova requisição" }]));
  const l = r.rows.map((x) => `• ${resumoCurto(x.itens)} (${obraCurta(x.projeto_nome || "")})\n   ${descreverEtapa(x.situacao, x.etapa)}${x.instalada_em ? " · 🔧 peça instalada" : x.recebida_em ? " · 📦 peça recebida" : ""}`);
  const canc = r.rows.filter((x) => x.etapa === "requisicao").length;
  await botoes(fone, `Suas requisições:\n\n${l.join("\n\n")}`, [{ id: "req:nova", titulo: "Nova requisição" }, ...(canc ? [{ id: "req:cancelar_uma", titulo: "Cancelar uma" }] : [])]);
  void n;
}

function descreverEtapa(s: Situacao | null, etapa: string): string {
  const p = s?.pedido;
  switch (etapa) {
    case "requisicao": return "📋 No Compras, em cotação";
    case "pedido": return `🧾 Pedido ${p?.numero} · ${p?.fornecedor ?? ""} · ${reais(p?.valor)}`;
    case "aprovacao": return `⏳ Pedido ${p?.numero} em aprovação${s?.chamado?.aguardando ? ` (com ${s.chamado.aguardando})` : ""}`;
    case "financeiro": return `🏦 Pedido ${p?.numero} aprovado, no Financeiro para pagamento`;
    case "pago": return `💰 Pedido ${p?.numero} pago`;
    case "solucionado": return `✔️ Pedido ${p?.numero} concluído`;
    case "removida": return "🗑️ Retirada do Omie pelo Compras";
    case "cancelada": return "🚫 Cancelada por você";
    default: return "📋 No Compras";
  }
}

// ---------------------------------------------------------------- acompanhamento

/** O que mudou entre duas situações, em frases curtas para o requisitante. */
export function mudancas(antes: Situacao | null, agora: Situacao): { frases: string[]; pago: boolean; encerrar: boolean } {
  const frases: string[] = [];
  const a = antes;
  const p = agora.pedido;
  // 09/12/2026: item novo com a fiscal. Quem pediu fica sabendo quando é cadastrado (e ligado à requisição) ou recusado, sem precisar perguntar
  if (a?.cadastro) {
    const antes = new Map(a.cadastro.map((c) => [c.item, c.situacao]));
    for (const c of agora.cadastro ?? []) {
      const era = antes.get(c.item);
      if (era === c.situacao || (era !== "pendente" && era !== "erro")) continue;
      if (c.situacao === "criado" || c.situacao === "existente") frases.push(`✅ A fiscal cadastrou a peça: *${c.descricao}* (cód. ${c.codigo}). Já está na requisição, o Compras segue com ela.`);
      else if (c.situacao === "recusado") frases.push(`⚠️ A fiscal não cadastrou "${c.pedido}"${c.motivo ? `: ${c.motivo}` : ""}. Me mande mais detalhes (foto da peça ou da plaqueta, código) que eu reenvio.`);
    }
  }
  if (p && !a?.pedido) frases.push(`🧾 Virou o *pedido ${p.numero}* com ${p.fornecedor ?? "o fornecedor"}, ${reais(p.valor)}.`);
  if (agora.chamado && !a?.chamado) frases.push(`📨 O pedido entrou na CSA para aprovação.`);
  const antigas = new Map((a?.chamado?.aprovacoes ?? []).map((x) => [x.id, x.situacao]));
  for (const ap of agora.chamado?.aprovacoes ?? []) {
    if (antigas.get(ap.id) === ap.situacao) continue;
    if (ap.situacao === "aprovada") frases.push(`✅ Aprovado por ${ap.quem}.`);
    if (ap.situacao === "recusada") frases.push(`↩️ ${ap.quem} devolveu${ap.comentario ? `: "${ap.comentario.slice(0, 200)}"` : "."}`);
  }
  if (agora.chamado?.pendente && !a?.chamado?.pendente) frases.push("✏️ O pedido voltou para ajuste no Compras.");
  if (agora.etapa === "financeiro" && a?.etapa !== "financeiro") frases.push("🏦 Aprovado por todos. Agora está com o Financeiro para pagamento.");
  const pago = agora.etapa === "pago" && a?.etapa !== "pago";
  if (pago) frases.push("💰 *Pago!* Segue o comprovante.");
  if (agora.etapa === "solucionado" && a?.etapa !== "solucionado") frases.push("✔️ O Financeiro concluiu o pedido.");
  if (agora.etapa === "removida" && a?.etapa !== "removida" && !p) frases.push("🗑️ O Compras retirou essa requisição do Omie. Se ainda precisar, me chame.");
  return { frases, pago, encerrar: agora.etapa === "pago" || agora.etapa === "removida" || agora.etapa === "solucionado" };
}

export async function rodadaRequisicoes(): Promise<Record<string, unknown>> {
  const notas = await enviarNotas().catch(() => 0);
  const abertas = await query<{ id: number; ref: string; fone: string; empresa: string; cod_omie: string; itens: Item[]; projeto_nome: string; etapa: string; situacao: Situacao | null; janela: boolean; comprovante_entregue: boolean }>(
    `SELECT r.id, r.ref, r.fone, r.empresa, r.cod_omie, r.itens, r.projeto_nome, r.etapa, r.situacao, r.comprovante_entregue,
            COALESCE((SELECT max(criado_em) FROM public.exec_log l WHERE l.fone = r.fone AND l.direcao = 'entrada') > now() - interval '23 hours 30 minutes', false) AS janela
       FROM public.exec_requisicoes r WHERE NOT r.encerrada AND r.cod_omie IS NOT NULL ORDER BY r.id LIMIT 200`);
  if (!abertas.rowCount) {
    const lembretes = await lembrarInstalacao(horarioComercial(), async (f) =>
      (await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND direcao='entrada' AND criado_em > now() - interval '23 hours 30 minutes' LIMIT 1", [f])).rowCount > 0);
    return { requisicoes: 0, lembretes_instalacao: lembretes, notas };
  }
  const r = await csa.situacao(abertas.rows.map((x) => ({ empresa: x.empresa, cod: Number(x.cod_omie) })));
  if (!r.ok) return { erro: r.erro };
  const porCod = new Map(r.dados.situacao.map((s) => [`${s.empresa}|${s.cod}`, s]));
  let avisos = 0;
  for (const x of abertas.rows) {
    const s = porCod.get(`${x.empresa}|${Number(x.cod_omie)}`);
    if (!s || s.etapa === "desconhecida") continue;
    const m = mudancas(x.situacao, s);
    if (m.frases.length) {
      if (!horarioComercial()) continue; // fica para a manhã (a situação só é gravada depois de avisar)
      const corpo = `*${resumoCurto(x.itens)}* · ${obraCurta(x.projeto_nome || "")}\n\n${m.frases.join("\n")}`;
      const chegou = (s.etapa !== "requisicao" && !!s.pedido && (!x.situacao?.pedido || m.pago)) ? [{ id: "rec:chegou", titulo: "A peça chegou" }] : [];
      const ok = x.janela
        ? (chegou.length ? (await botoes(x.fone, corpo + "\n\nQuando a peça chegar, me avise por aqui com a foto dela.", chegou)).ok : (await texto(x.fone, corpo)).ok)
        : (await modelo(x.fone, "exec_requisicao_status", [resumoCurto(x.itens), m.frases.join(" ").replace(/[*_]/g, "").slice(0, 300)], ["ver"])).ok;
      if (!ok) continue;
      avisos++;
      await query("UPDATE public.exec_requisicoes SET situacao=$2::jsonb, etapa=$3, avisado_em=now(), encerrada=$4, atualizado_em=now(), numero_omie=COALESCE(numero_omie, $5) WHERE id=$1",
        [x.id, JSON.stringify(s), s.etapa, m.encerrar && s.etapa !== "pago", s.numero ?? null]);
      await gravarFicha(x.id).catch(() => {});
    } else if (JSON.stringify(x.situacao) !== JSON.stringify(s)) {
      await query("UPDATE public.exec_requisicoes SET situacao=$2::jsonb, etapa=$3, atualizado_em=now(), numero_omie=COALESCE(numero_omie, $4) WHERE id=$1", [x.id, JSON.stringify(s), s.etapa, s.numero ?? null]);
      await gravarFicha(x.id).catch(() => {});
    }
    // pago: o comprovante vai dentro da janela de 24 h (fora dela, assim que a pessoa responder ao aviso)
    if (s.etapa === "pago" && !x.comprovante_entregue && (x.janela || m.frases.length === 0) && horarioComercial()) {
      const janela = x.janela || (await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND direcao='entrada' AND criado_em > now() - interval '23 hours'", [x.fone])).rowCount > 0;
      if (!janela) continue;
      let enviados = 0;
      for (const c of s.chamado?.comprovantes ?? []) {
        const arq = await csaComprovante(x.empresa, Number(x.cod_omie), c.id);
        if (arq && (await documento(x.fone, arq.bytes, arq.mime, arq.nome, `Comprovante · pedido ${s.pedido?.numero ?? ""}`, null)).ok) enviados++;
      }
      if (enviados) await query("UPDATE public.exec_requisicoes SET comprovante_entregue=true, encerrada=true, atualizado_em=now() WHERE id=$1", [x.id]);
    }
  }
  const lembretes = await lembrarInstalacao(horarioComercial(), async (f) =>
    (await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND direcao='entrada' AND criado_em > now() - interval '23 hours 30 minutes' LIMIT 1", [f])).rowCount > 0);
  return { requisicoes: abertas.rowCount, avisos, lembretes_instalacao: lembretes, notas };
}

/** Diagnóstico (linha de comando): o que a IA entende de uma mensagem, sem conversar com ninguém. */
export async function ensaiarExtracao(msg: string, perfil: "engenharia" | "manutencao"): Promise<unknown> {
  return extrair(vazio(), msg, PERFIS[perfil]);
}

usarAnexador(anexarNoOmie);
usarAnexadorInfo(anexarNoOmie);
