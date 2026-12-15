// Recebimento da peça (30/11/2026): o solicitante avisa que a peça chegou e manda as fotos dela recebida e instalada no local.
// As fotos ficam guardadas (fase recebida/instalada), vão como anexo no Omie (mesmo registro da requisição/pedido) e entram no
// banco (pasta da requisição e da máquina). Se ainda não instalou, a Helena lembra no dia seguinte (no máximo 3 vezes).

import { query } from "../db";
import { downloadCloudMedia } from "../whatsapp/cloud";
import { atualizarFotos } from "./banco";
import { botoes, menu, registrar, texto } from "./envio";
import { guardarArquivo } from "./evidencias";
import type { Numero } from "./numeros";

interface Item { descricao: string; qtde: number; unidade?: string }
interface Req { id: number; empresa: string; cod_omie: string; itens: Item[]; projeto_nome: string | null; prefixo: string | null; equipamento: string | null;
  etapa: string; recebida_em: Date | null; instalada_em: Date | null; situacao: { pedido?: { numero?: string } } | null }

const MAX_LEMBRETES = 3;
const resumo = (it: Item[]) => (it.length === 1 ? `${it[0].qtde} ${it[0].descricao}` : `${it.length} itens (${it[0].descricao}…)`).slice(0, 80);
const obra = (o: string | null) => (o || "").replace(/^[\d.]+\s*-\s*/, "").replace(/^CT\s*[\d/]+\s*-\s*/i, "").trim();
const maquina = (r: Req) => [r.prefixo, r.equipamento].filter(Boolean).join(" ");

let anexar: ((reqId: number, empresa: string, cod: number) => Promise<number>) | null = null;
/** requisicao.ts registra a função de anexar no Omie (evita import circular). */
export function usarAnexador(f: (reqId: number, empresa: string, cod: number) => Promise<number>): void { anexar = f; }

async function estado(fone: string): Promise<{ requisicao_id: number; fase: "recebida" | "instalada" } | null> {
  const r = await query<{ requisicao_id: number; fase: "recebida" | "instalada" }>(
    "SELECT requisicao_id, fase FROM public.exec_recebimento WHERE fone=$1 AND atualizado_em > now() - interval '2 days'", [fone]);
  return r.rows[0] ?? null;
}
async function definir(fone: string, id: number, fase: "recebida" | "instalada"): Promise<void> {
  await query(`INSERT INTO public.exec_recebimento (fone, requisicao_id, fase) VALUES ($1,$2,$3)
    ON CONFLICT (fone) DO UPDATE SET requisicao_id=$2, fase=$3, atualizado_em=now()`, [fone, id, fase]);
}
const limpar = (fone: string) => query("DELETE FROM public.exec_recebimento WHERE fone=$1", [fone]);

async function req(fone: string, id: number): Promise<Req | null> {
  const r = await query<Req>("SELECT id, empresa, cod_omie, itens, projeto_nome, prefixo, equipamento, etapa, recebida_em, instalada_em, situacao FROM public.exec_requisicoes WHERE id=$1 AND fone=$2", [id, fone]);
  return r.rows[0] ?? null;
}

/** Requisições dele esperando peça (não canceladas; recebidas e ainda não instaladas também contam). */
async function aguardando(fone: string): Promise<Req[]> {
  const r = await query<Req>(`SELECT id, empresa, cod_omie, itens, projeto_nome, prefixo, equipamento, etapa, recebida_em, instalada_em, situacao
    FROM public.exec_requisicoes WHERE fone=$1 AND cod_omie IS NOT NULL AND etapa NOT IN ('cancelada','removida') AND instalada_em IS NULL
      AND criado_em > now() - interval '180 days' ORDER BY (etapa IN ('pago','financeiro','aprovacao','pedido','solucionado')) DESC, id DESC LIMIT 9`, [fone]);
  return r.rows;
}

/** Ele avisou que chegou: escolhe a requisição (ou vai direto, se for uma só). */
export async function iniciarRecebimento(fone: string, _n: Numero): Promise<void> {
  const l = await aguardando(fone);
  if (!l.length) return void (await texto(fone, "Não achei requisição sua esperando peça. Se o pedido foi de outra pessoa, pede pra ela me avisar."));
  if (l.length === 1) return void (await pedirFoto(fone, l[0], l[0].recebida_em ? "instalada" : "recebida"));
  await menu(fone, "Qual delas chegou?", "Escolher", l.map((x) => ({
    id: `rec:req:${x.id}`, titulo: resumo(x.itens).slice(0, 24),
    descricao: `nº ${x.cod_omie}${x.situacao?.pedido?.numero ? ` · pedido ${x.situacao.pedido.numero}` : ""} · ${obra(x.projeto_nome)}`.slice(0, 72),
  })));
}

async function pedirFoto(fone: string, r: Req, fase: "recebida" | "instalada"): Promise<void> {
  await definir(fone, r.id, fase);
  if (fase === "recebida") {
    return void (await texto(fone, `${resumo(r.itens)}${maquina(r) ? ` · ${maquina(r)}` : ""}\n\nOpa, chegou! Manda a foto da peça (pode mandar mais de uma: a peça, a etiqueta, a nota).`));
  }
  await botoes(fone, `${resumo(r.itens)}${maquina(r) ? ` · ${maquina(r)}` : ""}\n\nAgora a foto dela instalada no lugar.`,
    [{ id: "rec:nao_instalei", titulo: "Ainda não instalei" }]);
}

/** Trata a mensagem se houver um recebimento em andamento ou se for sobre recebimento. true = tratou. */
export async function atenderRecebimento(n: Numero, e: { fone: string; wamid: string; tipo: string; texto?: string; botao?: string; midia?: { mediaId?: string; mime: string; legenda?: string } }): Promise<boolean> {
  const fone = e.fone;
  const b = e.botao ?? "";
  if (b === "rec:chegou") { await iniciarRecebimento(fone, n); return true; }
  let m = /^rec:req:(\d+)$/.exec(b);
  if (m) { const r = await req(fone, Number(m[1])); if (r) await pedirFoto(fone, r, r.recebida_em ? "instalada" : "recebida"); return true; }
  m = /^rec:instalar:(\d+)$/.exec(b);
  if (m) { const r = await req(fone, Number(m[1])); if (r) await pedirFoto(fone, r, "instalada"); return true; }

  const st = await estado(fone);
  if (!st) {
    const t = (e.texto ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    if (e.tipo !== "midia" && /\b(chegou|chegaram|recebi|recebemos|entregaram|entregue|instalei|instalada|instalado)\b/.test(t)) { await iniciarRecebimento(fone, n); return true; }
    return false;
  }
  const r = await req(fone, st.requisicao_id);
  if (!r) { await limpar(fone); return false; }

  if (e.midia) {
    if (!/^image\/|application\/pdf/.test(e.midia.mime) || !e.midia.mediaId) { await texto(fone, "Manda como foto, por favor."); return true; }
    const d = await downloadCloudMedia(e.midia.mediaId);
    const ev = d ? await guardarArquivo(fone, /^image\//.test(e.midia.mime) ? "foto" : "documento", d.bytes, d.mime || e.midia.mime, e.wamid, e.midia.legenda, { requisicaoId: r.id, fase: st.fase }) : null;
    if (!ev) { await texto(fone, "Não consegui receber essa foto agora. Pode mandar de novo?"); return true; }
    const n2 = await query<{ n: number }>("SELECT count(*)::int AS n FROM public.exec_evidencias WHERE requisicao_id=$1 AND fase=$2", [r.id, st.fase]);
    if (n2.rows[0].n === 1) await botoes(fone, `Foto recebida. Se tiver mais, manda; quando acabar, toca em Pronto.`, [{ id: "rec:pronto", titulo: "Pronto" }]);
    else await texto(fone, `Recebi a ${n2.rows[0].n}ª.`);
    return true;
  }
  if (b === "rec:pronto") {
    const n2 = await query<{ n: number }>("SELECT count(*)::int AS n FROM public.exec_evidencias WHERE requisicao_id=$1 AND fase=$2", [r.id, st.fase]);
    if (!n2.rows[0].n) { await texto(fone, "Ainda não chegou foto nenhuma. Manda a foto e depois toca em Pronto."); return true; }
    const anexadas = anexar ? await anexar(r.id, r.empresa, Number(r.cod_omie)) : 0;
    if (st.fase === "recebida") {
      await query("UPDATE public.exec_requisicoes SET recebida_em = COALESCE(recebida_em, now()), atualizado_em=now() WHERE id=$1", [r.id]);
      await registrar(fone, "acao", "peca_recebida", null, String(r.cod_omie), { fotos: n2.rows[0].n, anexadas });
      await atualizarFotos(r.id).catch(() => {});
      await pedirFoto(fone, r, "instalada");
      return true;
    }
    await query("UPDATE public.exec_requisicoes SET instalada_em = COALESCE(instalada_em, now()), recebida_em = COALESCE(recebida_em, now()), atualizado_em=now() WHERE id=$1", [r.id]);
    await registrar(fone, "acao", "peca_instalada", null, String(r.cod_omie), { fotos: n2.rows[0].n, anexadas });
    await atualizarFotos(r.id).catch(() => {});
    await limpar(fone);
    await texto(fone, `Pronto, registrei: ${resumo(r.itens)} chegou e foi instalada${maquina(r) ? ` na ${maquina(r)}` : ""}. As fotos ficaram no histórico${anexadas ? " e no Omie" : ""}. Valeu!`);
    return true;
  }
  if (b === "rec:nao_instalei") {
    await limpar(fone);
    await query("UPDATE public.exec_requisicoes SET lembrete_instalacao_em = now() WHERE id=$1", [r.id]);
    await texto(fone, "Tranquilo. Amanhã eu te lembro da foto dela instalada.");
    return true;
  }
  if (/^(cancel|deixa|depois)/i.test(e.texto ?? "")) { await limpar(fone); await texto(fone, "Beleza. Quando chegar, é só me avisar."); return true; }
  // texto no meio do recebimento: lembra o que falta e deixa a conversa seguir normalmente
  return false;
}

/** Rodada: lembra (uma vez por dia, no máximo 3) quem recebeu a peça e ainda não mandou a foto dela instalada. */
export async function lembrarInstalacao(dentroDoHorario: boolean, janelaAberta: (fone: string) => Promise<boolean>): Promise<number> {
  if (!dentroDoHorario) return 0;
  const r = await query<Req & { fone: string }>(`SELECT id, fone, empresa, cod_omie, itens, projeto_nome, prefixo, equipamento, etapa, recebida_em, instalada_em, situacao
    FROM public.exec_requisicoes WHERE recebida_em IS NOT NULL AND instalada_em IS NULL AND lembretes_instalacao < $1
      AND COALESCE(lembrete_instalacao_em, recebida_em) < now() - interval '20 hours' LIMIT 20`, [MAX_LEMBRETES]);
  let n = 0;
  for (const x of r.rows) {
    if (!(await janelaAberta(x.fone))) continue; // fora da janela de 24 h: não dá para escrever (sem modelo para isso)
    const ok = (await botoes(x.fone, `🔧 Lembrete: a peça ${resumo(x.itens)}${maquina(x) ? ` da ${maquina(x)}` : ""} já foi instalada? Manda a foto dela no local.`,
      [{ id: `rec:instalar:${x.id}`, titulo: "Mandar foto" }])).ok;
    if (ok) { n++; await query("UPDATE public.exec_requisicoes SET lembretes_instalacao = lembretes_instalacao + 1, lembrete_instalacao_em = now() WHERE id=$1", [x.id]); }
  }
  return n;
}
