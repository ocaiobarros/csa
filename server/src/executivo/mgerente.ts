// Gerente de Manutenção (04/12/2026): a Helena mantém o gerente informado sobre os pedidos da manutenção, com os dados do kanban
// da CSA (fase, com quem está, há quanto tempo, número do pedido do Omie).
//   - Ele pergunta: "resumo", "atrasados", "P1", o número de um pedido, um prefixo (CP-057), uma peça ou um fornecedor.
//   - "Quem pede sem dados": por pessoa, nos últimos 30 dias, as requisições de peça pelo WhatsApp que foram para a fiscal (Alenicia)
//     porque a IA não achou o código, e as que saíram sem código e sem foto.
//   - A rodada (a cada minuto) avisa o que mudou de fase, no máximo a cada 30 min, só em horário comercial e só dentro da janela de
//     24 h do WhatsApp (fora dela a Meta não deixa escrever livre: o resumo vem quando ele chamar).
import { query } from "../db";
import { logger } from "../logger";
import { csa, kanbanManutencao, type CartaoManutencao, type QuadroManutencao } from "./csa";
import { botoes, registrar, texto } from "./envio";
import { lembrarFoneWa, type Numero } from "./numeros";

const FASE: Record<string, string> = {
  requisicao: "🟣 Requisição (Compras cotando)", pedido: "🔵 Pedido (aprovar no Omie)", pagamento: "🔷 Abrir pagamento na CSA",
  compras: "🟠 Aprovação do Compras", diretoria: "🩷 Diretoria (Sr. Sérgio)", financeiro: "🟧 Financeiro (pagamento)", pago: "🟢 Pago",
};
const AVISO_MIN = 30;
const MAX_LISTA = 8;
const BOTOES = [{ id: "mk:atrasados", titulo: "⏰ Atrasados" }, { id: "mk:p1", titulo: "🔴 Só P1" }, { id: "mk:resumo", titulo: "📋 Resumo" }];

const primeiro = (n: string) => n.trim().split(/\s+/)[0] || n;
function tempo(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.floor(m / 60)} h`;
  return `${Math.floor(m / 1440)} d`;
}
// as datas da CSA vêm no fuso do servidor dela: a diferença é feita contra o "agora" que a própria CSA manda
let agoraCsa = "";
const minDesde = (s: string) => (Date.parse((agoraCsa || s).replace(" ", "T")) - Date.parse(s.replace(" ", "T"))) / 60000;
const numero = (c: CartaoManutencao) => (c.coluna === "requisicao" ? `Req. ${c.requisicao || c.pedido || "?"}` : `Pedido ${c.pedido || "?"}`);
const brl = (v: number | null) => (v ? v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "");

function linha(c: CartaoManutencao): string {
  const eq = [c.prefixo, c.equipamento].filter(Boolean).join(" ");
  const itens = c.itens.length > 90 ? c.itens.slice(0, 88) + "…" : c.itens;
  const com = c.coluna === "pago" ? `pago há ${tempo(minDesde(c.desde))}` : `com ${primeiro(c.com)} há ${tempo(minDesde(c.desde))}${c.atrasado && c.min_atraso ? ` · ⏰ atrasado ${tempo(c.min_atraso)}` : ""}`;
  return `*${numero(c)}* ${c.nivel}${eq ? ` · ${eq}` : ""}\n${itens}\n${FASE[c.coluna] ?? c.coluna} · ${com}${c.valor ? ` · ${brl(c.valor)}` : ""}`;
}

async function quadro(fone: string): Promise<QuadroManutencao | null> {
  const r = await csa.manutencao();
  if (!r.ok) {
    await texto(fone, "Não consegui ler o quadro da manutenção na CSA agora. Tenta de novo em alguns minutos.");
    return null;
  }
  agoraCsa = r.dados.agora;
  return r.dados;
}

async function resumo(n: Numero, fone: string, q: QuadroManutencao): Promise<void> {
  const abertos = q.cards.filter((c) => c.coluna !== "pago");
  const linhas = q.colunas.filter((c) => c.chave !== "pago").map((col) => {
    const ls = abertos.filter((c) => c.coluna === col.chave);
    const atr = ls.filter((c) => c.atrasado).length;
    return `${FASE[col.chave]}: *${ls.length}*${atr ? ` (${atr} atrasado${atr > 1 ? "s" : ""})` : ""}`;
  });
  const pagos = q.cards.filter((c) => c.coluna === "pago").length;
  await botoes(fone, `${primeiro(n.nome)}, a manutenção agora:\n\n${linhas.join("\n")}\n🟢 Pagos em 7 dias: *${pagos}*\n\n`
    + `Me manda o número do pedido, o prefixo da máquina ou o nome da peça que eu te digo onde está. Para ver quem pede peça sem dados, escreve *sem dados*. Quadro ao vivo: ${kanbanManutencao()}`, BOTOES);
}

export interface FaltaDados { nome: string; perfil: string; total: number; fiscal: number; sem_nada: number }

/** Por pessoa (30 dias): requisições de peça, quantas foram para a fiscal por falta de dados e quantas saíram sem código e sem foto. */
export async function faltaDeDados(dias = 30): Promise<FaltaDados[]> {
  const r = await query<FaltaDados>(`
    SELECT coalesce(nullif(nome, ''), fone) AS nome, coalesce(perfil, '') AS perfil, count(*)::int AS total,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(itens) i WHERE coalesce(i->>'revisar', '') <> ''))::int AS fiscal,
           count(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(itens) i
             WHERE coalesce(i->>'sem_codigo', 'false') = 'true' AND coalesce(i->>'foto_ok', 'false') <> 'true' AND coalesce(i->'produto', 'null') = 'null'))::int AS sem_nada
      FROM public.exec_requisicoes
     WHERE tipo = 'peca' AND etapa <> 'cancelada' AND criado_em > now() - make_interval(days => $1)
     GROUP BY 1, 2
    HAVING count(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(itens) i WHERE coalesce(i->>'revisar', '') <> '')) > 0
        OR count(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(itens) i
             WHERE coalesce(i->>'sem_codigo', 'false') = 'true' AND coalesce(i->>'foto_ok', 'false') <> 'true' AND coalesce(i->'produto', 'null') = 'null')) > 0
     ORDER BY 4 DESC, 5 DESC, 3 DESC
     LIMIT 15`, [dias]);
  return r.rows;
}

async function semDados(fone: string): Promise<void> {
  const ls = await faltaDeDados();
  if (!ls.length) return void (await botoes(fone, "Nos últimos 30 dias ninguém pediu peça sem dados. 👍", BOTOES));
  const pct = (a: number, b: number) => `${Math.round((a / Math.max(1, b)) * 100)}%`;
  await botoes(fone, `📉 *Quem pede peça sem dados* (30 dias, pelo WhatsApp)\n\n${ls.map((x) =>
    `*${x.nome}*: ${x.total} requisiç${x.total > 1 ? "ões" : "ão"} de peça · ${x.fiscal} para a fiscal por falta de dados (${pct(x.fiscal, x.total)}) · ${x.sem_nada} sem código e sem foto`).join("\n")}`
    + "\n\n\"Para a fiscal\" = a IA não achou o código certo nem na internet e a Alenicia teve que resolver.", BOTOES);
}

async function lista(fone: string, titulo: string, cs: CartaoManutencao[]): Promise<void> {
  if (!cs.length) return void (await botoes(fone, `${titulo}: nenhum agora. 👍`, BOTOES));
  const ordem: Record<string, number> = { P1: 0, P2: 1, P3: 2, P4: 3 };
  const ls = [...cs].sort((a, b) => Number(b.atrasado) - Number(a.atrasado) || (ordem[a.nivel] ?? 9) - (ordem[b.nivel] ?? 9) || (b.min_atraso ?? 0) - (a.min_atraso ?? 0));
  const mais = ls.length > MAX_LISTA ? `\n\n…e mais ${ls.length - MAX_LISTA}. Veja todos no quadro: ${kanbanManutencao()}` : "";
  await botoes(fone, `${titulo} (${cs.length}):\n\n${ls.slice(0, MAX_LISTA).map(linha).join("\n\n")}${mais}`, BOTOES);
}

function buscar(q: QuadroManutencao, msg: string): CartaoManutencao[] {
  const nums = msg.match(/\d{3,}/g) ?? [];
  if (nums.length) {
    const achou = q.cards.filter((c) => nums.some((n) => [c.pedido, c.requisicao, String(c.chamado ?? "")].some((x) => x && x.replace(/^0+/, "") === n.replace(/^0+/, ""))));
    if (achou.length) return achou;
  }
  const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const palavras = norm(msg).split(/[^a-z0-9-]+/).filter((w) => w.length >= 3 && !["pedido", "como", "esta", "onde", "qual", "peca", "pecas", "the", "que", "pra", "para", "tem"].includes(w));
  if (!palavras.length) return [];
  return q.cards.filter((c) => {
    const t = norm([c.prefixo, c.equipamento, c.itens, c.fornecedor, c.com].filter(Boolean).join(" "));
    return palavras.every((w) => t.includes(w));
  });
}

/** Mensagem (texto, áudio já transcrito ou botão) do gerente. */
export async function atenderGerente(n: Numero, e: { fone: string; tipo: string; texto?: string; botao?: string }): Promise<void> {
  await lembrarFoneWa(n, e.fone);
  const q = await quadro(e.fone);
  if (!q) return;
  // o que ele já viu agora não vira aviso de mudança depois
  await guardarVisto(n.id, q);
  const b = e.botao ?? "";
  const msg = (e.texto ?? "").trim();
  if (b === "mk:atrasados" || (!b && /atras/i.test(msg))) return void (await lista(e.fone, "⏰ Atrasados", q.cards.filter((c) => c.atrasado && c.coluna !== "pago")));
  if (b === "mk:p1" || (!b && /\bp1\b|cr[ií]tic/i.test(msg))) return void (await lista(e.fone, "🔴 P1 em andamento", q.cards.filter((c) => c.nivel === "P1" && c.coluna !== "pago")));
  if (b === "mk:resumo" || !msg || /^(oi|ol[aá]|bom dia|boa tarde|boa noite|resumo|status|menu|como (est[aã]o|t[aá]))\b/i.test(msg)) return void (await resumo(n, e.fone, q));
  if (/sem dado|falta de dado|faltou dado|m[ií]nimo|quem pede/i.test(msg)) return void (await semDados(e.fone));
  const achados = buscar(q, msg);
  if (achados.length) return void (await lista(e.fone, `🔎 "${msg.slice(0, 40)}"`, achados));
  await botoes(e.fone, `Não achei pedido da manutenção com "${msg.slice(0, 40)}". Pode me mandar o número do pedido, o prefixo da máquina (ex.: CP-057) ou o nome da peça.`, BOTOES);
}

async function guardarVisto(numeroId: number, q: QuadroManutencao): Promise<Map<string, string>> {
  const antes = new Map<string, string>();
  const r = await query<{ chave: string; coluna: string }>("SELECT chave, coluna FROM public.exec_mk_visto WHERE numero_id=$1", [numeroId]);
  for (const x of r.rows) antes.set(x.chave, x.coluna);
  const chaves = q.cards.map(chave);
  const colunas = q.cards.map((c) => c.coluna);
  await query(`INSERT INTO public.exec_mk_visto (numero_id, chave, coluna) SELECT $1, k, c FROM unnest($2::text[], $3::text[]) AS t(k, c)
    ON CONFLICT (numero_id, chave) DO UPDATE SET coluna = EXCLUDED.coluna, visto_em = now()`, [numeroId, chaves, colunas]);
  await query("DELETE FROM public.exec_mk_visto WHERE numero_id=$1 AND visto_em < now() - interval '30 days'", [numeroId]);
  return antes;
}
const chave = (c: CartaoManutencao) => (c.pedido ? `${c.empresa}|${c.pedido}` : c.id);

const horarioComercial = () => {
  const d = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Campo_Grande" }));
  return d.getDay() >= 1 && d.getDay() <= 5 && d.getHours() >= 7 && d.getHours() < 19;
};

/** Rodada: avisa cada gerente do que mudou de fase desde o último aviso (na janela de 24 h, em horário comercial). */
export async function rodadaGerente(): Promise<Record<string, unknown>> {
  const nums = await query<Numero>("SELECT * FROM public.exec_numeros WHERE ativo AND perfil='manutencao_gestor' AND fone_wa IS NOT NULL");
  if (!nums.rowCount) return { gerentes: 0 };
  if (!horarioComercial() && process.env.EXEC_MK_SEMPRE !== "1") return { fora_do_horario: true }; // EXEC_MK_SEMPRE: só o teste
  let q: QuadroManutencao | null = null;
  const out: Record<string, unknown> = {};
  for (const n of nums.rows) {
    try {
      const jan = await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND direcao='entrada' AND criado_em > now() - interval '23 hours 30 minutes' LIMIT 1", [n.fone_wa]);
      if (!jan.rowCount) { out[n.nome] = "fora da janela de 24 h"; continue; }
      const av = await query("SELECT 1 FROM public.exec_mk_aviso WHERE numero_id=$1 AND avisado_em > now() - ($2 || ' minutes')::interval", [n.id, String(AVISO_MIN)]);
      if (av.rowCount) { out[n.nome] = "avisado há pouco"; continue; }
      if (!q) {
        const r = await csa.manutencao();
        if (!r.ok) return { erro: r.erro };
        q = r.dados;
        agoraCsa = q.agora;
      }
      const primeiraVez = !(await query("SELECT 1 FROM public.exec_mk_visto WHERE numero_id=$1 LIMIT 1", [n.id])).rowCount;
      const antes = await guardarVisto(n.id, q);
      if (primeiraVez) { out[n.nome] = "primeira leitura guardada"; continue; }
      const mudou = q.cards.filter((c) => antes.get(chave(c)) !== c.coluna);
      if (!mudou.length) { out[n.nome] = "nada mudou"; continue; }
      const ordem = Object.keys(FASE);
      mudou.sort((a, b) => ordem.indexOf(b.coluna) - ordem.indexOf(a.coluna));
      const ls = mudou.slice(0, MAX_LISTA).map((c) => `• *${numero(c)}*${c.prefixo ? ` ${c.prefixo}` : ""} → ${FASE[c.coluna] ?? c.coluna}${c.coluna !== "pago" ? ` (com ${primeiro(c.com)})` : ""}`);
      const mais = mudou.length > MAX_LISTA ? `\n…e mais ${mudou.length - MAX_LISTA}.` : "";
      const r = await botoes(n.fone_wa!, `🔧 Mudanças na manutenção:\n\n${ls.join("\n")}${mais}\n\nQuadro ao vivo: ${kanbanManutencao()}`, BOTOES);
      await registrar(n.fone_wa!, "acao", "mk_aviso", null, `${mudou.length} mudança(s)`, { ok: r.ok });
      await query(`INSERT INTO public.exec_mk_aviso (numero_id, avisado_em) VALUES ($1, now()) ON CONFLICT (numero_id) DO UPDATE SET avisado_em = now()`, [n.id]);
      out[n.nome] = `${mudou.length} mudança(s) avisada(s)`;
    } catch (e) {
      logger.warn({ err: (e as Error).message }, "Executivo: rodada do gerente de manutenção falhou");
      out[n.nome] = { erro: (e as Error).message };
    }
  }
  return out;
}
