// Trava de gasto da Meta (21/12/2026, pedido do Caio): no máximo R$ 300 por mês no WhatsApp.
// A Meta não tem limite de gasto para a conta do WhatsApp; então a Helena conta sozinha.
//   - Só modelos (templates) são cobrados; texto, botão etc. dentro da janela de 24 h são grátis e continuam.
//   - O webhook de status traz pricing.billable/category de cada mensagem: cada cobrada entra em wa_custo (registrarCobranca).
//   - gasto do mês = soma(categoria × preço em US$) × câmbio. Antes de cada modelo: se gasto + o modelo mais caro passa do
//     limite, não envia (podeEnviarModelo). Avisa o admin (WA_LIMITE_AVISAR) aos 80% e aos 100%, uma vez por mês cada.
// Configuração no server.env (todos opcionais): WA_LIMITE_MENSAL_BRL=300, WA_CAMBIO_USD_BRL=6,
//   WA_PRECO_USD_MARKETING=0.0625, WA_PRECO_USD_UTILITY=0.0068, WA_PRECO_USD_AUTHENTICATION=0.0068, WA_LIMITE_AVISAR=55679...
// Os preços padrão são a tabela da Meta para o Brasil; o câmbio padrão é de propósito acima do real (trava antes, nunca depois).

import { query } from "../db";
import { logSystem } from "./syslog";

const num = (v: string | undefined, d: number) => { const n = Number(String(v ?? "").replace(",", ".")); return Number.isFinite(n) && n > 0 ? n : d; };

export function config() {
  return {
    limite: num(process.env.WA_LIMITE_MENSAL_BRL, 300),
    cambio: num(process.env.WA_CAMBIO_USD_BRL, 6),
    preco: {
      marketing: num(process.env.WA_PRECO_USD_MARKETING, 0.0625),
      utility: num(process.env.WA_PRECO_USD_UTILITY, 0.0068),
      authentication: num(process.env.WA_PRECO_USD_AUTHENTICATION, 0.0068),
    } as Record<string, number>,
    avisar: (process.env.WA_LIMITE_AVISAR || "").split(",").map((s) => s.replace(/\D/g, "")).filter(Boolean),
  };
}

const mesAtual = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Campo_Grande" }).slice(0, 7);

/** Preço em R$ de uma mensagem da categoria (categoria desconhecida = a mais cara). */
export function precoBRL(categoria: string): number {
  const c = config();
  const usd = c.preco[categoria.toLowerCase()] ?? Math.max(...Object.values(c.preco));
  return usd * c.cambio;
}

let cache: { em: number; mes: string; valor: number } | null = null;

/** Gasto estimado do mês corrente (horário de MS), em R$. Cache de 30 s. */
export async function gastoDoMes(fresco = false): Promise<number> {
  const mes = mesAtual();
  if (!fresco && cache && cache.mes === mes && Date.now() - cache.em < 30_000) return cache.valor;
  const r = await query<{ categoria: string; n: string }>(
    `SELECT lower(categoria) AS categoria, count(*) AS n FROM public.wa_custo
      WHERE to_char(criado_em AT TIME ZONE 'America/Campo_Grande', 'YYYY-MM') = $1 GROUP BY 1`, [mes]);
  const valor = r.rows.reduce((s, x) => s + Number(x.n) * precoBRL(x.categoria), 0);
  cache = { em: Date.now(), mes, valor };
  return valor;
}

/** Status do webhook: guarda a mensagem cobrada (uma vez por wamid) e confere os avisos. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function registrarCobranca(st: any): Promise<void> {
  const p = st?.pricing;
  if (!st?.id || !p || p.billable !== true) return;
  try {
    const r = await query(
      `INSERT INTO public.wa_custo (wamid, fone, categoria, tipo) VALUES ($1,$2,$3,$4) ON CONFLICT (wamid) DO NOTHING`,
      [String(st.id), st.recipient_id ? String(st.recipient_id) : null, String(p.category || "desconhecida"), p.type ? String(p.type) : null]);
    if (r.rowCount) { cache = null; await conferirAvisos(); }
  } catch (e) {
    await logSystem("limite-meta", "error", "Falha ao registrar cobrança", { error: (e as Error).message });
  }
}

let ultimaTentativa = 0;

/** Avisa o admin aos 80% e aos 100% (texto: grátis, mas só chega com a janela de 24 h aberta; se não chegou, tenta de novo no máx. a cada 1 h). */
export async function conferirAvisos(): Promise<void> {
  const c = config();
  const gasto = await gastoDoMes(true);
  const nivel = gasto >= c.limite ? 100 : gasto >= c.limite * 0.8 ? 80 : 0;
  if (!nivel || !c.avisar.length) return;
  const mes = mesAtual();
  const ja = await query("SELECT 1 FROM public.wa_custo_aviso WHERE mes=$1 AND nivel>=$2", [mes, nivel]);
  if (ja.rowCount) return;
  if (Date.now() - ultimaTentativa < 60 * 60_000) return; // só depois de uma tentativa que não chegou
  const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const msg = nivel === 100
    ? `CSA-Infra+: o gasto do WhatsApp chegou ao limite do mês (${reais(gasto)} de ${reais(c.limite)}). As mensagens pagas (modelos fora da janela de 24 h) foram suspensas até o dia 1º. As respostas a quem escreve continuam.`
    : `CSA-Infra+: o gasto do WhatsApp chegou a 80% do limite do mês (${reais(gasto)} de ${reais(c.limite)}). Ao chegar em ${reais(c.limite)}, as mensagens pagas param até o dia 1º.`;
  const { texto } = await import("../executivo/envio");
  let entregue = false;
  for (const f of c.avisar) entregue = (await texto(f, msg)).ok || entregue;
  await logSystem("limite-meta", nivel === 100 ? "error" : "warn", `Gasto do WhatsApp em ${nivel}% do limite`, { gasto: Number(gasto.toFixed(2)), limite: c.limite, entregue });
  if (!entregue) ultimaTentativa = Date.now();
  if (entregue) await query("INSERT INTO public.wa_custo_aviso (mes, nivel) VALUES ($1,$2) ON CONFLICT DO NOTHING", [mes, nivel]);
}

/** Antes de cada modelo (a mensagem paga): false se este envio passaria do limite do mês. Erro de banco = bloqueia (trava segura). */
export async function podeEnviarModelo(nome: string, fone: string): Promise<boolean> {
  try {
    const c = config();
    const gasto = await gastoDoMes();
    if (gasto + precoBRL("marketing") <= c.limite) return true;
    await logSystem("limite-meta", "warn", "Modelo não enviado: limite mensal do WhatsApp", { modelo: nome, fone, gasto: Number(gasto.toFixed(2)), limite: c.limite });
    void conferirAvisos().catch(() => {});
    return false;
  } catch (e) {
    await logSystem("limite-meta", "error", "Trava de gasto sem conseguir somar: modelo bloqueado", { modelo: nome, error: (e as Error).message });
    return false;
  }
}
