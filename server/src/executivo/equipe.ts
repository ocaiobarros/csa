// Cadeia de prazos (01/12/2026): Suprimentos (Alex e equipe) e Financeiro (Daniela e equipe). Quem cuida de cada etapa e o prazo
// vêm da CSA (src/Relogio.php); aqui a Helena:
//   - cobra quem passou do prazo, com o gestor junto desde o primeiro atraso (decisão do usuário), e repete enquanto não andar;
//   - manda ao Alex cada requisição nova para ele escolher quem cuida (por botão);
//   - avisa a pessoa quando um item passa a ser dela (etapa nova = relógio novo);
//   - responde qualquer mensagem da equipe com as pendências da pessoa (e da equipe, para o gestor).
// Mensagens fixas e curtas. Fora da janela de 24 h só vai o modelo exec_cobranca_prazo (quando a Meta aprovar).

import { query } from "../db";
import { logger } from "../logger";
import { cloudConfig } from "../whatsapp/cloud";
import { csa, type ItemRelogio, type PessoaEquipe } from "./csa";
import { botoes, menu, modelo, registrar, texto, type Envio } from "./envio";
import { ehEquipe, type Numero } from "./numeros";

export const MODELO_COBRANCA = "exec_cobranca_prazo";
/** 04/12/2026: no máximo uma cobrança por pessoa neste intervalo, juntando tudo o que venceu (o Alex recebeu 310 em um dia: cada item
 *  P1 repete de hora em hora e os vencimentos são espalhados). */
const COBRANCA_MIN = Math.max(15, Number(process.env.EXEC_COBRANCA_MIN) || 120);
const MAX_LINHAS = 8;
const primeiro = (s: string) => (s || "").split(/\s+/)[0];

/** "40 min", "3h10", "2 dias" */
export function duracao(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} min`;
  if (m < 24 * 60) { const h = Math.floor(m / 60), r = m % 60; return r ? `${h}h${String(r).padStart(2, "0")}` : `${h}h`; }
  const d = Math.floor(m / 1440);
  return `${d} dia${d > 1 ? "s" : ""}`;
}

/** Prazo em texto curto, no horário da CSA: "hoje 16:30", "02/12 08:26". */
export function quando(prazo: string, agora: string): string {
  const hora = prazo.slice(11, 16);
  return prazo.slice(0, 10) === agora.slice(0, 10) ? `hoje ${hora}` : `${prazo.slice(8, 10)}/${prazo.slice(5, 7)} ${hora}`;
}

function linha(x: ItemRelogio, agora: string, comNome = false): string {
  const situ = x.atrasado && x.min_atraso !== null ? `venceu há ${duracao(x.min_atraso)}` : x.prazo_em ? `vence ${quando(x.prazo_em, agora)}` : "sem prazo";
  return `• *${x.nivel}* ${x.rotulo}\n   ${comNome && x.responsavel_nome ? `${primeiro(x.responsavel_nome)}: ` : ""}${x.acao} · ${situ}`;
}

function lista(itens: ItemRelogio[], agora: string, comNome = false): string {
  const vis = itens.slice(0, MAX_LINHAS).map((x) => linha(x, agora, comNome)).join("\n");
  const resto = itens.slice(MAX_LINHAS);
  if (!resto.length) return vis;
  const porAcao = new Map<string, number>();
  for (const x of resto) porAcao.set(x.acao, (porAcao.get(x.acao) ?? 0) + 1);
  return `${vis}\n…e mais ${resto.length}: ${[...porAcao].map(([a, n]) => `${n} para ${a}`).join(", ")}.`;
}

// ---------------------------------------------------------------- números da equipe e janela de 24 h

async function numerosDaEquipe(): Promise<Map<number, Numero>> {
  const r = await query<Numero>("SELECT * FROM public.exec_numeros WHERE ativo AND glpi_id IS NOT NULL AND perfil = ANY($1::text[]) ORDER BY id",
    [["suprimentos_gestor", "suprimentos_equipe", "financeiro_gestor", "financeiro_equipe"]]);
  const m = new Map<number, Numero>();
  for (const n of r.rows) m.set(n.glpi_id!, n);
  return m;
}

/** 15/12/2026: Programados com o Fiscal. Os números do perfil fiscal (Alenicia, Matheus); o painel não pede a pessoa da CSA. */
async function numerosFiscal(): Promise<Numero[]> {
  return (await query<Numero>("SELECT * FROM public.exec_numeros WHERE ativo AND perfil='fiscal' ORDER BY id")).rows;
}
const semAcento = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
/** Quem do Fiscal recebe a cobrança: quem assumiu (pela pessoa da CSA ou pelo primeiro nome); ninguém assumiu, os dois. */
function fiscaisDe(x: ItemRelogio, fiscais: Numero[]): Numero[] {
  if (!x.responsavel) return fiscais;
  const p = semAcento(primeiro(x.responsavel_nome));
  const m = fiscais.filter((n) => n.glpi_id === x.responsavel || (p && semAcento(primeiro(n.glpi_nome || n.nome)) === p));
  return m.length ? m : fiscais;
}

/** Só dá para escrever livre a quem mandou mensagem nas últimas 24 h (o número do WhatsApp dela fica em fone_wa). */
async function janelaAberta(n: Numero): Promise<boolean> {
  if (!n.fone_wa) return false;
  const r = await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND direcao='entrada' AND criado_em > now() - interval '23 hours 30 minutes' LIMIT 1", [n.fone_wa]);
  return (r.rowCount ?? 0) > 0;
}

let modeloCache: { aprovado: boolean; em: number } | null = null;
/** O modelo de cobrança já foi aprovado pela Meta? (consulta a cada 30 min) */
export async function modeloAprovado(): Promise<boolean> {
  if (modeloCache && Date.now() - modeloCache.em < 30 * 60_000) return modeloCache.aprovado;
  let aprovado = false;
  try {
    const waba = process.env.WHATSAPP_CLOUD_WABA_ID;
    const { token } = cloudConfig();
    if (waba && token) {
      const r = await fetch(`https://graph.facebook.com/v21.0/${waba}/message_templates?name=${MODELO_COBRANCA}&fields=name,status`, { headers: { Authorization: `Bearer ${token}` } });
      const j = (await r.json().catch(() => null)) as { data?: { name: string; status: string }[] } | null;
      aprovado = Boolean(j?.data?.some((t) => t.name === MODELO_COBRANCA && t.status === "APPROVED"));
    }
  } catch { /* fica como não aprovado */ }
  modeloCache = { aprovado, em: Date.now() };
  return aprovado;
}

/** Fala com a pessoa: livre na janela; fora dela, o modelo (se aprovado), que traz o botão "Ver pendências". */
async function falarCom(n: Numero, corpo: string, pend: { total: number; vencidas: number }, extra?: { id: string; titulo: string }[]): Promise<Envio & { via?: string }> {
  if (await janelaAberta(n)) {
    const r = extra?.length ? await botoes(n.fone_wa!, corpo, extra) : await texto(n.fone_wa!, corpo);
    if (r.ok || !r.janelaFechada) return { ...r, via: "janela" };
  }
  if (!(await modeloAprovado())) return { ok: false, janelaFechada: true, erro: "fora da janela de 24 h e modelo ainda não aprovado", via: "nenhum" };
  const r = await modelo(n.fone_wa || paraEnvioEquipe(n), MODELO_COBRANCA, [primeiro(n.nome), String(pend.total), String(pend.vencidas)], ["rel:ver"]);
  return { ...r, via: "modelo" };
}

function paraEnvioEquipe(n: Numero): string {
  const d = n.fone_digitado.replace(/\D+/g, "");
  return d.length <= 11 ? "55" + d : d;
}

// ---------------------------------------------------------------- cobrança do solicitante

/**
 * O solicitante tocou "Cobrar o Compras": a Helena cobra pelo WhatsApp quem está com o item agora (relógio da CSA) e o gestor junto.
 * A aprovação do Sr. Sérgio fica de fora (tem o fluxo próprio da Helena). Uma vez por dia por requisição (quem chama controla).
 */
export async function cobrarPeloSolicitante(c: { empresa: string; cod: number; numero?: string; solicitante: string; perfil: string; resumo: string; obra: string }):
  Promise<{ cobrados: string[]; sem_whatsapp: string[]; diretoria: boolean; achou: boolean }> {
  const out = { cobrados: [] as string[], sem_whatsapp: [] as string[], diretoria: false, achou: false };
  const r = await csa.relogioItem(c.empresa, c.cod, c.numero ?? "");
  if (!r.ok) return out;
  out.diretoria = r.dados.itens.some((x) => x.etapa === "diretoria");
  const itens = r.dados.itens.filter((x) => x.etapa !== "diretoria");
  out.achou = itens.length > 0;
  if (!itens.length) return out;
  const nums = await numerosDaEquipe();
  const alvo = new Map<number, { papel: "responsavel" | "gestor"; x: ItemRelogio }>();
  for (const x of itens) {
    if (x.responsavel) alvo.set(x.responsavel, { papel: "responsavel", x });
    if (x.gestor && x.gestor !== x.responsavel && !alvo.has(x.gestor)) alvo.set(x.gestor, { papel: "gestor", x });
  }
  const cobrados: number[] = [];
  for (const [uid, { papel, x }] of alvo) {
    const n = nums.get(uid);
    const nome = papel === "responsavel" ? primeiro(x.responsavel_nome) : (n ? primeiro(n.nome) : "o gestor");
    if (!n) { out.sem_whatsapp.push(nome); continue; }
    const situ = x.atrasado && x.min_atraso !== null ? `venceu há ${duracao(x.min_atraso)}` : x.prazo_em ? `vence ${quando(x.prazo_em, r.dados.agora)}` : "sem prazo";
    const corpo = papel === "responsavel"
      ? `📣 ${primeiro(n.nome)}, *${c.solicitante}* (${c.perfil}) está cobrando pelo WhatsApp:\n\n• *${x.nivel}* ${x.rotulo}\n   ${c.resumo}${c.obra ? ` · ${c.obra}` : ""}\n   Com você: ${x.acao} · ${situ}\n\nQuando andar, eu aviso o solicitante.`
      : `📣 ${primeiro(n.nome)}, *${c.solicitante}* (${c.perfil}) cobrou pelo WhatsApp:\n\n• *${x.nivel}* ${x.rotulo}\n   ${c.resumo}${c.obra ? ` · ${c.obra}` : ""}\n   Está com ${primeiro(x.responsavel_nome)}: ${x.acao} · ${situ}`;
    const env = await falarCom(n, corpo, { total: 1, vencidas: x.atrasado ? 1 : 0 }, [{ id: "rel:ver", titulo: "Ver pendências" }]);
    await registrar(n.fone_wa || paraEnvioEquipe(n), "saida", "cobranca_solicitante", null, String(c.cod), { papel, via: env.via, ok: env.ok, erro: env.erro });
    if (env.ok) { out.cobrados.push(nome); cobrados.push(x.id); } else out.sem_whatsapp.push(nome);
  }
  if (cobrados.length) await csa.relogioCobrado([...new Set(cobrados)]).catch(() => null);
  return out;
}

// ---------------------------------------------------------------- rodada (a cada minuto)

export async function rodadaEquipe(): Promise<Record<string, unknown>> {
  const r = await csa.relogioRodada();
  if (!r.ok) return { erro: r.erro };
  const { cobrar, novas, dono, agora, horario_util } = r.dados;
  if (!horario_util || (!cobrar.length && !novas.length && !dono.length)) return { horario_util, cobrar: cobrar.length, novas: novas.length, dono: dono.length };
  const nums = await numerosDaEquipe();
  const out: Record<string, unknown> = { cobrar: cobrar.length, novas: novas.length, dono: dono.length };

  // 1) cobrança: a pessoa (os itens dela) e o gestor (os da equipe), uma mensagem para cada, junto
  const porPessoa = new Map<number, { proprios: ItemRelogio[]; equipe: ItemRelogio[] }>();
  const de = (uid: number) => { if (!porPessoa.has(uid)) porPessoa.set(uid, { proprios: [], equipe: [] }); return porPessoa.get(uid)!; };
  const doFiscal = cobrar.filter((x) => x.grupo === "fiscal");
  for (const x of cobrar) {
    if (x.grupo === "fiscal") continue; // 15/12/2026: Programados do Fiscal, abaixo (sem gestor)
    if (x.responsavel) de(x.responsavel).proprios.push(x);
    if (x.gestor && x.gestor !== x.responsavel) de(x.gestor).equipe.push(x);
  }
  const cobrados = new Set<number>();
  const semNumero: string[] = [];
  const aguardando: string[] = [];
  for (const [uid, g] of porPessoa) {
    const n = nums.get(uid);
    if (!n) { semNumero.push(String(uid)); continue; }
    // cobrada há pouco: espera; os itens continuam vencidos e vão todos juntos na próxima (a CSA não marca como cobrado)
    const recente = await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND tipo='cobranca_prazo' AND resultado->>'ok'='true' AND criado_em > now() - make_interval(mins => $2) LIMIT 1",
      [n.fone_wa || paraEnvioEquipe(n), COBRANCA_MIN]);
    if (recente.rowCount) { aguardando.push(primeiro(n.nome)); continue; }
    const partes: string[] = [];
    if (g.proprios.length) {
      partes.push(`⏰ ${primeiro(n.nome)}, ${g.proprios.length === 1 ? "este item passou" : `estes ${g.proprios.length} itens passaram`} do prazo:\n${lista(g.proprios, agora)}`);
    }
    if (g.equipe.length) {
      const semWpp = g.equipe.filter((x) => !nums.has(x.responsavel)).map((x) => primeiro(x.responsavel_nome));
      partes.push(`${g.proprios.length ? "Da equipe" : `⏰ ${primeiro(n.nome)}, atrasos da equipe`}:\n${lista(g.equipe, agora, true)}`
        + (semWpp.length ? `\n(${[...new Set(semWpp)].join(", ")} sem WhatsApp cadastrado: só você foi avisado.)` : ""));
    }
    partes.push("Quando andar no Omie ou na CSA, eu paro de cobrar.");
    const total = g.proprios.length + g.equipe.length;
    const env = await falarCom(n, partes.join("\n\n"), { total, vencidas: total }, [{ id: "rel:ver", titulo: "Ver tudo" }]);
    await registrar(n.fone_wa || paraEnvioEquipe(n), "acao", "cobranca_prazo", null, `${g.proprios.length} próprios, ${g.equipe.length} da equipe`, { via: env.via, ok: env.ok, erro: env.erro });
    if (env.ok) for (const x of [...g.proprios, ...g.equipe]) cobrados.add(x.id);
  }
  // 1b) Programados do Fiscal (15/12/2026): quem assumiu; ninguém assumiu, os dois. Sem gestor junto (decisão do Caio).
  if (doFiscal.length) {
    const fiscais = await numerosFiscal();
    const porNum = new Map<number, { n: Numero; itens: ItemRelogio[] }>();
    for (const x of doFiscal) for (const n of fiscaisDe(x, fiscais)) {
      if (!porNum.has(n.id)) porNum.set(n.id, { n, itens: [] });
      porNum.get(n.id)!.itens.push(x);
    }
    if (!fiscais.length) semNumero.push("fiscal");
    for (const { n, itens } of porNum.values()) {
      const recente = await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND tipo='cobranca_prazo' AND resultado->>'ok'='true' AND criado_em > now() - make_interval(mins => $2) LIMIT 1",
        [n.fone_wa || paraEnvioEquipe(n), COBRANCA_MIN]);
      if (recente.rowCount) { aguardando.push(primeiro(n.nome)); continue; }
      const soltos = itens.filter((x) => !x.responsavel).length;
      const corpo = `⏰ ${primeiro(n.nome)}, ${itens.length === 1 ? "este Programado passou" : `estes ${itens.length} Programados passaram`} do prazo:\n${lista(itens, agora, true)}`
        + (soltos ? `\n\n${soltos === 1 ? "Ninguém assumiu ainda" : `${soltos} ainda sem ninguém`}: quem pegar primeiro na CSA fica com ele.` : "")
        + "\n\nQuando pagar e anexar o comprovante na CSA, eu paro de cobrar.";
      const env = await falarCom(n, corpo, { total: itens.length, vencidas: itens.length });
      await registrar(n.fone_wa || paraEnvioEquipe(n), "acao", "cobranca_prazo", null, `${itens.length} Programados (Fiscal)`, { via: env.via, ok: env.ok, erro: env.erro });
      if (env.ok) for (const x of itens) cobrados.add(x.id);
    }
  }
  if (cobrados.size) await csa.relogioCobrado([...cobrados]);
  out.cobrados = cobrados.size;
  if (semNumero.length) out.sem_numero = semNumero;
  if (aguardando.length) out.aguardando_intervalo = aguardando;

  // 2) requisições novas sem dono: o gestor do Suprimentos escolhe quem cuida
  const avisados: number[] = [];
  const porGestor = new Map<number, ItemRelogio[]>();
  for (const x of novas) { if (x.gestor) { if (!porGestor.has(x.gestor)) porGestor.set(x.gestor, []); porGestor.get(x.gestor)!.push(x); } }
  for (const [uid, l] of porGestor) {
    const n = nums.get(uid);
    if (!n || !(await janelaAberta(n))) continue; // fora da janela: entra na lista dele quando escrever, e na cobrança quando vencer
    let env: Envio;
    if (l.length === 1) {
      const x = l[0];
      env = await botoes(n.fone_wa!, `📥 Requisição nova\n${x.rotulo}\n*${x.nivel}* · prazo ${x.prazo_em ? quando(x.prazo_em, agora) : "-"}\n\nQuem cuida dela?`,
        [{ id: `rel:dist:${x.id}`, titulo: "Escolher quem" }, { id: `rel:eu:${x.id}`, titulo: "Eu mesmo" }]);
    } else {
      env = await menu(n.fone_wa!, `📥 ${l.length} requisições novas no Omie. Toque para escolher quem cuida de cada uma.`, "Distribuir",
        l.slice(0, 10).map((x) => ({ id: `rel:dist:${x.id}`, titulo: `${x.nivel} ${x.numero ?? ""}`.trim(), descricao: x.rotulo.replace(/^Requisição \d+ · /, "") })));
    }
    if (env.ok) avisados.push(...l.slice(0, 10).map((x) => x.id));
  }

  // 3) item passou a ser da pessoa (dono novo ou etapa nova): avisa com o prazo
  const porDono = new Map<number, ItemRelogio[]>();
  for (const x of dono) { if (!porDono.has(x.responsavel)) porDono.set(x.responsavel, []); porDono.get(x.responsavel)!.push(x); }
  for (const [uid, l] of porDono) {
    const n = nums.get(uid);
    if (!n) { avisados.push(...l.map((x) => x.id)); continue; } // sem número: nada a avisar (o gestor vê na cobrança)
    if (!(await janelaAberta(n))) continue;
    const env = await texto(n.fone_wa!, `📌 ${l.length === 1 ? "Agora é com você" : `${l.length} itens agora são com você`}:\n${lista(l, agora)}`);
    if (env.ok) avisados.push(...l.map((x) => x.id));
  }
  if (avisados.length) await csa.relogioAvisado(avisados);
  out.avisados = avisados.length;
  return out;
}

// ---------------------------------------------------------------- conversa com a equipe

async function equipeSuprimentos(): Promise<PessoaEquipe[]> {
  const r = await csa.equipe();
  return r.ok ? r.dados.equipe.filter((p) => p.setor === "suprimentos") : [];
}

async function pendencias(n: Numero, fone: string, intro = ""): Promise<void> {
  const r = await csa.relogioDe(n.glpi_id!);
  if (!r.ok) return void (await texto(fone, "Estou sem acesso à CSA agora. Me chama de novo em alguns minutos?"));
  const { meus, equipe, gestor, agora } = r.dados;
  const vencidosMeus = meus.filter((x) => x.atrasado).length;
  const partes: string[] = [];
  if (intro) partes.push(intro);
  partes.push(meus.length
    ? `*Com você: ${meus.length}*${vencidosMeus ? ` (${vencidosMeus} vencido${vencidosMeus > 1 ? "s" : ""})` : ""}\n${lista(meus, agora)}`
    : "Nada com você agora. 👍");
  const semDono = equipe.filter((x) => x.sem_dono);
  if (gestor) {
    const atr = equipe.filter((x) => x.atrasado && !x.sem_dono);
    partes.push(atr.length ? `*Equipe com prazo vencido: ${atr.length}*\n${lista(atr, agora, true)}` : "Equipe sem atraso agora.");
  }
  const sd = [...semDono, ...meus.filter((x) => x.sem_dono)];
  const corpo = partes.join("\n\n");
  if (gestor && sd.length) await botoes(fone, corpo + `\n\n${sd.length} requisiç${sd.length > 1 ? "ões" : "ão"} sem dono.`, [{ id: "rel:distlista", titulo: "Distribuir" }]);
  else await texto(fone, corpo);
}

/** Mensagem de alguém da equipe (Suprimentos/Financeiro). */
export async function atenderEquipe(n: Numero, e: { fone: string; tipo: string; texto?: string; botao?: string }): Promise<void> {
  if (!ehEquipe(n.perfil) || !n.glpi_id) return void (await texto(e.fone, "Seu número ainda não está ligado a uma pessoa da CSA. Fale com a TI."));
  const b = e.botao ?? "";
  let m: RegExpExecArray | null;

  if (b === "rel:distlista") {
    const r = await csa.relogioDe(n.glpi_id);
    const sd = r.ok ? [...r.dados.meus, ...r.dados.equipe].filter((x) => x.sem_dono) : [];
    if (!sd.length) return void (await texto(e.fone, "Nenhuma requisição sem dono agora."));
    return void (await menu(e.fone, `${sd.length} requisiç${sd.length > 1 ? "ões" : "ão"} sem dono. Escolha uma para passar a alguém.`, "Requisições",
      sd.slice(0, 10).map((x) => ({ id: `rel:dist:${x.id}`, titulo: `${x.nivel} ${x.numero ?? ""}`.trim(), descricao: x.rotulo.replace(/^Requisição \d+ · /, "") }))));
  }
  if ((m = /^rel:dist:(\d+)$/.exec(b))) {
    const eq = await equipeSuprimentos();
    if (!eq.length) return void (await texto(e.fone, "Não consegui a lista da equipe agora. Tenta de novo em instantes."));
    return void (await menu(e.fone, "Quem cuida dessa requisição?", "Escolher", eq.slice(0, 10).map((p) => ({
      id: `rel:dono:${m![1]}:${p.id}`, titulo: p.id === n.glpi_id ? "Eu mesmo" : p.nome.split(/\s+/).slice(0, 2).join(" "), descricao: p.gestor ? "gestor" : "Suprimentos" }))));
  }
  if ((m = /^rel:(?:eu|dono):(\d+)(?::(\d+))?$/.exec(b))) {
    const uid = m[2] ? Number(m[2]) : n.glpi_id;
    const r = await csa.relogioAtribuir(Number(m[1]), uid, n.glpi_id);
    await registrar(e.fone, "acao", "atribuir", null, `relogio ${m[1]} → ${uid}`, r.ok ? r.dados : { erro: r.erro });
    if (!r.ok || !r.dados.ok) return void (await texto(e.fone, `Não deu: ${r.ok ? r.dados.erro : r.erro}`));
    const it = r.dados.item!;
    return void (await texto(e.fone, uid === n.glpi_id
      ? `Fechado, fica com você: ${it.rotulo}. Prazo ${it.prazo_em ? quando(it.prazo_em, "") : "-"}.`
      : `Feito. ${primeiro(r.dados.nome ?? "")} cuida de: ${it.rotulo}. Já aviso ${primeiro(r.dados.nome ?? "")} (se tiver WhatsApp cadastrado).`));
  }
  // qualquer outra coisa: as pendências da pessoa
  const ja = await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND direcao='saida' AND tipo <> 'modelo:" + MODELO_COBRANCA + "' LIMIT 1", [e.fone]);
  const intro = ja.rowCount ? "" : `Oi, ${primeiro(n.nome)}! Aqui é o CSA-Infra+. Eu acompanho os prazos de compras e pagamentos e aviso quando algo seu vence. Me chama quando quiser ver suas pendências.`;
  await pendencias(n, e.fone, intro);
}

export async function rodadaEquipeSegura(): Promise<Record<string, unknown>> {
  try { return await rodadaEquipe(); } catch (e) { logger.warn({ err: (e as Error).message }, "Executivo: rodada da equipe falhou"); return { erro: (e as Error).message }; }
}
