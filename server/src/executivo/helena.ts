// Helena, secretária executiva do Inframais Executivo (30/11/2026, despacho pelo WhatsApp).
//
// Tudo dentro do WhatsApp, sem link externo e sem enxurrada:
//   1. Ela avisa em UMA mensagem humana (escrita pela IA a partir dos fatos) com [Despachar agora] [Só os críticos] [Mais tarde].
//   2. No despacho, mostra UM pedido por vez com [Aprovar] [Recusar] [Mais opções]; "Mais opções" abre o menu nativo
//      (Pedir ajuste, Ver documentos, Ver detalhes, Pular, Parar). Recusa e ajuste oferecem motivos prontos no menu, ou ele escreve/fala.
//   3. Depois de cada decisão: confirmação de uma linha e o próximo. No fim, "mesa limpa" com o resumo.
//
// Segurança (é dinheiro): quem pode usar é decidido pela CSA a cada mensagem; decidir só por botão/menu que carrega o id da
// aprovação (ou o motivo pedido logo depois); a IA só conversa. A CSA confere tudo de novo (travas). Tudo fica em exec_log.

import { query } from "../db";
import { logger } from "../logger";
import { transcrever } from "./ouvir";
import { getSetting } from "../lib/settings";
import { csa, csaAnexo, csaConfigurada, type Contato, type Pedido } from "./csa";
import { audio, botoes, documento, menu, modelo, registrar, texto } from "./envio";
import { ajusteVoz, sintetizar } from "./voz";
import { confirmar, ehEquipe, lembrarFoneWa, novoCodigo, numeroDe, type Numero } from "./numeros";
import { atenderEquipe, rodadaEquipeSegura } from "./equipe";
import { atenderGerente, rodadaGerente } from "./mgerente";
import { atenderFiscal, rodadaFiscal } from "./fiscal";
import { atenderRequisitante, rodadaRequisicoes, type Midia } from "./requisicao";
import { perguntar, type Saida } from "./ia";
import { REGRAS_ESCRITA } from "./estilo";

export const NOME = "CSA-Infra+";
const FUSO = "America/Campo_Grande";
const MOTIVO_MIN = 30;
const LEMBRETE_CRITICO_MIN = 90;
const MAX_LEMBRETES = 4;
const RESUMOS = ["08:00", "13:00", "17:30"];
const INTERVALO_AVISOS_MIN = 10;
const DESPACHO_PAUSA_MIN = 20; // durante um despacho, a rodada não interrompe

const TRATAMENTO: Record<number, string> = { 67: "Sr. Sérgio" };

const MOTIVOS: Record<"recusar" | "ajuste", string[]> = {
  recusar: ["Valor acima do esperado", "Precisa de outro orçamento", "Não é prioridade agora", "Já temos esse item"],
  ajuste: ["Mandar mais um orçamento", "Negociar o valor", "Detalhar a necessidade", "Corrigir obra/centro de custo"],
};

export interface Entrada {
  fone: string;
  wamid: string;
  tipo: "texto" | "botao" | "audio" | "midia" | "outro";
  texto?: string;
  botao?: string;
  audio?: { base64: string; mime: string };
  midia?: Midia;
}

// ---------------------------------------------------------------- relógio e formatos

const relogio = () => (process.env.EXEC_RELOGIO_TESTE ? new Date(process.env.EXEC_RELOGIO_TESTE + ":00-04:00") : new Date());
function horaLocal(d = relogio()): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
}
function dataLocal(d = relogio()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
const horarioComercial = () => { const h = horaLocal(); return h >= "06:30" && h < "22:00"; };
const cumprimento = () => { const h = horaLocal(); return h < "12:00" ? "Bom dia" : h < "18:00" ? "Boa tarde" : "Boa noite"; };

const reais = (v: number | null) => (v === null || v === undefined ? "valor não informado"
  : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }).replace(/\s/g, " "));
function reaisFalado(v: number | null): string {
  if (v === null || v === undefined) return "sem valor";
  if (v >= 1_000_000) { const m = v / 1_000_000; return `R$ ${m.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} ${m >= 2 ? "milhões" : "milhão"}`; }
  if (v >= 10_000) return `R$ ${Math.round(v / 1000)} mil`;
  if (v >= 1_000) return `R$ ${(v / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil`;
  return `R$ ${Math.round(v)}`;
}
function haQuanto(desde: string | null, agora: string): string {
  if (!desde) return "";
  const min = Math.max(0, Math.round((Date.parse(agora.replace(" ", "T")) - Date.parse(desde.replace(" ", "T"))) / 60000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} dias`;
}
const agoraTexto = () => `${dataLocal()} ${horaLocal()}:00`;
const ordem = (a: Pedido, b: Pedido) => b.nivel - a.nivel || String(a.aguardando_desde).localeCompare(String(b.aguardando_desde));
const nome = (c: { id?: number; glpi_id?: number; primeiro_nome?: string; nome: string }) =>
  TRATAMENTO[c.id ?? c.glpi_id ?? 0] ?? (c.primeiro_nome || c.nome.split(/\s+/)[0]);
const fornecedorCurto = (f: string | null) => (f || "Fornecedor não informado").replace(/\s+(LTDA|S\/?A|ME|EPP|EIRELI)\.?$/i, "").replace(/^\d[\d./-]+\s+/, "").trim();
const NIVEL: Record<number, string> = { 5: "🔴 Crítico", 4: "🟠 Emergencial", 3: "🟡 Prioritário", 2: "🟢 Programado" };
const obraCurta = (o: string | null) => (o || "").replace(/^[\d.]+\s*-\s*/, "").replace(/^CT\s*[\d/]+\s*-\s*/i, "").trim();

function fatos(lista: Pedido[], agora: string) {
  const ord = [...lista].sort(ordem);
  const maior = [...lista].sort((a, b) => (b.valor ?? 0) - (a.valor ?? 0))[0];
  const antigo = [...lista].sort((a, b) => String(a.aguardando_desde).localeCompare(String(b.aguardando_desde)))[0];
  const p = (x?: Pedido) => x && ({ fornecedor: fornecedorCurto(x.fornecedor), valor: reaisFalado(x.valor), obra: obraCurta(x.obra), criticidade: x.criticidade,
    pedido_por: x.solicitante.join(", "), esperando_ha: haQuanto(x.aguardando_desde, agora) });
  return { total: lista.length, criticos: ord.filter((x) => x.nivel >= 4).length, soma_total: reaisFalado(lista.reduce((s, x) => s + (x.valor ?? 0), 0)),
    mais_urgente: p(ord[0]), maior_valor: p(maior), mais_antigo: p(antigo) };
}

// ---------------------------------------------------------------- voz (IA), sempre com texto pronto de reserva

const PERSONA = `Você é o ${NOME}, o atendimento da diretoria do Grupo Inframais para aprovações da CSA (construção pesada e obras em MS), escrevendo no WhatsApp.
Jeito: experiente, cordial e discreto, que conhece o chefe e respeita o tempo dele. Escreve como gente no WhatsApp:
frases curtas e naturais, sem listas, sem títulos, sem negrito, no máximo um emoji e só se couber. Não fique se apresentando como robô ou IA; se precisar se identificar, "aqui é o CSA-Infra+".
Fala com {QUEM}. Quando cumprimentar, use o nome exatamente assim (ex.: "Boa tarde, {QUEM}."); no resto, "o senhor" (se for o Caio, da TI, que está testando, use "você").
Use SOMENTE os fatos dados; valores como vierem (ex.: "R$ 64 mil"). Nunca invente número, nome, obra ou prazo.
Não repita todos os fatos: escolha o que importa para ele decidir (urgência, valor alto, tempo parado). Máximo de 3 frases.
Não termine com pergunta genérica tipo "posso ajudar em algo mais?". Não fale de botões nem de links.

${REGRAS_ESCRITA}`;

async function falar(quem: string, situacao: string, dados: unknown, reserva: string): Promise<string> {
  const out = await perguntar(PERSONA.replace("{QUEM}", quem), `Situação: ${situacao}\nFatos: ${JSON.stringify(dados)}\nEscreva só a mensagem.`, false);
  const t = out?.texto?.trim().replace(/\s[—–]\s/g, ", ").replace(/[—–]/g, ", ");
  if (!t || t.length > 700 || /\{|\}|\bjson\b/i.test(t)) return reserva;
  return t;
}

// ---------------------------------------------------------------- contatos

const cacheContato = new Map<string, { c: Contato; ate: number }>();
async function contatoDe(fone: string): Promise<Contato | null | "fora"> {
  const m = cacheContato.get(fone);
  if (m && m.ate > Date.now()) return m.c;
  const r = await csa.contato(fone);
  if (!r.ok && r.status !== 404) return "fora";
  if (!r.ok) return null;
  cacheContato.set(fone, { c: r.dados, ate: Date.now() + 5 * 60_000 });
  return r.dados;
}

async function marcarAvisado(fone: string, p: Pedido): Promise<void> {
  await query(
    `INSERT INTO public.exec_avisos (fone, validacao, ticket, nivel) VALUES ($1,$2,$3,$4)
     ON CONFLICT (fone, validacao) DO UPDATE SET ultimo_em = now(), vezes = exec_avisos.vezes + 1, resolvido_em = NULL`,
    [fone, p.validacao, p.id, p.nivel]);
}

/** Com a voz ligada no painel, a fala da Helena vai como mensagem de voz. false: não deu (segue no texto). */
async function emVoz(fone: string, fala: string, ticket: number | null = null): Promise<boolean> {
  if (!(await ajusteVoz()).ativa) return false;
  const ogg = await sintetizar(fala, "ogg");
  return ogg ? (await audio(fone, ogg, fala, ticket)).ok : false;
}

/** Linha curta para ir com os botões quando a fala foi por áudio. */
function linhaCurta(f: { total: number; criticos: number; soma_total: string }): string {
  return `${f.total} pedido${f.total > 1 ? "s" : ""}${f.criticos ? ` · ${f.criticos} crítico${f.criticos > 1 ? "s" : ""}` : ""} · ${f.soma_total}`;
}

/** Convite para despachar: a fala (texto ou áudio) e os botões. */
async function convite(fone: string, corpo: string, criticos: number, curta?: string, extra = ""): Promise<boolean> {
  const b = [{ id: "desp:todos", titulo: "Despachar agora" }];
  if (criticos > 0) b.push({ id: "desp:crit", titulo: "Só os críticos" });
  b.push({ id: "desp:depois", titulo: "Mais tarde" });
  if (curta && (await emVoz(fone, corpo))) return (await botoes(fone, curta + extra, b)).ok;
  return (await botoes(fone, corpo + extra, b)).ok;
}

// ---------------------------------------------------------------- o pedido na conversa

function cartao(p: Pedido, agora: string, posicao?: string): string {
  const l: string[] = [];
  l.push(`*${fornecedorCurto(p.fornecedor)}* · ${reais(p.valor)}`);
  const onde = [obraCurta(p.obra), p.solicitante.length ? `pedido por ${p.solicitante.join(", ")}` : ""].filter(Boolean).join(" · ");
  if (onde) l.push(onde);
  if (p.equipamento || p.prefixo) l.push([p.prefixo, p.equipamento].filter(Boolean).join(" · "));
  l.push(`${NIVEL[p.nivel] ?? "🟡"}${p.aguardando_desde ? ` · esperando há ${haQuanto(p.aguardando_desde, agora)}` : ""}`);
  const desc = (p.descricao || "").replace(/\s+/g, " ").trim();
  if (desc) l.push("", `_${desc.length > 220 ? desc.slice(0, 219) + "…" : desc}_`);
  const cot = (p as unknown as { cotacao?: { cotacoes?: unknown[]; mais_barato_nao_escolhido?: boolean } }).cotacao;
  if (cot?.cotacoes && cot.cotacoes.length > 1) l.push(`${cot.cotacoes.length} orçamentos · ${cot.mais_barato_nao_escolhido ? "⚠️ não é o mais barato" : "escolhido o melhor preço"}`);
  if (posicao) l.push("", posicao);
  return l.join("\n");
}

async function mostrar(fone: string, p: Pedido, agora: string, posicao?: string, abertura?: string): Promise<boolean> {
  const corpo = (abertura ? abertura + "\n\n" : "") + cartao(p, agora, posicao);
  const b = [];
  if (p.pode.aprovar) b.push({ id: `apv:${p.id}:${p.validacao}`, titulo: "✅ Aprovar" });
  if (p.pode.recusar) b.push({ id: `rec:${p.id}:${p.validacao}`, titulo: "❌ Recusar" });
  b.push({ id: `mais:${p.id}:${p.validacao}`, titulo: "Mais opções" });
  const r = await botoes(fone, corpo, b, p.id);
  if (r.ok) await marcarAvisado(fone, p);
  return r.ok;
}

// ---------------------------------------------------------------- despacho (um por vez)

interface Despacho { filtro: string; pulados: number[]; decididos: number; aprovado_valor: string }
async function despacho(fone: string): Promise<Despacho | null> {
  const r = await query<Despacho>("SELECT filtro, pulados, decididos, aprovado_valor FROM public.exec_despacho WHERE fone=$1 AND atualizado_em > now() - interval '6 hours'", [fone]);
  return r.rows[0] ?? null;
}

async function iniciarDespacho(fone: string, filtro: "todos" | "criticos"): Promise<void> {
  await query(`INSERT INTO public.exec_despacho (fone, filtro) VALUES ($1,$2)
    ON CONFLICT (fone) DO UPDATE SET filtro=$2, pulados='{}', decididos=0, aprovado_valor=0, iniciado_em=now(), atualizado_em=now()`, [fone, filtro]);
  await proximo(fone);
}

async function proximo(fone: string, aberturaExtra?: string): Promise<void> {
  const d = await despacho(fone);
  const r = await csa.pendencias(fone);
  if (!r.ok) return void (await texto(fone, "A CSA não me respondeu agora. Me chama de novo daqui a pouco."));
  const agora = (r.dados as unknown as { agora?: string }).agora || agoraTexto();
  const todos = [...r.dados.pendencias].sort(ordem);
  const filtro = d?.filtro ?? "todos";
  const pulados = new Set(d?.pulados ?? []);
  const fila = todos.filter((p) => (filtro === "criticos" ? p.nivel >= 4 : true) && !pulados.has(p.validacao));
  if (!fila.length) {
    await query("DELETE FROM public.exec_despacho WHERE fone=$1", [fone]);
    const feitos = d?.decididos ?? 0;
    const valor = Number(d?.aprovado_valor ?? 0);
    const resto = todos.filter((p) => !pulados.has(p.validacao) || filtro === "todos").length;
    let fim = feitos ? `Pronto, ${feitos === 1 ? "1 decisão" : `${feitos} decisões`}${valor ? ` (${reaisFalado(valor)} aprovados)` : ""}.` : "";
    if (filtro === "criticos" && todos.some((p) => p.nivel < 4)) {
      const outros = todos.filter((p) => p.nivel < 4).length;
      fim += ` Críticos resolvidos. Ainda ${outros === 1 ? "tem 1 pedido" : `tem ${outros} pedidos`} sem urgência.`;
      return void (await botoes(fone, ((aberturaExtra ? aberturaExtra + "\n\n" : "") + fim).trim(), [{ id: "desp:todos", titulo: "Ver os outros" }, { id: "desp:depois", titulo: "Mais tarde" }]));
    }
    if (pulados.size && resto) fim += ` ${pulados.size === 1 ? "Ficou 1 pulado" : `Ficaram ${pulados.size} pulados`} para depois.`;
    else if (!todos.length) fim += " Mesa limpa ✅";
    return void (await texto(fone, ((aberturaExtra ? aberturaExtra + "\n\n" : "") + fim).trim() || "Nada esperando o senhor agora ✅"));
  }
  const p = fila[0];
  await query("UPDATE public.exec_despacho SET atual_ticket=$2, atual_validacao=$3, atualizado_em=now() WHERE fone=$1", [fone, p.id, p.validacao]);
  const feitos = d?.decididos ?? 0;
  await mostrar(fone, p, agora, `${feitos + 1} de ${feitos + fila.length}`, aberturaExtra);
}

// ---------------------------------------------------------------- entrada

export async function atender(e: Entrada): Promise<void> {
  await registrar(e.fone, "entrada", e.tipo, null, e.texto ?? e.botao ?? (e.audio ? "[áudio]" : null));
  if (!csaConfigurada()) return void logger.warn("Executivo: CSA_URL/CSA_CHAVE não configurados");

  // números cadastrados no painel: Engenharia/Manutenção pedem material; Aprovação só vale depois de confirmar o código
  const num = await numeroDe(e.fone);
  if (num) {
    await lembrarFoneWa(num, e.fone);
    if (num.perfil === "engenharia" || num.perfil === "manutencao") {
      let txt = e.texto;
      if (e.tipo === "audio") {
        const t = e.audio ? { text: await transcrever(e.audio.base64, e.audio.mime) } : null;
        if (!t?.text) return void (await texto(e.fone, "Não consegui ouvir esse áudio agora. Pode escrever?"));
        txt = t.text;
        await registrar(e.fone, "entrada", "transcricao", null, txt);
      }
      return void (await atenderRequisitante(num, { fone: e.fone, wamid: e.wamid, tipo: e.tipo, texto: txt, botao: e.botao, midia: e.midia }));
    }
    if (ehEquipe(num.perfil)) return void (await atenderEquipe(num, { fone: e.fone, tipo: e.tipo, texto: e.texto, botao: e.botao }));
    if (num.perfil === "fiscal") return void (await atenderFiscal(num, { fone: e.fone, tipo: e.tipo, texto: e.texto, botao: e.botao }));
    if (num.perfil === "manutencao_gestor") {
      let txt = e.texto;
      if (e.tipo === "audio" && e.audio) {
        txt = (await transcrever(e.audio.base64, e.audio.mime)) || "";
        if (txt) await registrar(e.fone, "entrada", "transcricao", null, txt);
      }
      return void (await atenderGerente(num, { fone: e.fone, tipo: e.tipo, texto: txt, botao: e.botao }));
    }
    if (num.perfil === "aprovacao" && !num.confirmado_em) return void (await confirmarAprovador(num, e));
  }
  if (e.tipo === "midia") return void (await texto(e.fone, "Por aqui eu leio texto e áudio; arquivos não."));

  const c = await contatoDe(e.fone);
  if (c === "fora") return void (await texto(e.fone, "Estou sem acesso à CSA agora há pouco. Me chama de novo em alguns minutos?"));
  if (!c || !c.habilitado) {
    const ja = await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND direcao='saida' AND criado_em > now() - interval '1 day' LIMIT 1", [e.fone]);
    if (!ja.rowCount) await texto(e.fone, "Olá. Este é o canal interno da diretoria do Grupo Inframais, e este número não está habilitado. Se precisar, fale com a TI.");
    return;
  }
  const r0 = await query<{ inserido: boolean }>(
    `INSERT INTO public.exec_contatos (fone, glpi_id, nome, ultima_msg_em) VALUES ($1,$2,$3,now())
     ON CONFLICT (fone) DO UPDATE SET glpi_id=$2, nome=$3, ultima_msg_em=now(), atualizado_em=now() RETURNING (xmax = 0) AS inserido`,
    [e.fone, c.id, c.nome]);
  const primeiraVez = Boolean(r0.rows[0]?.inserido);

  let msg = (e.texto ?? "").trim();
  let veioDeAudio = false;
  if (e.tipo === "audio") {
    const t = e.audio ? { text: await transcrever(e.audio.base64, e.audio.mime) } : null;
    if (!t?.text) return void (await texto(e.fone, "Não consegui ouvir esse áudio agora. Pode escrever?"));
    msg = t.text.trim();
    veioDeAudio = true;
    await registrar(e.fone, "entrada", "transcricao", null, msg);
  }

  if (primeiraVez) return void (await boasVindas(e.fone, c));
  if (e.tipo === "botao" && e.botao) return void (await botao(e, e.botao));

  // motivo pendente (tocou Recusar/Pedir ajuste)
  const est = await query<{ acao: "recusar" | "ajuste"; ticket: number; validacao: number }>(
    "SELECT acao, ticket, validacao FROM public.exec_estado WHERE fone=$1 AND expira_em > now()", [e.fone]);
  if (est.rowCount && msg) {
    await query("DELETE FROM public.exec_estado WHERE fone=$1", [e.fone]);
    const s = est.rows[0];
    if (/^(cancel|deixa|volta)/i.test(msg)) return void (await voltarAoPedido(e.fone, s.ticket));
    return void (await decidir(e, s.acao, s.ticket, s.validacao, msg, veioDeAudio));
  }
  if (!msg) return;
  await conversa(e, c, msg);
}

/** Número de aprovação cadastrado no painel: a própria pessoa devolve o código antes de poder aprovar. */
async function confirmarAprovador(n: Numero, e: Entrada): Promise<void> {
  const msg = (e.texto ?? "").replace(/\D/g, "");
  const valido = n.codigo && n.codigo_enviado_em && Date.now() - new Date(n.codigo_enviado_em).getTime() < 24 * 3600_000;
  if (valido && msg.includes(n.codigo!)) {
    const v = await csa.vincular(e.fone, n.glpi_id ?? 0);
    await registrar(e.fone, "acao", "confirmar_aprovador", null, n.glpi_nome, v.ok ? v.dados : { erro: v.erro });
    // 04/12/2026: a CSA só liga o número depois que a própria pessoa (ou a TI) confirma lá, logada
    if (v.ok && !v.dados.ok && (v.dados as { pendente?: boolean }).pendente) {
      await confirmar(n);
      cacheContato.delete(e.fone);
      return void (await texto(e.fone, `Código certo ✅ Falta um passo: ${v.dados.erro}`));
    }
    if (!v.ok || !v.dados.ok) return void (await texto(e.fone, `Não consegui confirmar agora (${v.ok ? v.dados.erro : v.erro}). Fale com a TI.`));
    await confirmar(n);
    cacheContato.delete(e.fone);
    const c = await contatoDe(e.fone);
    await texto(e.fone, `Confirmado ✅ Este número agora aprova pedidos da CSA em nome de ${n.glpi_nome ?? n.nome}.`);
    if (c && c !== "fora" && c.habilitado) {
      await query(`INSERT INTO public.exec_contatos (fone, glpi_id, nome, ultima_msg_em) VALUES ($1,$2,$3,now())
        ON CONFLICT (fone) DO UPDATE SET glpi_id=$2, nome=$3, ultima_msg_em=now(), atualizado_em=now()`, [e.fone, c.id, c.nome]);
      await boasVindas(e.fone, c);
    }
    return;
  }
  // código recente E que chegou de fato (a pessoa tinha escrito nas 24 h antes do envio; fora disso a Meta recusa)
  if (valido && Date.now() - new Date(n.codigo_enviado_em!).getTime() < 10 * 60_000) {
    const chegou = await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND direcao='entrada' AND criado_em < $2 AND criado_em > $2::timestamptz - interval '24 hours' LIMIT 1",
      [e.fone, n.codigo_enviado_em]);
    if (chegou.rowCount) return void (await texto(e.fone, "Para ativar, responda com o código de 6 números que mandei acima."));
  }
  const codigo = await novoCodigo(n);
  await registrar(e.fone, "saida", "codigo_aprovador", null, `código enviado (…${codigo.slice(-2)})`);
  await texto(e.fone, `Olá! Este número foi cadastrado no CSA-Infra+ para *aprovar pedidos da CSA em nome de ${n.glpi_nome ?? n.nome}*.\n\nPara confirmar que é você, responda com o código: *${codigo}*\n\nSe não foi você que pediu, ignore esta mensagem.`);
}

async function boasVindas(fone: string, c: Contato): Promise<void> {
  const r = await csa.pendencias(fone);
  const lista = r.ok ? r.dados.pendencias : [];
  for (const p of lista) await marcarAvisado(fone, p);
  const quem = nome(c);
  const ensaio = c.ensaio ? `\n\n_(Teste: você vê os pedidos de ${c.como_nome || "da diretoria"} e nada do que decidir é gravado.)_` : "";
  const f = fatos(lista, r.ok ? (r.dados as unknown as { agora: string }).agora : agoraTexto());
  const reserva = lista.length
    ? `${cumprimento()}, ${quem}. Aqui é o CSA-Infra+, que vai cuidar das suas aprovações por aqui. Tem ${f.total} pedido${f.total > 1 ? "s" : ""} esperando o senhor${f.criticos ? `, ${f.criticos} crítico${f.criticos > 1 ? "s" : ""}` : ""}; o mais urgente é da ${f.mais_urgente?.fornecedor}, ${f.mais_urgente?.valor}.`
    : `${cumprimento()}, ${quem}. Aqui é o CSA-Infra+, que vai cuidar das suas aprovações por aqui. Agora não tem nada esperando o senhor.`;
  const corpo = await falar(quem, `Primeira conversa: ela se apresenta em uma frase (vai cuidar das aprovações da CSA pelo WhatsApp) e conta o que está esperando por ele. Agora são ${horaLocal()} (${cumprimento()}).`,
    lista.length ? f : { total: 0 }, reserva);
  if (lista.length) await convite(fone, corpo, f.criticos, linhaCurta(f), ensaio);
  else if (!(await emVoz(fone, corpo))) await texto(fone, corpo + ensaio);
}

async function voltarAoPedido(fone: string, ticket: number): Promise<void> {
  const p = await csa.pedido(fone, ticket);
  if (!p.ok || !p.dados.validacao) return void (await proximo(fone));
  await mostrar(fone, p.dados, agoraTexto(), undefined, "Tudo bem, deixei como estava.");
}

async function botao(e: Entrada, id: string): Promise<void> {
  if (id === "ver" || id === "desp:todos") return void (await iniciarDespacho(e.fone, "todos"));
  if (id === "desp:crit") return void (await iniciarDespacho(e.fone, "criticos"));
  if (id === "desp:depois" || id === "parar") {
    await query("DELETE FROM public.exec_despacho WHERE fone=$1", [e.fone]);
    const r = await csa.pendencias(e.fone);
    const n = r.ok ? r.dados.pendencias.length : 0;
    return void (await texto(e.fone, n ? `Combinado. Ficam ${n === 1 ? "1 pedido" : `${n} pedidos`} esperando; quando quiser, é só me chamar.` : "Combinado."));
  }
  if (id === "cancelar") {
    const s = await query<{ ticket: number }>("DELETE FROM public.exec_estado WHERE fone=$1 RETURNING ticket", [e.fone]);
    return void (s.rows[0] ? await voltarAoPedido(e.fone, s.rows[0].ticket) : await texto(e.fone, "Tudo bem."));
  }
  let m = /^(apv|rec|ajt|mais|pul):(\d+):(\d+)$/.exec(id);
  if (m) {
    const [, op, t, v] = m;
    const ticket = Number(t), validacao = Number(v);
    if (op === "apv") return void (await decidir(e, "aprovar", ticket, validacao, "", false));
    if (op === "pul") {
      await query(`INSERT INTO public.exec_despacho (fone, pulados) VALUES ($1, ARRAY[$2]::int[])
        ON CONFLICT (fone) DO UPDATE SET pulados = array_append(exec_despacho.pulados, $2), atualizado_em=now()`, [e.fone, validacao]);
      return void (await proximo(e.fone));
    }
    const p = await csa.pedido(e.fone, ticket);
    if (!p.ok || p.dados.validacao !== validacao) return void (await seguir(e.fone, "Esse já não está mais com o senhor, alguém resolveu antes."));
    if (op === "mais") {
      const linhas: { id: string; titulo: string; descricao?: string }[] = [];
      if (p.dados.pode.ajuste) linhas.push({ id: `ajt:${ticket}:${validacao}`, titulo: "✏️ Pedir ajuste", descricao: p.dados.recusa_volta_ao_compras ? "Volta para o Alex com o seu comentário" : "Volta para quem pediu" });
      if (p.dados.anexos.length) linhas.push({ id: `doc:${ticket}`, titulo: "📎 Ver documentos", descricao: `${p.dados.anexos.length} anexo${p.dados.anexos.length > 1 ? "s" : ""}: pedido, orçamento…` });
      linhas.push({ id: `det:${ticket}`, titulo: "📝 Ver detalhes", descricao: "Descrição completa, orçamentos e conversa" });
      linhas.push({ id: `pul:${ticket}:${validacao}`, titulo: "⏭️ Pular este", descricao: "Fica para o próximo despacho" });
      linhas.push({ id: "parar", titulo: "⏸️ Parar por agora" });
      return void (await menu(e.fone, `${fornecedorCurto(p.dados.fornecedor)} · ${reais(p.dados.valor)}`, "Escolher", linhas, ticket));
    }
    const acao = op === "rec" ? "recusar" : "ajuste";
    await query(
      `INSERT INTO public.exec_estado (fone, acao, ticket, validacao, expira_em) VALUES ($1,$2,$3,$4, now() + ($5 || ' minutes')::interval)
       ON CONFLICT (fone) DO UPDATE SET acao=$2, ticket=$3, validacao=$4, expira_em=now() + ($5 || ' minutes')::interval`,
      [e.fone, acao, ticket, validacao, String(MOTIVO_MIN)]);
    const linhas: { id: string; titulo: string; descricao?: string }[] = MOTIVOS[acao].map((t, i) => ({
      id: `mot:${acao === "recusar" ? "rec" : "ajt"}:${ticket}:${validacao}:${i}`, titulo: t.slice(0, 24), descricao: t.length > 24 ? t : undefined }));
    linhas.push({ id: "cancelar", titulo: "↩️ Deixa pra lá" });
    const destino = p.dados.recusa_volta_ao_compras ? "Volta para o Alex com o seu comentário." : "Volta para quem pediu.";
    return void (await menu(e.fone, `${acao === "recusar" ? "Recusar" : "Pedir ajuste em"} ${fornecedorCurto(p.dados.fornecedor)}: ${acao === "recusar" ? "qual o motivo?" : "o que precisa ajustar?"} Escolha ou escreva (pode ser áudio). ${destino}`,
      "Escolher motivo", linhas, ticket));
  }
  m = /^mot:(rec|ajt):(\d+):(\d+):(\d)$/.exec(id);
  if (m) {
    const acao = m[1] === "rec" ? "recusar" : "ajuste";
    const motivo = MOTIVOS[acao][Number(m[4])];
    await query("DELETE FROM public.exec_estado WHERE fone=$1", [e.fone]);
    if (!motivo) return;
    return void (await decidir(e, acao, Number(m[2]), Number(m[3]), motivo, false));
  }
  m = /^(doc|det):(\d+)$/.exec(id);
  if (m) return void (m[1] === "doc" ? await documentos(e.fone, Number(m[2])) : await detalhes(e.fone, Number(m[2])));
  await texto(e.fone, "Esse botão é de uma conversa antiga. Escreva \"pedidos\" para despachar os de agora.");
}

/** Depois de algo que não deu: segue o despacho, se houver; senão, só avisa. */
async function seguir(fone: string, aviso: string): Promise<void> {
  if (await despacho(fone)) return void (await proximo(fone, aviso));
  await texto(fone, aviso);
}

async function decidir(e: Entrada, acao: "aprovar" | "recusar" | "ajuste", ticket: number, validacao: number, motivo: string, veioDeAudio: boolean): Promise<void> {
  const antes = await csa.pedido(e.fone, ticket);
  const r = await csa.decidir(e.fone, acao, ticket, validacao, motivo, e.wamid);
  await registrar(e.fone, "acao", acao, ticket, motivo || null, r.ok ? r.dados : { erro: r.erro, status: r.status });
  if (!r.ok || !r.dados.ok) {
    const erro = r.ok ? r.dados.erro : r.erro;
    return void (await seguir(e.fone, /não está mais aguardando/i.test(String(erro)) ? "Esse já não está mais com o senhor, alguém resolveu antes." : `Não consegui registrar: ${erro}`));
  }
  const p = antes.ok ? antes.dados : null;
  const quem = p ? `${fornecedorCurto(p.fornecedor)}, ${reaisFalado(p.valor)}` : `chamado ${ticket}`;
  const ouvi = veioDeAudio && motivo ? ` Anotei: "${motivo}".` : "";
  const teste = r.dados.ensaio ? " _(teste, nada gravado)_" : "";
  const linha = acao === "aprovar" ? `✅ Aprovado: ${quem}.${teste}`
    : acao === "recusar" ? `❌ Recusado: ${quem}${r.dados.compras ? `, voltou para ${r.dados.compras}` : ""}.${ouvi}${teste}`
    : `✏️ Ajuste pedido: ${quem}${r.dados.compras ? `, foi para ${r.dados.compras}` : ""}.${ouvi}${teste}`;
  if (!r.dados.ensaio) await query("UPDATE public.exec_avisos SET resolvido_em = now() WHERE fone=$1 AND validacao=$2", [e.fone, validacao]);
  const d = await despacho(e.fone);
  if (d) {
    // no ensaio nada sai da fila de verdade: marca como pulado para seguir adiante
    await query(`UPDATE public.exec_despacho SET decididos = decididos + 1, aprovado_valor = aprovado_valor + $2,
      pulados = CASE WHEN $3 THEN array_append(pulados, $4::int) ELSE pulados END, atualizado_em = now() WHERE fone=$1`,
      [e.fone, acao === "aprovar" ? p?.valor ?? 0 : 0, !!r.dados.ensaio, validacao]);
    return void (await proximo(e.fone, linha));
  }
  await texto(e.fone, linha, ticket);
}

async function documentos(fone: string, ticket: number): Promise<void> {
  const p = await csa.pedido(fone, ticket);
  if (!p.ok) return void (await texto(fone, "Não achei esse pedido entre os que o senhor pode ver."));
  let n = 0;
  for (const a of p.dados.anexos.slice(0, 4)) {
    const arq = await csaAnexo(fone, ticket, a.id);
    if (arq && (await documento(fone, arq.bytes, arq.mime, arq.nome, "", ticket)).ok) n++;
  }
  if (!n) return void (await texto(fone, "Não consegui trazer os documentos agora.", ticket));
  if (p.dados.validacao) await mostrar(fone, p.dados, agoraTexto(), undefined, "Os documentos estão aí em cima.");
}

async function detalhes(fone: string, ticket: number): Promise<void> {
  const r = await csa.pedido(fone, ticket);
  if (!r.ok) return void (await texto(fone, "Não achei esse pedido entre os que o senhor pode ver."));
  const p = r.dados;
  const l: string[] = [];
  if (p.pedido) l.push(`Pedido de compra ${p.pedido} · chamado ${p.id}`);
  if (p.empresa) l.push(`Empresa: ${p.empresa}`);
  if (p.obra) l.push(`Obra: ${p.obra}`);
  if (p.cc) l.push(`Centro de custo: ${p.cc}`);
  const cot = (p as unknown as { cotacao?: { cotacoes?: { fornecedor: string | null; valor: number; escolhido: boolean }[] } }).cotacao;
  if (cot?.cotacoes && cot.cotacoes.length > 1) {
    l.push("", "*Orçamentos*");
    for (const c of cot.cotacoes) l.push(`${c.escolhido ? "▸" : "·"} ${fornecedorCurto(c.fornecedor)}: ${reais(c.valor)}${c.escolhido ? " (escolhido)" : ""}`);
  }
  if (p.descricao) l.push("", p.descricao.slice(0, 900));
  for (const m of p.mensagens.slice(-2)) l.push("", `💬 ${m.de}: ${m.texto.slice(0, 240)}`);
  if (!p.validacao) return void (await texto(fone, l.join("\n"), ticket));
  // detalhes + decisão numa mensagem só
  await mostrar(fone, p, agoraTexto(), undefined, l.join("\n").slice(0, 700));
}

/** "Me dá o resumo": o que está esperando, numa fala só, e o convite para despachar. */
async function resumoNaConversa(fone: string, c: Contato, emAudio: boolean): Promise<void> {
  const r = await csa.resumo(fone);
  if (!r.ok) return void (await texto(fone, "A CSA não me respondeu agora. Me chama de novo daqui a pouco."));
  const agora = (r.dados as unknown as { agora: string }).agora;
  const f = fatos(r.dados.pendencias, agora);
  const quem = nome(c);
  const dados = { ...f, decididos_hoje: r.dados.hoje };
  if (!f.total) {
    const t = await falar(quem, "Ele pediu o resumo. Não há nada esperando por ele; conte o que foi decidido hoje.", dados, "Nada esperando o senhor agora. Tudo em dia ✅");
    if (!(emAudio && (await emVoz(fone, t)))) await texto(fone, t);
    return;
  }
  const corpo = await falar(quem, `Ele pediu o resumo (são ${horaLocal()}). Conte o que foi decidido hoje e o que está esperando, destacando o mais urgente e o mais antigo.`, dados,
    `Hoje foram ${r.dados.hoje.aprovadas} aprovados. Tem ${f.total} pedido${f.total > 1 ? "s" : ""} esperando o senhor${f.criticos ? `, ${f.criticos} crítico${f.criticos > 1 ? "s" : ""}` : ""}; o mais urgente é da ${f.mais_urgente?.fornecedor}, ${f.mais_urgente?.valor}.`);
  if (emAudio && (await emVoz(fone, corpo))) return void (await convite(fone, linhaCurta(f), f.criticos));
  await convite(fone, corpo, f.criticos, linhaCurta(f));
}

async function conversa(e: Entrada, c: Contato, msg: string): Promise<void> {
  const t = msg.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
  if (/^pausar/.test(t)) {
    await query("UPDATE public.exec_contatos SET pausado=true WHERE fone=$1", [e.fone]);
    return void (await texto(e.fone, "Combinado, não mando mais avisos até o senhor pedir. Para voltar, é só escrever \"retomar\"."));
  }
  if (/^retomar/.test(t)) {
    await query("UPDATE public.exec_contatos SET pausado=false WHERE fone=$1", [e.fone]);
    return void (await texto(e.fone, "Pronto, volto a avisar o senhor quando chegar pedido."));
  }
  if (/^(despachar|pedidos?|pendentes?|pendencias?|bora|vamos)\b/.test(t)) return void (await iniciarDespacho(e.fone, "todos"));
  if (/^(criticos?|urgentes?)\b/.test(t)) return void (await iniciarDespacho(e.fone, "criticos"));

  const vozLigada = (await ajusteVoz()).ativa;
  const querAudio = /\b(audio|voz|fala|falando|ouvir)\b/.test(t);
  // pediu o resumo/situação: conta e convida a despachar (em voz, se pediu áudio, se mandou áudio ou se a voz está ligada)
  const cumprimento = /^(oi+|ola|opa|bom dia|boa tarde|boa noite|e ai|helena|csa|csa infra|tudo bem)\b[\s\p{P}\p{Extended_Pictographic}]*\S{0,12}$/u.test(t);
  if (cumprimento || /\b(resumo|situacao|como (es)?ta(mos|o)?|status|o que (tem|temos|falta))\b/.test(t) || (querAudio && vozLigada)) {
    // resumo é fala da Helena: vai em voz quando a voz está ligada
    return void (await resumoNaConversa(e.fone, c, vozLigada || e.tipo === "audio" || querAudio));
  }

  const r = await csa.resumo(e.fone);
  if (!r.ok) return void (await texto(e.fone, "A CSA não me respondeu agora. Me chama de novo daqui a pouco."));
  const agora = (r.dados as unknown as { agora: string }).agora;
  const dados = {
    agora, decididos_hoje: r.dados.hoje, aguardando: r.dados.aguardando,
    pedidos: r.dados.pendencias.map((p) => ({ id: p.id, fornecedor: fornecedorCurto(p.fornecedor), valor: reais(p.valor), empresa: p.empresa, obra: obraCurta(p.obra),
      criticidade: p.criticidade, pedido_por: p.solicitante.join(", "), esperando_ha: haQuanto(p.aguardando_desde, agora), descricao: (p.descricao || "").slice(0, 160) })),
  };
  const sistema = PERSONA.replace("{QUEM}", nome(c)) + `
${vozLigada ? "Você também manda mensagens de voz: se ele pedir áudio, responda normalmente (a sua resposta vai falada)." : "Por enquanto você só escreve; se ele pedir áudio, diga com naturalidade que a sua voz ainda não foi ligada pela TI."}
Agora ele escreveu para você. Responda à mensagem dele com base nos dados abaixo (pedidos esperando a aprovação dele na CSA).
Se ele quiser ver, decidir ou aprovar UM pedido específico (citou fornecedor, obra ou número), responda curto e coloque o id em "foco" (ele recebe o pedido com os botões logo abaixo).
Se ele quiser despachar vários, marque abrir_mesa=true (ele recebe o convite para despachar). Você não aprova nem recusa nada.
Se perguntarem algo fora desses dados, diga com naturalidade que por enquanto você acompanha as aprovações da CSA.
DADOS: ${JSON.stringify(dados)}`;
  const out: Saida | null = await perguntar(sistema, msg, true);
  if (!out) {
    const f = fatos(r.dados.pendencias, agora);
    if (!f.total) return void (await texto(e.fone, "Nada esperando o senhor agora ✅"));
    return void (await convite(e.fone, `Tem ${f.total} pedido${f.total > 1 ? "s" : ""} esperando o senhor${f.criticos ? `, ${f.criticos} crítico${f.criticos > 1 ? "s" : ""}` : ""}.`, f.criticos));
  }
  const alvo = out.foco ? r.dados.pendencias.find((p) => p.id === out.foco) : undefined;
  // ele falou por áudio ou pediu áudio: a resposta vai em áudio (se a voz estiver ligada)
  const voz = (e.tipo === "audio" || querAudio) && (await emVoz(e.fone, out.texto));
  if (alvo) return void (await mostrar(e.fone, alvo, agora, undefined, voz ? undefined : out.texto));
  if (out.abrir_mesa && r.dados.pendencias.length) {
    const f = fatos(r.dados.pendencias, agora);
    return void (voz ? await convite(e.fone, linhaCurta(f), f.criticos) : await convite(e.fone, out.texto, f.criticos, linhaCurta(f)));
  }
  if (!voz) await texto(e.fone, out.texto);
}

// ---------------------------------------------------------------- rodada (a cada minuto): no máximo UMA mensagem por pessoa

export async function rodada(): Promise<Record<string, unknown>> {
  if (!csaConfigurada()) return { csa: "não configurada" };
  if ((await getSetting<{ pausada?: boolean }>("executivo_helena").catch(() => null))?.pausada) return { helena: "pausada no painel" };
  const requisicoes = await rodadaRequisicoes().catch((e) => ({ erro: (e as Error).message }));
  const equipe = await rodadaEquipeSegura();
  const gerente = await rodadaGerente().catch((e) => ({ erro: (e as Error).message }));
  const fiscal = await rodadaFiscal().catch((e) => ({ erro: (e as Error).message }));
  return { aprovacoes: await rodadaAprovacoes(), requisicoes, equipe, gerente, fiscal };
}

async function rodadaAprovacoes(): Promise<Record<string, unknown>> {
  const contatos = await query<{ fone: string; glpi_id: number; nome: string; pausado: boolean; janela: boolean; recente: boolean; despachando: boolean; ultimo_aviso: Date | null }>(
    `SELECT c.fone, c.glpi_id, c.nome, c.pausado,
            (c.ultima_msg_em > now() - interval '23 hours 30 minutes') AS janela,
            (c.ativado_em > now() - interval '2 minutes') AS recente,
            EXISTS (SELECT 1 FROM public.exec_despacho d WHERE d.fone = c.fone AND d.atualizado_em > now() - ($1 || ' minutes')::interval) AS despachando,
            (SELECT max(criado_em) FROM public.exec_log l WHERE l.fone = c.fone AND l.direcao = 'saida') AS ultimo_aviso
       FROM public.exec_contatos c`, [String(DESPACHO_PAUSA_MIN)]);
  const out: Record<string, unknown> = {};
  for (const k of contatos.rows) {
    try {
      out[k.fone.slice(-4)] = k.recente ? { motivo: "acabou de chegar" } : k.despachando ? { motivo: "despachando" } : await rodadaDe(k);
    } catch (e) {
      logger.warn({ err: (e as Error).message }, "Executivo: rodada falhou");
      out[k.fone.slice(-4)] = { erro: (e as Error).message };
    }
  }
  return out;
}

async function rodadaDe(k: { fone: string; glpi_id: number; nome: string; pausado: boolean; janela: boolean; ultimo_aviso: Date | null }): Promise<Record<string, unknown>> {
  const r = await csa.pendencias(k.fone);
  if (!r.ok) return { erro: r.erro };
  const lista = [...r.dados.pendencias].sort(ordem);
  const agora = (r.dados as unknown as { agora?: string }).agora || agoraTexto();
  const vids = lista.map((p) => p.validacao);
  await query("UPDATE public.exec_avisos SET resolvido_em = now() WHERE fone=$1 AND resolvido_em IS NULL AND NOT (validacao = ANY($2::int[]))", [k.fone, vids]);
  if (k.pausado || !horarioComercial()) return { aguardando: lista.length, motivo: k.pausado ? "pausado" : "fora do horário" };
  if (!lista.length) return { aguardando: 0 };

  const ja = await query<{ validacao: number; ultimo_em: Date; vezes: number; resolvido_em: Date | null }>(
    "SELECT validacao, ultimo_em, vezes, resolvido_em FROM public.exec_avisos WHERE fone=$1 AND validacao = ANY($2::int[])", [k.fone, vids]);
  const visto = new Map(ja.rows.map((x) => [x.validacao, x]));
  const novos = lista.filter((p) => !visto.has(p.validacao) || visto.get(p.validacao)!.resolvido_em !== null);
  const lembrar = lista.filter((p) => {
    const v = visto.get(p.validacao);
    return v && v.resolvido_em === null && p.nivel >= 4 && v.vezes < MAX_LEMBRETES && Date.now() - new Date(v.ultimo_em).getTime() > LEMBRETE_CRITICO_MIN * 60_000;
  });
  const h = horaLocal();
  const janelaResumo = RESUMOS.find((x) => h >= x && h < somaMin(x, 15));
  const recente = !!k.ultimo_aviso && Date.now() - new Date(k.ultimo_aviso).getTime() < INTERVALO_AVISOS_MIN * 60_000;
  const criticoNovo = novos.some((p) => p.nivel >= 5);
  const quem = nome({ glpi_id: k.glpi_id, nome: k.nome });
  const f = fatos(lista, agora);

  // janela de 24 h fechada: só modelo aprovado (uma mensagem com o botão Ver)
  if (!k.janela) {
    let modeloNome = "", params: string[] = [], marcar: Pedido[] = [];
    if (novos.length && (!recente || criticoNovo)) {
      marcar = novos;
      if (novos.length === 1) { modeloNome = "exec_novo_pedido"; params = [novos[0].criticidade, fornecedorCurto(novos[0].fornecedor), reais(novos[0].valor), novos[0].empresa || novos[0].titulo]; }
      else modeloNome = "exec_pendencias";
    } else if (lembrar.length && !recente) { modeloNome = "exec_pendencias"; marcar = lembrar; }
    else if (janelaResumo && !recente && (await query("INSERT INTO public.exec_resumos (fone, janela) VALUES ($1,$2) ON CONFLICT DO NOTHING", [k.fone, `${dataLocal()}@${janelaResumo}`])).rowCount) modeloNome = "exec_pendencias";
    if (!modeloNome) return { aguardando: lista.length, enviado: 0 };
    if (modeloNome === "exec_pendencias") params = [quem, String(f.total), String(f.criticos), f.mais_antigo?.esperando_ha ? `há ${f.mais_antigo.esperando_ha}` : "hoje"];
    const ok = (await modelo(k.fone, modeloNome, params, ["ver"])).ok;
    if (ok) for (const p of marcar) await marcarAvisado(k.fone, p);
    return { aguardando: lista.length, enviado: ok ? 1 : 0, modelo: modeloNome };
  }

  if (novos.length && (!recente || criticoNovo)) {
    const n = [...novos].sort(ordem);
    if (n.length === 1) {
      const abertura = await falar(quem, `Chegou agora um pedido novo para ele aprovar. Avise em UMA frase curta, como quem passa um papel para o chefe (o pedido vem logo abaixo, não repita valor nem fornecedor).`,
        fatos(n, agora).mais_urgente, n[0].nivel >= 5 ? "Chegou um pedido crítico agora:" : "Chegou mais um pedido para o senhor:");
      const voz = await emVoz(k.fone, abertura, n[0].id);
      const ok = await mostrar(k.fone, n[0], agora, undefined, voz ? undefined : abertura);
      return { aguardando: lista.length, novos: 1, enviado: ok ? 1 : 0 };
    }
    const corpo = await falar(quem, `Chegaram ${n.length} pedidos novos para ele (${n.filter((x) => x.nivel >= 4).length} críticos). O mais urgente: ${JSON.stringify(fatos(n, agora).mais_urgente)}. Avise em uma ou duas frases.`, f,
      `Chegaram ${n.length} pedidos novos para o senhor; o mais urgente é da ${fornecedorCurto(n[0].fornecedor)}, ${reaisFalado(n[0].valor)}.`);
    const ok = await convite(k.fone, corpo, f.criticos, linhaCurta(f));
    if (ok) for (const p of n) await marcarAvisado(k.fone, p);
    return { aguardando: lista.length, novos: n.length, enviado: ok ? 1 : 0 };
  }
  if (lembrar.length && !recente) {
    const corpo = await falar(quem, `Lembrete gentil: ${lembrar.length === 1 ? "um pedido crítico continua" : `${lembrar.length} pedidos críticos continuam`} parado(s) esperando por ele. O mais urgente: ${JSON.stringify(fatos(lembrar, agora).mais_urgente)}. Sem cobrar, só lembrar.`, f,
      `${quem}, ${lembrar.length === 1 ? "o pedido crítico da " + fornecedorCurto(lembrar[0].fornecedor) + " continua" : `${lembrar.length} pedidos críticos continuam`} esperando o senhor.`);
    const ok = await convite(k.fone, corpo, f.criticos, linhaCurta(f));
    if (ok) for (const p of lembrar) await marcarAvisado(k.fone, p);
    return { aguardando: lista.length, lembretes: lembrar.length, enviado: ok ? 1 : 0 };
  }
  if (janelaResumo && !recente) {
    const ins = await query("INSERT INTO public.exec_resumos (fone, janela) VALUES ($1,$2) ON CONFLICT DO NOTHING", [k.fone, `${dataLocal()}@${janelaResumo}`]);
    if (ins.rowCount) {
      const corpo = await falar(quem, `Resumo do período (${cumprimento()}, são ${h}). Conte o que está esperando por ele, destacando o mais urgente e o mais antigo.`, f,
        `${cumprimento()}, ${quem}. Tem ${f.total} pedido${f.total > 1 ? "s" : ""} esperando o senhor${f.criticos ? `, ${f.criticos} crítico${f.criticos > 1 ? "s" : ""}` : ""}.`);
      const ok = await convite(k.fone, corpo, f.criticos, linhaCurta(f));
      return { aguardando: lista.length, resumo: janelaResumo, enviado: ok ? 1 : 0 };
    }
  }
  return { aguardando: lista.length, enviado: 0 };
}

function somaMin(hhmm: string, min: number): string {
  const [hh, mm] = hhmm.split(":").map(Number);
  const t = hh * 60 + mm + min;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/** Painel ("Ouvir a Helena"): gera a mensagem de agora, sem enviar nada. */
export async function ensaiarVoz(fone: string, quem: string): Promise<string> {
  const r = await csa.pendencias(fone);
  if (!r.ok) return `CSA: ${r.erro}`;
  const f = fatos(r.dados.pendencias, (r.dados as unknown as { agora: string }).agora);
  return falar(quem, `Ela conta, como num resumo do período, o que está esperando por ele agora. Agora são ${horaLocal()} (${cumprimento()}).`, f, "(texto pronto: a IA falhou)");
}

/** Painel: manda o código para um número de aprovação recém-cadastrado (só funciona se a pessoa já escreveu nas últimas 24 h). */
export async function enviarCodigoAprovador(n: Numero, fone: string): Promise<boolean> {
  // fora da janela de 24 h a Meta aceita o envio e recusa depois (erro 131047): nem tenta, e o painel pede o "oi"
  const janela = await query("SELECT 1 FROM public.exec_log WHERE fone = ANY($1::text[]) AND direcao='entrada' AND criado_em > now() - interval '23 hours' LIMIT 1",
    [[fone, n.fone_wa ?? fone]]);
  if (!janela.rowCount) return false;
  const codigo = await novoCodigo(n);
  const r = await texto(fone, `Olá! Este número foi cadastrado no CSA-Infra+ para *aprovar pedidos da CSA em nome de ${n.glpi_nome ?? n.nome}*.\n\nPara confirmar que é você, responda com o código: *${codigo}*\n\nSe não foi você que pediu, ignore esta mensagem.`);
  return r.ok;
}
