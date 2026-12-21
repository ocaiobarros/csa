// Envios do CSA-Infra+ pela WhatsApp Cloud API: texto, botões, documento e modelo (template).
// Tudo que sai fica em exec_log.

import { cloudConfig } from "../whatsapp/cloud";
import { logSystem } from "../lib/syslog";
import { query } from "../db";
import { podeEnviarModelo } from "../lib/limiteMeta";

const GRAPH = "https://graph.facebook.com/v21.0";

export interface Envio { ok: boolean; janelaFechada: boolean; wamid?: string; erro?: string }

async function post(corpo: Record<string, unknown>): Promise<Envio> {
  const { token, phoneNumberId } = cloudConfig();
  if (!token || !phoneNumberId) return { ok: false, janelaFechada: false, erro: "WhatsApp não configurado" };
  try {
    const res = await fetch(`${GRAPH}/${phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...corpo }),
    });
    const j = (await res.json().catch(() => null)) as { messages?: { id: string }[]; error?: { code?: number; message?: string } } | null;
    if (res.ok) return { ok: true, janelaFechada: false, wamid: j?.messages?.[0]?.id };
    const code = j?.error?.code;
    const janelaFechada = code === 131047 || code === 131051 || code === 131026;
    if (!janelaFechada) await logSystem("executivo", "warn", "Falha no envio", { code, msg: j?.error?.message, tipo: corpo.type });
    return { ok: false, janelaFechada, erro: j?.error?.message };
  } catch (e) {
    await logSystem("executivo", "error", "Erro de rede no envio", { error: (e as Error).message });
    return { ok: false, janelaFechada: false, erro: (e as Error).message };
  }
}

export async function registrar(fone: string, direcao: "entrada" | "saida" | "acao", tipo: string, ticket: number | null, texto: string | null, resultado: unknown = null): Promise<void> {
  await query(
    "INSERT INTO public.exec_log (fone, direcao, tipo, ticket, texto, resultado) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
    [fone, direcao, tipo, ticket, texto ? texto.slice(0, 4000) : null, resultado === null ? null : JSON.stringify(resultado)],
  ).catch(() => {});
}

const corta = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export async function texto(fone: string, corpo: string, ticket: number | null = null): Promise<Envio> {
  const r = await post({ to: fone, type: "text", text: { preview_url: false, body: corta(corpo, 4000) } });
  await registrar(fone, "saida", "texto", ticket, corpo, r.ok ? null : r);
  return r;
}

/** Até 3 botões (título até 20 caracteres). */
export async function botoes(fone: string, corpo: string, lista: { id: string; titulo: string }[], ticket: number | null = null, rodape?: string): Promise<Envio> {
  const r = await post({
    to: fone,
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: corta(corpo, 1024) },
      ...(rodape ? { footer: { text: corta(rodape, 60) } } : {}),
      action: { buttons: lista.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id.slice(0, 256), title: corta(b.titulo, 20) } })) },
    },
  });
  await registrar(fone, "saida", "botoes", ticket, corpo, r.ok ? { botoes: lista.map((b) => b.id) } : r);
  return r;
}

export async function documento(fone: string, bytes: Buffer, mime: string, nome: string, legenda: string, ticket: number | null): Promise<Envio> {
  const { token, phoneNumberId } = cloudConfig();
  try {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), nome);
    const up = await fetch(`${GRAPH}/${phoneNumberId}/media`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
    if (!up.ok) return { ok: false, janelaFechada: false, erro: `upload ${up.status}` };
    const { id } = (await up.json()) as { id: string };
    const tipo = mime.startsWith("image/") ? "image" : "document";
    const r = await post({ to: fone, type: tipo, [tipo]: tipo === "image" ? { id, caption: corta(legenda, 1000) } : { id, filename: nome, caption: corta(legenda, 1000) } });
    await registrar(fone, "saida", "anexo", ticket, nome, r.ok ? null : r);
    return r;
  } catch (e) {
    return { ok: false, janelaFechada: false, erro: (e as Error).message };
  }
}

/** Modelo aprovado pela Meta (fora da janela de 24 h). botoes = payloads dos botões de resposta rápida, na ordem. */
/** 15/12/2026, troca para CSA-Infra+: versões dos modelos com o rodapé novo. Cada uma passa a valer sozinha quando a Meta aprovar. */
const MODELO_NOVO: Record<string, string> = {
  exec_novo_pedido: "exec_novo_pedido_csa",
  exec_pendencias: "exec_pendencias_csa",
  exec_requisicao_status: "exec_requisicao_status_csa",
};
let aprovados: { em: number; nomes: Set<string> } | null = null;

/** Nome do modelo a usar: a versão CSA-Infra+ se já aprovada (consulta a Meta a cada 30 min), senão o antigo. */
async function nomeModelo(nome: string): Promise<string> {
  const novo = MODELO_NOVO[nome];
  if (!novo) return nome;
  if (!aprovados || Date.now() - aprovados.em > 30 * 60_000) {
    const nomes = new Set<string>(aprovados?.nomes ?? []);
    try {
      const waba = process.env.WHATSAPP_CLOUD_WABA_ID;
      const { token } = cloudConfig();
      if (waba && token) {
        const r = await fetch(`${GRAPH}/${waba}/message_templates?fields=name,status&limit=200`, { headers: { Authorization: `Bearer ${token}` } });
        const j = (await r.json().catch(() => null)) as { data?: { name: string; status: string }[] } | null;
        if (r.ok && Array.isArray(j?.data)) { nomes.clear(); for (const t of j.data) if (t.status === "APPROVED") nomes.add(t.name); }
      }
    } catch { /* mantém o que sabia */ }
    aprovados = { em: Date.now(), nomes };
  }
  return aprovados.nomes.has(novo) ? novo : nome;
}

export async function modelo(fone: string, nomePedido: string, params: string[], botoesPayload: string[] = []): Promise<Envio> {
  const nome = await nomeModelo(nomePedido);
  if (!(await podeEnviarModelo(nome, fone))) {
    const r: Envio = { ok: false, janelaFechada: false, erro: "limite mensal de gasto do WhatsApp" };
    await registrar(fone, "saida", "modelo:" + nome, null, params.join(" | "), r);
    return r;
  }
  const components: unknown[] = [];
  if (params.length) components.push({ type: "body", parameters: params.map((t) => ({ type: "text", text: corta(t.replace(/\s+/g, " ").trim() || "-", 300) })) });
  botoesPayload.forEach((p, i) => components.push({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload: p }] }));
  const r = await post({ to: fone, type: "template", template: { name: nome, language: { code: "pt_BR" }, components } });
  await registrar(fone, "saida", "modelo:" + nome, null, params.join(" | "), r.ok ? null : r);
  return r;
}

/** Mensagem com um botão que abre um endereço (a mesa). Texto do botão até 20 caracteres. */
export async function link(fone: string, corpo: string, botao: string, url: string, ticket: number | null = null): Promise<Envio> {
  const r = await post({
    to: fone,
    type: "interactive",
    interactive: { type: "cta_url", body: { text: corta(corpo, 1024) }, action: { name: "cta_url", parameters: { display_text: corta(botao, 20), url } } },
  });
  await registrar(fone, "saida", "link", ticket, corpo, r.ok ? null : r);
  return r;
}

/** Menu nativo do WhatsApp (lista): um botão que abre opções. Até 10 linhas; título até 24, descrição até 72. */
export async function menu(fone: string, corpo: string, botao: string, linhas: { id: string; titulo: string; descricao?: string }[], ticket: number | null = null): Promise<Envio> {
  const r = await post({
    to: fone,
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: corta(corpo, 1024) },
      action: { button: corta(botao, 20), sections: [{ title: "Opções", rows: linhas.slice(0, 10).map((l) => ({ id: l.id.slice(0, 200), title: corta(l.titulo, 24), ...(l.descricao ? { description: corta(l.descricao, 72) } : {}) })) }] },
    },
  });
  await registrar(fone, "saida", "menu", ticket, corpo, r.ok ? { linhas: linhas.map((l) => l.id) } : r);
  return r;
}

/** Mensagem de voz (OGG/Opus): aparece como áudio gravado no WhatsApp. */
export async function audio(fone: string, ogg: Buffer, transcricao: string, ticket: number | null = null): Promise<Envio> {
  const { token, phoneNumberId } = cloudConfig();
  try {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("file", new Blob([new Uint8Array(ogg)], { type: "audio/ogg" }), "csa-infra.ogg");
    form.append("type", "audio/ogg");
    const up = await fetch(`${GRAPH}/${phoneNumberId}/media`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
    if (!up.ok) return { ok: false, janelaFechada: false, erro: `upload ${up.status}: ${(await up.text().catch(() => "")).slice(0, 200)}` };
    const { id } = (await up.json()) as { id: string };
    const r = await post({ to: fone, type: "audio", audio: { id } });
    await registrar(fone, "saida", "audio", ticket, transcricao, r.ok ? null : r);
    return r;
  } catch (e) {
    return { ok: false, janelaFechada: false, erro: (e as Error).message };
  }
}
