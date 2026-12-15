// Fluxos fixos do solicitante sobre uma requisição já aberta (30/11/2026):
//   ➕ Mandar mais informação: texto/áudio vira nota na requisição (Omie); foto é anexada no Omie e guardada no banco.
//   ⏰ Cobrar o Compras: mostra onde a requisição está e registra a cobrança como nota (uma por dia por requisição).
// As notas saem pela rodada (enviarNotas), juntas e uma por requisição a cada 70 s: o Omie não relê a mesma requisição em menos
// de 60 s, e duas gravações seguidas apagariam a primeira nota.

import { query } from "../db";
import { logSystem } from "../lib/syslog";
import { downloadCloudMedia } from "../whatsapp/cloud";
import { atualizarFotos } from "./banco";
import { csa, type Situacao } from "./csa";
import { botoes, menu, registrar, texto } from "./envio";
import { guardarArquivo } from "./evidencias";
import type { Numero } from "./numeros";
import { cobrarPeloSolicitante } from "./equipe";
import { PERFIS } from "./numeros";

interface Item { descricao: string; qtde: number }
interface Req { id: number; empresa: string; cod_omie: string; numero_omie: string | null; itens: Item[]; projeto_nome: string | null; etapa: string; situacao: Situacao | null; criado_em: Date }

const resumo = (it: Item[]) => (it.length === 1 ? `${it[0].qtde} ${it[0].descricao}` : `${it.length} itens (${it[0].descricao}…)`).slice(0, 80);
const obra = (o: string | null) => (o || "").replace(/^[\d.]+\s*-\s*/, "").replace(/^CT\s*[\d/]+\s*-\s*/i, "").trim();
const quando = (d: Date) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Campo_Grande", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(d));
/** Número que aparece no Omie (cNumero); o codReqCompra é interno e ninguém acha por ele na tela do Omie (04/12/2026). */
export const nReq = (r: { cod_omie: string; numero_omie?: string | null; situacao?: Situacao | null }) => r.numero_omie || r.situacao?.numero || r.cod_omie;
function ha(d: Date | string | null | undefined): string {
  if (!d) return "";
  // 04/12/2026: do banco vem Date (String(Date) não é uma data ISO e dava "NaN dias")
  const t = d instanceof Date ? d.getTime() : new Date(String(d).replace(" ", "T")).getTime();
  if (!Number.isFinite(t)) return "";
  const h = Math.max(0, Math.round((Date.now() - t) / 3_600_000));
  return h < 1 ? "menos de 1 hora" : h < 48 ? `${h} hora${h > 1 ? "s" : ""}` : `${Math.floor(h / 24)} dias`;
}

let anexar: ((reqId: number, empresa: string, cod: number) => Promise<number>) | null = null;
export function usarAnexadorInfo(f: (reqId: number, empresa: string, cod: number) => Promise<number>): void { anexar = f; }

async function abertas(fone: string): Promise<Req[]> {
  const r = await query<Req>(`SELECT id, empresa, cod_omie, numero_omie, itens, projeto_nome, etapa, situacao, criado_em FROM public.exec_requisicoes
    WHERE fone=$1 AND cod_omie IS NOT NULL AND NOT encerrada AND etapa NOT IN ('cancelada','removida') ORDER BY id DESC LIMIT 9`, [fone]);
  return r.rows;
}

/** Escolher a requisição para uma ação (se só houver uma, vai direto). */
export async function escolher(fone: string, n: Numero, acao: "info" | "cobrar"): Promise<void> {
  const l = await abertas(fone);
  if (!l.length) return void (await texto(fone, "Você não tem requisição em andamento agora."));
  if (l.length === 1) return void (await (acao === "info" ? iniciarInfo(fone, l[0]) : cobrar(fone, n, l[0])));
  await menu(fone, acao === "info" ? "Mais informação para qual requisição?" : "Cobrar qual requisição?", "Escolher",
    l.map((x) => ({ id: `${acao === "info" ? "inf" : "cob"}:${x.id}`, titulo: resumo(x.itens).slice(0, 24), descricao: `nº ${nReq(x)} · ${obra(x.projeto_nome)}`.slice(0, 72) })));
}

async function req(fone: string, id: number): Promise<Req | null> {
  return (await query<Req>("SELECT id, empresa, cod_omie, numero_omie, itens, projeto_nome, etapa, situacao, criado_em FROM public.exec_requisicoes WHERE id=$1 AND fone=$2", [id, fone])).rows[0] ?? null;
}

// ---------------------------------------------------------------- mais informação

async function iniciarInfo(fone: string, r: Req): Promise<void> {
  await query(`INSERT INTO public.exec_info_estado (fone, requisicao_id) VALUES ($1,$2) ON CONFLICT (fone) DO UPDATE SET requisicao_id=$2, atualizado_em=now()`, [fone, r.id]);
  await botoes(fone, `Requisição nº ${nReq(r)}: ${resumo(r.itens)}.\n\nManda o que faltou (medida, modelo, foto, observação). Pode ser texto, áudio ou foto, quantas quiser. Quando acabar, toca em Pronto.`,
    [{ id: "inf:pronto", titulo: "Pronto" }]);
}

/** Trata a mensagem se for deste fluxo (botões ou conversa de informação em andamento). true = tratou. */
export async function atenderAcompanhamento(n: Numero, e: { fone: string; wamid: string; tipo: string; texto?: string; botao?: string; midia?: { mediaId?: string; mime: string; legenda?: string } }): Promise<boolean> {
  const fone = e.fone;
  const b = e.botao ?? "";
  if (b === "req:info") { await escolher(fone, n, "info"); return true; }
  if (b === "req:cobrar") { await escolher(fone, n, "cobrar"); return true; }
  let m = /^inf:(\d+)$/.exec(b);
  if (m) { const r = await req(fone, Number(m[1])); if (r) await iniciarInfo(fone, r); return true; }
  m = /^cob:(\d+)$/.exec(b);
  if (m) { const r = await req(fone, Number(m[1])); if (r) await cobrar(fone, n, r); return true; }

  const st = (await query<{ requisicao_id: number }>("SELECT requisicao_id FROM public.exec_info_estado WHERE fone=$1 AND atualizado_em > now() - interval '1 hour'", [fone])).rows[0];
  if (!st) return false;
  const r = await req(fone, st.requisicao_id);
  if (!r) { await query("DELETE FROM public.exec_info_estado WHERE fone=$1", [fone]); return false; }
  await query("UPDATE public.exec_info_estado SET atualizado_em=now() WHERE fone=$1", [fone]);

  if (b === "inf:pronto") {
    await query("DELETE FROM public.exec_info_estado WHERE fone=$1", [fone]);
    const n2 = (await query<{ n: number }>("SELECT count(*)::int AS n FROM public.exec_notas WHERE requisicao_id=$1 AND tipo='info' AND criado_em > now() - interval '1 hour'", [r.id])).rows[0].n;
    await texto(fone, n2 || e.tipo === "botao" ? `Pronto. Mandei para o Compras na requisição nº ${nReq(r)}.` : "Pronto.");
    return true;
  }
  if (e.midia) {
    if (!/^image\/|application\/pdf/.test(e.midia.mime) || !e.midia.mediaId) { await texto(fone, "Manda como foto, por favor."); return true; }
    const d = await downloadCloudMedia(e.midia.mediaId);
    const ev = d ? await guardarArquivo(fone, /^image\//.test(e.midia.mime) ? "foto" : "documento", d.bytes, d.mime || e.midia.mime, e.wamid, e.midia.legenda, { requisicaoId: r.id, fase: "referencia" }) : null;
    if (!ev) { await texto(fone, "Não consegui receber essa foto agora. Pode mandar de novo?"); return true; }
    if (e.midia.legenda) await nota(r.id, "info", e.midia.legenda, n.nome);
    const anexadas = anexar ? await anexar(r.id, r.empresa, Number(r.cod_omie)) : 0;
    await atualizarFotos(r.id).catch(() => {});
    await registrar(fone, "acao", "info_foto", null, String(r.cod_omie), { anexadas });
    await botoes(fone, "Foto anexada na requisição. Mais alguma coisa? Se não, toca em Pronto.", [{ id: "inf:pronto", titulo: "Pronto" }]);
    return true;
  }
  const t = (e.texto ?? "").trim();
  if (!t) return true;
  await nota(r.id, "info", t, n.nome);
  await registrar(fone, "acao", "info_texto", null, String(r.cod_omie), { texto: t.slice(0, 200) });
  await botoes(fone, `Anotei${e.tipo === "audio" ? `: "${t.slice(0, 200)}"` : ""}. Vai para o Compras na requisição nº ${r.cod_omie}. Mais alguma coisa?`, [{ id: "inf:pronto", titulo: "Pronto" }]);
  return true;
}

async function nota(reqId: number, tipo: "info" | "cobranca", t: string, autor: string): Promise<void> {
  await query("INSERT INTO public.exec_notas (requisicao_id, tipo, texto, autor) VALUES ($1,$2,$3,$4)", [reqId, tipo, t.slice(0, 1000), autor]);
}

// ---------------------------------------------------------------- cobrar

function onde(r: Req): string {
  const s = r.situacao;
  const p = s?.pedido;
  switch (r.etapa) {
    case "requisicao": return `Está no Compras, em cotação, há ${ha(r.criado_em)}. Ainda não virou pedido.`;
    case "pedido": return `Já virou o pedido ${p?.numero} com ${p?.fornecedor ?? "o fornecedor"}${p?.previsao ? `, previsão de entrega ${String(p.previsao).slice(8, 10)}/${String(p.previsao).slice(5, 7)}` : ""}. Falta entrar para aprovação.`;
    case "aprovacao": return `O pedido ${p?.numero} está em aprovação${s?.chamado?.aguardando ? `, agora com ${s.chamado.aguardando}` : ""}.`;
    case "financeiro": return `O pedido ${p?.numero} já foi aprovado e está com o Financeiro para pagamento.`;
    case "pago": return `O pedido ${p?.numero} já foi pago.${p?.previsao ? ` Previsão de entrega: ${String(p.previsao).slice(8, 10)}/${String(p.previsao).slice(5, 7)}.` : ""}`;
    default: return "Está com o Compras.";
  }
}

async function cobrar(fone: string, n: Numero, r: Req): Promise<void> {
  // uma cobrança por dia por requisição, em qualquer etapa (o histórico da Helena guarda cada uma)
  const ja = (await query("SELECT 1 FROM public.exec_log WHERE direcao='acao' AND tipo='cobrar' AND texto=$1 AND criado_em > now() - interval '24 hours' AND (resultado->>'ja') = 'false'",
    [String(r.cod_omie)])).rowCount;
  const naRequisicao = r.etapa === "requisicao";
  // a nota no Omie só enquanto é requisição (depois que vira pedido o Omie não aceita alterar)
  if (!ja && naRequisicao) await nota(r.id, "cobranca", "Solicitante cobrou o andamento pelo WhatsApp.", n.nome);
  // cobra pelo WhatsApp quem está com o item agora (e o gestor), uma vez por dia
  const c = ja ? null : await cobrarPeloSolicitante({ empresa: r.empresa, cod: Number(r.cod_omie), numero: r.situacao?.pedido?.numero ?? "", solicitante: n.nome,
    perfil: PERFIS[n.perfil] ?? "", resumo: resumo(r.itens), obra: obra(r.projeto_nome) }).catch(() => null);
  await registrar(fone, "acao", "cobrar", null, String(r.cod_omie), { etapa: r.etapa, ja: !!ja, cobrados: c?.cobrados ?? [], sem_whatsapp: c?.sem_whatsapp ?? [] });
  const e = (l: string[]) => (l.length <= 1 ? l.join("") : `${l.slice(0, -1).join(", ")} e ${l.at(-1)}`);
  let fim: string;
  if (ja) fim = "\n\nVocê já cobrou essa hoje. A cobrança foi feita; amanhã dá para cobrar de novo.";
  else if (c?.cobrados.length) fim = `\n\n📣 Cobrei ${e(c.cobrados)} pelo WhatsApp.${c.sem_whatsapp.length ? ` ${e(c.sem_whatsapp)} ainda não tem WhatsApp cadastrado no CSA-Infra+; ficou registrado.` : ""}`;
  else if (c?.diretoria) fim = "\n\nEstá com o Sr. Sérgio para aprovação; ele recebe os pedidos pelo CSA-Infra+. Registrei sua cobrança.";
  else if (c?.achou) fim = `\n\nRegistrei sua cobrança. ${e(c.sem_whatsapp)} ainda não tem WhatsApp cadastrado no CSA-Infra+; o Compras vê a cobrança no Kanban.`;
  else fim = naRequisicao ? "\n\nRegistrei sua cobrança na requisição, o Compras vê no Kanban." : "\n\nRegistrei sua cobrança.";
  await texto(fone, `Requisição nº ${nReq(r)}: ${resumo(r.itens)}.\n${onde(r)}${fim}`);
}

// ---------------------------------------------------------------- envio das notas (rodada)

export async function enviarNotas(): Promise<number> {
  const pend = await query<{ requisicao_id: number; empresa: string; cod_omie: string; fone: string; notas: { id: number; tipo: string; texto: string; autor: string; criado_em: Date }[] }>(
    `SELECT n.requisicao_id, r.empresa, r.cod_omie, r.fone, json_agg(json_build_object('id', n.id, 'tipo', n.tipo, 'texto', n.texto, 'autor', n.autor, 'criado_em', n.criado_em) ORDER BY n.id) AS notas
       FROM public.exec_notas n JOIN public.exec_requisicoes r ON r.id = n.requisicao_id
      WHERE n.enviada_em IS NULL AND (r.nota_enviada_em IS NULL OR r.nota_enviada_em < now() - interval '70 seconds')
      GROUP BY n.requisicao_id, r.empresa, r.cod_omie, r.fone LIMIT 20`);
  let n = 0;
  for (const g of pend.rows) {
    const texto = g.notas.map((x) => `${x.tipo === "cobranca" ? "COBRANÇA" : "INFO ADICIONAL"} (${quando(x.criado_em)}, ${x.autor}): ${x.texto}`).join(" | ");
    const r = await csa.anotar(g.empresa, Number(g.cod_omie), texto);
    const ids = g.notas.map((x) => x.id);
    await query("UPDATE public.exec_requisicoes SET nota_enviada_em=now() WHERE id=$1", [g.requisicao_id]);
    if (r.ok && r.dados.ok) {
      await query("UPDATE public.exec_notas SET enviada_em=now(), resultado='ok' WHERE id = ANY($1::bigint[])", [ids]);
      n++;
    } else if (!r.ok && r.status === 422 && /virou|pedido/i.test(String(r.erro)) || (r.ok && r.dados.virou_pedido)) {
      // já virou pedido: a nota fica no nosso histórico (banco), mas não vai mais para a requisição do Omie
      await query("UPDATE public.exec_notas SET enviada_em=now(), resultado='virou pedido: ficou só no histórico' WHERE id = ANY($1::bigint[])", [ids]);
    } else {
      await logSystem("executivo", "warn", "Nota não gravada no Omie (tenta de novo)", { cod: g.cod_omie, erro: r.ok ? r.dados.erro : r.erro });
    }
  }
  return n;
}
