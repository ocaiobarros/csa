// Fiscal (09/12/2026, pedido do Caio): quem cadastra os itens novos no Omie (Alenicia e Matheus) recebe no WhatsApp cada item que entra
// na fila da fiscal da CSA, com o botão para abrir a tela, e é lembrado do que está esperando. Quem pediu a peça fica aguardando:
// sem aviso, a fila só aparecia no topo da tela inicial da CSA.
//   - Item novo: avisa na hora (dias úteis, 7h–19h; fora disso, na manhã seguinte). Uma mensagem por rodada, com todos os novos.
//   - Esperando há mais de LEMBRETE_MIN: lembra, no máximo a cada LEMBRETE_MIN.
//   - Na janela de 24 h vai o texto com a lista e o botão da tela; fora dela, o modelo aprovado exec_cobranca_prazo (botão "Ver pendências").
//   - Ela escreve qualquer coisa ou toca o botão: o CSA-Infra+ responde com a fila.
//   - 15/12/2026: os itens criados automaticamente (conferir = true) também vêm, "para conferir"; avisa quando entram, mas não
//     lembra deles (quem pediu não está esperando: o produto já existe no Omie).
import { query } from "../db";
import { csa, type FilaFiscal, type FichaFiscal } from "./csa";
import { link, modelo, registrar, texto } from "./envio";
import { lembrarFoneWa, paraEnvio, type Numero } from "./numeros";

export const LEMBRETE_MIN = 120;
const MODELO = "exec_cobranca_prazo";
const MAX_LISTA = 6;
const primeiro = (n: string) => n.trim().split(/\s+/)[0] || n;
const horaUtil = () => {
  const d = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Campo_Grande" }));
  return d.getDay() >= 1 && d.getDay() <= 5 && d.getHours() >= 7 && d.getHours() < 19;
};
function tempo(min: number): string {
  const m = Math.max(0, Math.round(min));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
}
const minDesde = (f: FilaFiscal, s: string) => (Date.parse(f.agora.replace(" ", "T")) - Date.parse(s.replace(" ", "T"))) / 60000;

function linha(f: FilaFiscal, x: FichaFiscal): string {
  const quem = x.solicitante ? primeiro(x.solicitante.replace(/\s*\(.*$/, "")) : "";
  const eq = x.equipamento ? x.equipamento.split(/\s+/).slice(0, 6).join(" ") : "";
  const conf = x.conferir ? `🔎 criado automático${x.codigo ? ` (${x.codigo})` : ""}, para conferir` : "";
  return `• *${x.descricao || x.pedido_como}*\n  ${[conf, quem && `pedido por ${quem}`, eq, `há ${tempo(minDesde(f, x.criado_em))}`, x.erro ? "⚠️ o Omie recusou na última tentativa" : ""].filter(Boolean).join(" · ")}`;
}

const cadastrar = (f: FilaFiscal) => f.itens.filter((x) => !x.conferir);
const conferir = (f: FilaFiscal) => f.itens.filter((x) => x.conferir);

/** Título do aviso: quantos para cadastrar e quantos para conferir. */
function tituloDe(lista: FichaFiscal[], total: number, prefixo: string): string {
  const cad = lista.filter((x) => !x.conferir).length, conf = lista.length - cad;
  const partes = [cad ? `${cad === 1 ? "1 item novo" : `${cad} itens novos`} para cadastrar no Omie` : "",
    conf ? `${conf === 1 ? "1 item criado automaticamente" : `${conf} itens criados automaticamente`} para conferir` : ""].filter(Boolean);
  return `${prefixo} *${partes.join(" e ")}*${total > lista.length ? ` (${total} na fila)` : ""}`;
}

function corpo(f: FilaFiscal, titulo: string): string {
  const l = f.itens.slice(0, MAX_LISTA).map((x) => linha(f, x)).join("\n");
  const mais = f.itens.length > MAX_LISTA ? `\n…e mais ${f.itens.length - MAX_LISTA}.` : "";
  const fim = cadastrar(f).length
    ? `Quem pediu está aguardando. Confira o nome, os códigos e o NCM e aprove na CSA${conferir(f).length ? "; os criados automaticamente, marque como conferidos" : ""}:`
    : "Confira o nome, os códigos e o NCM e marque como conferido na CSA (se algo estiver errado, corrija no Omie):";
  return `${titulo}\n\n${l}${mais}\n\n${fim}`;
}

async function janelaAberta(n: Numero): Promise<boolean> {
  if (!n.fone_wa) return false;
  const r = await query("SELECT 1 FROM public.exec_log WHERE fone=$1 AND direcao='entrada' AND criado_em > now() - interval '23 hours 30 minutes' LIMIT 1", [n.fone_wa]);
  return (r.rowCount ?? 0) > 0;
}

/** Na janela: lista com o botão da tela. Fora: o modelo aprovado (total e quantos esperam há mais de LEMBRETE_MIN). */
async function enviar(n: Numero, f: FilaFiscal, titulo: string): Promise<{ ok: boolean; via: string; erro?: unknown }> {
  if (await janelaAberta(n)) {
    const r = await link(n.fone_wa!, corpo(f, titulo), "Abrir a fila", f.url);
    if (r.ok) return { ok: true, via: "janela" };
  }
  const vencidos = cadastrar(f).filter((x) => minDesde(f, x.criado_em) > LEMBRETE_MIN).length;
  const r = await modelo(n.fone_wa || paraEnvio(n), MODELO, [primeiro(n.nome), String(f.itens.length), String(vencidos)], ["fc:ver"]);
  return { ok: r.ok, via: "modelo", erro: r.ok ? undefined : r };
}

export async function rodadaFiscal(): Promise<Record<string, unknown>> {
  const nums = await query<Numero>("SELECT * FROM public.exec_numeros WHERE ativo AND perfil='fiscal' ORDER BY id");
  if (!nums.rowCount) return { fiscais: 0 };
  if (!horaUtil() && process.env.EXEC_MK_SEMPRE !== "1") return { fiscais: nums.rowCount, motivo: "fora do horário (dias úteis, 7h–19h)" };
  const r = await csa.cadastroFila();
  if (!r.ok) return { erro: r.erro };
  const f = r.dados;
  const out: Record<string, unknown> = { fila: f.itens.length };
  for (const n of nums.rows) {
    const vistos = new Set((await query<{ ficha: number }>("SELECT ficha FROM public.exec_fiscal_visto WHERE numero_id=$1", [n.id])).rows.map((x) => x.ficha));
    const novos = f.itens.filter((x) => !vistos.has(x.id));
    const ult = (await query<{ min: number }>("SELECT extract(epoch FROM now() - avisado_em)/60 AS min FROM public.exec_fiscal_aviso WHERE numero_id=$1", [n.id])).rows[0]?.min;
    const esperando = cadastrar(f).filter((x) => minDesde(f, x.criado_em) > LEMBRETE_MIN);
    let titulo = "";
    if (novos.length) titulo = tituloDe(novos, f.itens.length, novos.every((x) => x.conferir) ? "🔎" : "📋");
    else if (esperando.length && (ult === undefined || ult >= LEMBRETE_MIN)) titulo = `⏰ *${esperando.length === 1 ? "1 item espera" : `${esperando.length} itens esperam`} cadastro há mais de ${tempo(LEMBRETE_MIN)}*`;
    if (!titulo) { out[n.nome] = "nada novo"; continue; }
    // novos primeiro na lista
    const ordem = { ...f, itens: [...novos, ...f.itens.filter((x) => !novos.includes(x))] };
    const e = await enviar(n, ordem, titulo);
    out[n.nome] = e.ok ? `avisado (${e.via})` : `não foi: ${JSON.stringify(e.erro ?? "").slice(0, 120)}`;
    if (!e.ok) continue;
    for (const x of f.itens) await query("INSERT INTO public.exec_fiscal_visto (numero_id, ficha) VALUES ($1,$2) ON CONFLICT DO NOTHING", [n.id, x.id]);
    await query("INSERT INTO public.exec_fiscal_aviso (numero_id, avisado_em) VALUES ($1, now()) ON CONFLICT (numero_id) DO UPDATE SET avisado_em=now()", [n.id]);
  }
  return out;
}

/** Ela escreveu ou tocou "Ver pendências": responde com a fila (e o que ela viu não vira aviso de novo). */
export async function atenderFiscal(n: Numero, e: { fone: string; tipo: string; texto?: string; botao?: string }): Promise<void> {
  await lembrarFoneWa(n, e.fone);
  // 15/12/2026: botão do modelo de cobrança (Programados atrasados): a fila dos Programados está na CSA
  if (e.botao === "rel:ver") {
    const csaUrl = (process.env.CSA_URL || "").replace(/\/$/, "");
    return void (await link(e.fone, `${primeiro(n.nome)}, os Programados (P4) atrasados estão na sua fila da CSA. Quem pegar primeiro fica com ele; depois de pagar, anexe o comprovante.`,
      "Abrir a CSA", `${csaUrl}/front/ticket.php`));
  }
  const r = await csa.cadastroFila();
  if (!r.ok) return void (await texto(e.fone, "Não consegui ler a fila de cadastro da CSA agora. Tente de novo em alguns minutos."));
  const f = r.dados;
  if (!f.itens.length) return void (await texto(e.fone, `Olá, ${primeiro(n.nome)}. A fila de cadastro está vazia: nenhum item esperando. Eu te aviso aqui quando entrar um novo.`));
  await link(e.fone, corpo(f, tituloDe(f.itens, f.itens.length, "📋")), "Abrir a fila", f.url);
  for (const x of f.itens) await query("INSERT INTO public.exec_fiscal_visto (numero_id, ficha) VALUES ($1,$2) ON CONFLICT DO NOTHING", [n.id, x.id]);
  await query("INSERT INTO public.exec_fiscal_aviso (numero_id, avisado_em) VALUES ($1, now()) ON CONFLICT (numero_id) DO UPDATE SET avisado_em=now()", [n.id]);
  await registrar(e.fone, "acao", "fiscal:fila", null, String(f.itens.length));
}
