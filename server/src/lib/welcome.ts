// Mensagem de boas-vindas no WhatsApp, disparada na PRIMEIRA ativação paga.
// É chamada dos dois caminhos que ativam a assinatura (webhook do Mercado Pago e
// a rede de segurança do poll). Para não mandar duas vezes, a claim é atômica:
// só quem conseguir gravar welcome_sent_at (de NULL para agora) envia.

import { one, query } from "../db";
import { sendWhatsApp } from "../whatsapp/baileys";
import { isCloudProvider, sendTemplateCloud, sendTextCloud } from "../whatsapp/cloud";
import { chatText } from "../ai/client";
import { titleCaseName } from "./names";
import { logSystem } from "./syslog";

const SOURCE = "welcome-message";

type Gender = "m" | "f" | "n";

// Usa a IA pra inferir o gênero provável do primeiro nome, pra humanizar a
// saudação (bem-vindo/bem-vinda). Sem IA ou incerto → neutro (sem gênero).
async function detectGender(firstName: string): Promise<Gender> {
  if (!firstName) return "n";
  try {
    const out = await chatText(
      "Classifique o gênero provável de um primeiro nome brasileiro. Responda SÓ com uma letra, sem pontuação: m (masculino), f (feminino) ou n (neutro/incerto).",
      firstName,
      10,
    );
    const c = (out ?? "").trim().toLowerCase().charAt(0);
    return c === "m" || c === "f" ? c : "n";
  } catch {
    return "n";
  }
}

function buildWelcome(fullName: string | null, gender: Gender = "n"): string {
  const first = titleCaseName(fullName).split(" ")[0];
  const ola = first ? `Opa, ${first}!` : "Opa!";
  const saudacao =
    gender === "m"
      ? `${ola} Seja muito bem-vindo ao *CSA-Infra+ Money* 🧉`
      : gender === "f"
        ? `${ola} Seja muito bem-vinda ao *CSA-Infra+ Money* 🧉`
        : `${ola} Que bom ter você no *CSA-Infra+ Money* 🧉`;
  return [
    saudacao,
    "",
    "Seu plano tá ativo! Eu sou a *Capi*, sua assistente aqui no *CSA-Infra+ Money* 🧉 — é só falar comigo naturalmente, por *texto ou áudio*, como você falaria com um amigo. Eu anoto, organizo e te mostro tudo. 😉",
    "",
    "Olha só o que eu faço por você:",
    "",
    "💸 *Gastos e receitas*",
    "• “Gastei 50 no mercado” • “Recebi o salário de 2000”",
    "• “Comprei uma TV em 10x de 300” (parcelo sozinho)",
    "• Errou? “apaga o último” ou “corrige pra 30” — eu ajusto na hora",
    "",
    "💳 *Cartão de crédito* (o que mais dá controle!)",
    "• Cadastre com o limite: “cartão Nubank fecha dia 10 vence dia 17 *limite 5000*”",
    "• Use: “gastei 200 no cartão Nubank” • parcelado também",
    "• “Fatura do Nubank?” • “Paguei a fatura”",
    "• A compra *não sai do seu saldo* até você pagar a fatura, eu te *aviso antes de estourar o limite*, mostro o *disponível* e ainda *concilio com o app do banco*. 😎",
    "",
    "📊 *Consultas na hora*",
    "• “Quanto gastei hoje?” • “Saldo do mês”",
    "• “Gastei mais que mês passado?” (eu comparo)",
    "• “Resumo do mês” → te mando um *gráfico* 📈",
    "",
    "🎯 *Metas que te avisam*",
    "• “Põe um teto de 500 em alimentação” — aviso quando chegar perto",
    "",
    "📅 *Agenda e cobranças*",
    "• “Reunião amanhã às 14h” (te lembro antes) • “Tarefa: ligar pro contador”",
    "• “Cobrar João 500 dia 10” • “Quem me deve?” (também te lembro)",
    "",
    "📎 *Comprovantes*",
    "• Manda a foto ou o PDF do recibo que eu guardo pra você",
    "",
    "🖥️ E tem um *painel web* no site pra você *gerenciar tudo*: editar e apagar lançamentos, filtrar por categoria, acompanhar cartões e metas, ver relatórios e gráficos e baixar seus comprovantes.",
    "",
    "Quer o menu completo? É só mandar *ajuda*. 🙌",
    "",
    "Bora começar? Me conta um gasto ou uma receita do seu dia. 🚀",
  ].join("\n");
}

// Primeiro toque na ativação/reenvio. Na Cloud API (fora da janela de 24h) só um
// template entrega — mandamos um convite curto ("manda um oi"); a boas-vindas
// COMPLETA vai quando o cliente responde (maybeSendFullWelcome). No Baileys,
// manda a boas-vindas completa direto.
async function sendActivation(phone: string, fullName: string | null, waJid: string | null): Promise<boolean> {
  if (isCloudProvider()) {
    const first = titleCaseName(fullName).split(" ")[0] || "por aqui";
    // modelo da Meta para o primeiro toque (WHATSAPP_TEMPLATE_ATIVACAO); sem ele, não envia
    const modelo = process.env.WHATSAPP_TEMPLATE_ATIVACAO?.trim();
    return modelo ? sendTemplateCloud(phone, modelo, "pt_BR", [first]) : false;
  }
  const gender = await detectGender((fullName ?? "").trim().split(/\s+/)[0]);
  return sendWhatsApp(phone, buildWelcome(fullName, gender), waJid);
}

// Cloud API: na 1a interação do cliente ATIVO (janela de 24h aberta), manda a
// boas-vindas COMPLETA por texto livre — uma única vez. Chamado do router.
export async function maybeSendFullWelcome(userId: string): Promise<void> {
  if (!isCloudProvider()) return;
  const claimed = await one<{ phone_number: string | null; full_name: string | null }>(
    `UPDATE public.profiles
        SET welcome_full_sent_at = now()
      WHERE id = $1 AND subscription_status = 'active'
        AND welcome_full_sent_at IS NULL AND phone_number IS NOT NULL
      RETURNING phone_number, full_name`,
    [userId],
  ).catch(() => null);
  if (!claimed?.phone_number) return;
  try {
    const gender = await detectGender((claimed.full_name ?? "").trim().split(/\s+/)[0]);
    const ok = await sendTextCloud(claimed.phone_number, buildWelcome(claimed.full_name, gender));
    if (!ok) await query("UPDATE public.profiles SET welcome_full_sent_at = NULL WHERE id = $1", [userId]);
    await logSystem(SOURCE, ok ? "info" : "warn", ok ? "Boas-vindas completa enviada" : "Boas-vindas completa falhou", {}, userId);
  } catch (err) {
    await query("UPDATE public.profiles SET welcome_full_sent_at = NULL WHERE id = $1", [userId]).catch(() => {});
    await logSystem(SOURCE, "warn", "Falha na boas-vindas completa", { error: (err as Error).message }, userId);
  }
}

// Envia a boas-vindas se (e somente se) ainda não foi enviada para este usuário.
// Seguro para chamar de vários lugares e em paralelo.
export async function sendWelcomeMessage(userId: string): Promise<void> {
  // Reivindicação atômica: quem "vira" welcome_sent_at de NULL para agora é o
  // único que envia. Os demais recebem null aqui e param.
  const claimed = await one<{ phone_number: string | null; wa_jid: string | null; full_name: string | null }>(
    `UPDATE public.profiles
        SET welcome_sent_at = now()
      WHERE id = $1 AND welcome_sent_at IS NULL
      RETURNING phone_number, wa_jid, full_name`,
    [userId],
  ).catch(() => null);

  if (!claimed) return; // já enviada antes (ou concorrência perdida)

  if (!claimed.phone_number) {
    await logSystem(SOURCE, "warn", "Ativado sem telefone no perfil — boas-vindas não enviada", {}, userId);
    return;
  }

  try {
    const ok = await sendActivation(claimed.phone_number, claimed.full_name, claimed.wa_jid);
    await logSystem(SOURCE, ok ? "info" : "warn",
      ok ? "Boas-vindas (ativação) enviada" : "Boas-vindas de ativação não entregue", {}, userId);
  } catch (err) {
    await logSystem(SOURCE, "warn", "Falha ao enviar boas-vindas", { error: (err as Error).message }, userId);
  }
}

// Reenvio manual pelo admin: zera a trava e dispara de novo. Retorna se foi enviada.
export async function resendWelcomeMessage(userId: string): Promise<boolean> {
  const p = await one<{ phone_number: string | null; wa_jid: string | null; full_name: string | null }>(
    "SELECT phone_number, wa_jid, full_name FROM public.profiles WHERE id = $1", [userId]);
  if (!p?.phone_number) return false;
  await query("UPDATE public.profiles SET welcome_sent_at = NULL, welcome_full_sent_at = NULL WHERE id = $1", [userId]);
  const ok = await sendActivation(p.phone_number, p.full_name, p.wa_jid);
  await query("UPDATE public.profiles SET welcome_sent_at = now() WHERE id = $1", [userId]);
  await logSystem(SOURCE, ok ? "info" : "warn", ok ? "Boas-vindas reenviada pelo admin" : "Reenvio de boas-vindas falhou", {}, userId);
  return ok;
}
