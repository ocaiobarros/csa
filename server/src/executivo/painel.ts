// Painel do Inframais Executivo (30/11/2026): administração da Helena. Só administrador (login do servidor, JWT).
//   GET  /api/executivo/painel              visão geral: IA, pessoas, atividade, números do dia
//   POST /api/executivo/painel/redacao    {chave}  testa a chave, lista os modelos, guarda e liga a IA de redação
//   DELETE /api/executivo/painel/redacao  remove a chave
//   POST /api/executivo/painel/ia           {provedor, modelo_redacao}
//   POST /api/executivo/painel/voz          gera a mensagem que a Helena mandaria agora (não envia)
//   GET  /api/executivo/painel/conversa/:fone
//   POST /api/executivo/painel/pessoa/:fone {pausado}
//   POST /api/executivo/painel/helena       {pausada}

import type { FastifyInstance } from "fastify";
import { requireAdmin } from "../auth/middleware";
import { query } from "../db";
import { getSetting, setSetting } from "../lib/settings";
import { ajuste, erroRecente, finalChaveRedacao, modeloPadrao, modelosRedacao, salvarAjuste, salvarChaveRedacao, situacaoConectores, type Provedor } from "./ia";
import { ensaiarVoz, enviarCodigoAprovador } from "./helena";
import { canonico, ehEquipe, paraEnvio, PERFIS, type Numero, type Perfil } from "./numeros";
import { csa, csaConfigurada } from "./csa";
import { modeloAprovado } from "./equipe";
import { ajusteVoz, finalChaveVoz, listarVozes, salvarAjusteVoz, salvarChaveVoz, sintetizar } from "./voz";

const mascara = (f: string) => (f.length > 6 ? `+${f.slice(0, 2)} ${f.slice(2, 4)} ••••-${f.slice(-4)}` : f);
let cacheConectores: { em: number; dados: unknown } | null = null;

export async function painelRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", async (req, reply) => {
    if (!req.url.startsWith("/api/executivo/painel")) return;
    await requireAdmin(req, reply);
  });

  app.get("/api/executivo/painel", async (req, reply) => {
    const forcar = (req.query as { atualizar?: string }).atualizar === "1";
    if (forcar || !cacheConectores || Date.now() - cacheConectores.em > 10 * 60_000) {
      cacheConectores = { em: Date.now(), dados: await situacaoConectores() };
    }
    const a = await ajuste();
    const pessoas = await query<{ fone: string; glpi_id: number; nome: string; ativado_em: Date; ultima_msg_em: Date | null; pausado: boolean; ultima_saida: Date | null }>(
      `SELECT c.fone, c.glpi_id, c.nome, c.ativado_em, c.ultima_msg_em, c.pausado,
              (SELECT max(criado_em) FROM public.exec_log l WHERE l.fone=c.fone AND l.direcao='saida') AS ultima_saida
         FROM public.exec_contatos c ORDER BY c.ultima_msg_em DESC NULLS LAST`);
    const detalhes = await Promise.all(pessoas.rows.map(async (p) => {
      const c = csaConfigurada() ? await csa.contato(p.fone) : null;
      const r = csaConfigurada() ? await csa.pendencias(p.fone) : null;
      return {
        fone: p.fone, fone_mascara: mascara(p.fone), nome: p.nome, ativado_em: p.ativado_em, ultima_msg_em: p.ultima_msg_em, ultima_saida: p.ultima_saida,
        pausado: p.pausado, ensaio: c?.ok ? !!c.dados.ensaio : false, como: c?.ok ? c.dados.como_nome ?? null : null,
        aguardando: r?.ok ? r.dados.pendencias.length : null, criticos: r?.ok ? r.dados.pendencias.filter((x) => x.nivel >= 4).length : null,
      };
    }));
    const hoje = await query<{ tipo: string; n: number }>(
      `SELECT CASE WHEN direcao='acao' THEN tipo WHEN tipo LIKE 'mesa:%' THEN 'mesa' ELSE direcao END AS tipo, count(*)::int AS n
         FROM public.exec_log WHERE criado_em > date_trunc('day', now() AT TIME ZONE 'America/Campo_Grande') AT TIME ZONE 'America/Campo_Grande'
        GROUP BY 1`);
    const atividade = await query<{ fone: string; direcao: string; tipo: string; ticket: number | null; texto: string | null; resultado: unknown; criado_em: Date }>(
      "SELECT fone, direcao, tipo, ticket, texto, resultado, criado_em FROM public.exec_log ORDER BY id DESC LIMIT 60");
    const nomes = new Map(pessoas.rows.map((p) => [p.fone, p.nome]));
    const helena = (await getSetting<{ pausada?: boolean }>("executivo_helena").catch(() => null)) ?? {};
    return reply.send({
      ia: { provedor: a.provedor, modelo_redacao: a.modelo_redacao, chave_redacao: await finalChaveRedacao(), conectores: cacheConectores.dados,
        verificado_em: new Date(cacheConectores.em).toISOString(), erro_recente: erroRecente() },
      helena: { pausada: !!helena.pausada },
      voz: { ...(await ajusteVoz()), chave: await finalChaveVoz() },
      pessoas: detalhes,
      hoje: Object.fromEntries(hoje.rows.map((r) => [r.tipo, r.n])),
      atividade: atividade.rows.map((r) => ({ ...r, quem: nomes.get(r.fone) ?? mascara(r.fone), fone: undefined })),
    });
  });

  app.post("/api/executivo/painel/redacao", async (req, reply) => {
    const chave = String((req.body as { chave?: string } | null)?.chave ?? "").trim();
    if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(chave)) return reply.code(400).send({ ok: false, erro: "Essa não parece uma chave da IA de redação (começa com sk-ant-)." });
    const m = await modelosRedacao(chave);
    if (!m.ok) return reply.code(422).send({ ok: false, erro: `O provedor recusou a chave: ${m.erro}` });
    await salvarChaveRedacao(chave);
    const modelo = modeloPadrao(m.modelos);
    await salvarAjuste({ provedor: "redacao", modelo_redacao: modelo });
    cacheConectores = null;
    return reply.send({ ok: true, modelos: m.modelos, modelo });
  });

  app.delete("/api/executivo/painel/redacao", async (_req, reply) => {
    await salvarChaveRedacao(null);
    const a = await ajuste();
    if (a.provedor === "redacao") await salvarAjuste({ provedor: "gemini" });
    cacheConectores = null;
    return reply.send({ ok: true });
  });

  app.get("/api/executivo/painel/redacao/modelos", async (_req, reply) => {
    const m = await modelosRedacao();
    return m.ok ? reply.send(m) : reply.code(422).send(m);
  });

  app.post("/api/executivo/painel/ia", async (req, reply) => {
    const b = (req.body ?? {}) as { provedor?: string; modelo_redacao?: string };
    const provedor = (["redacao", "gemini", "alternativa"] as const).find((p) => p === b.provedor);
    if (!provedor) return reply.code(400).send({ ok: false, erro: "Provedor inválido." });
    const patch: { provedor: Provedor; modelo_redacao?: string } = { provedor };
    if (b.modelo_redacao) patch.modelo_redacao = String(b.modelo_redacao).slice(0, 100);
    await salvarAjuste(patch);
    return reply.send({ ok: true, ...(await ajuste()) });
  });

  app.post("/api/executivo/painel/voz", async (req, reply) => {
    const fone = String((req.body as { fone?: string } | null)?.fone ?? "");
    const p = await query<{ fone: string; glpi_id: number; nome: string }>("SELECT fone, glpi_id, nome FROM public.exec_contatos WHERE fone=$1", [fone]);
    const alvo = p.rows[0];
    if (!alvo) return reply.code(404).send({ erro: "Pessoa não encontrada." });
    const quem = alvo.glpi_id === 67 ? "Sr. Sérgio" : alvo.nome.split(/\s+/)[0];
    const texto = await ensaiarVoz(alvo.fone, quem);
    const falhou = texto.startsWith("(texto pronto");
    return reply.send({ texto: falhou ? null : texto, erro: falhou ? erroRecente()?.erro ?? "A IA não respondeu." : null });
  });

  // ---- voz (ElevenLabs)
  app.post("/api/executivo/painel/elevenlabs", async (req, reply) => {
    const chave = String((req.body as { chave?: string } | null)?.chave ?? "").trim();
    if (chave.length < 20) return reply.code(400).send({ ok: false, erro: "Cole a chave da API da ElevenLabs." });
    const v = await listarVozes(chave);
    if (!v.ok) return reply.code(422).send({ ok: false, erro: `A ElevenLabs recusou a chave: ${v.erro}` });
    await salvarChaveVoz(chave);
    const atual = await ajusteVoz();
    if (!atual.voz_id && v.vozes[0]) await salvarAjusteVoz({ voz_id: v.vozes[0].id, voz_nome: v.vozes[0].nome });
    return reply.send({ ok: true, vozes: v.vozes });
  });
  app.delete("/api/executivo/painel/elevenlabs", async (_req, reply) => {
    await salvarChaveVoz(null);
    await salvarAjusteVoz({ ativa: false });
    return reply.send({ ok: true });
  });
  app.get("/api/executivo/painel/vozes", async (_req, reply) => {
    const v = await listarVozes();
    return v.ok ? reply.send(v) : reply.code(422).send(v);
  });
  app.post("/api/executivo/painel/voz/ajuste", async (req, reply) => {
    const b = (req.body ?? {}) as { ativa?: boolean; voz_id?: string; voz_nome?: string };
    const patch: { ativa?: boolean; voz_id?: string; voz_nome?: string } = {};
    if (typeof b.ativa === "boolean") patch.ativa = b.ativa;
    if (b.voz_id) { patch.voz_id = String(b.voz_id).slice(0, 64); patch.voz_nome = String(b.voz_nome ?? "").slice(0, 80); }
    await salvarAjusteVoz(patch);
    return reply.send({ ok: true, ...(await ajusteVoz()) });
  });
  // amostra: a mensagem que a Helena mandaria agora (ou um texto dado), falada, em MP3 para ouvir no navegador
  app.post("/api/executivo/painel/voz/amostra", async (req, reply) => {
    const b = (req.body ?? {}) as { texto?: string; voz_id?: string };
    const texto = String(b.texto ?? "").slice(0, 600) || "Boa tarde, Sr. Sérgio. Aqui é o CSA-Infra+. Tem pedidos esperando o senhor; quando quiser, a gente despacha juntos.";
    const mp3 = await sintetizar(texto, "mp3", b.voz_id ? String(b.voz_id) : undefined);
    if (!mp3) return reply.code(422).send({ erro: "A ElevenLabs não gerou o áudio (confira a chave e o crédito)." });
    return reply.header("Content-Type", "audio/mpeg").header("Cache-Control", "no-store").send(mp3);
  });

  // ---- perfis de número (aprovação, engenharia, manutenção)
  app.get("/api/executivo/painel/perfis", async (_req, reply) => {
    const n = await query<Numero>("SELECT * FROM public.exec_numeros WHERE ativo ORDER BY perfil, nome");
    const [ap, eq] = await Promise.all([csa.aprovadores(), csa.equipe()]);
    // o que está habilitado direto na CSA (cadastro do GLPI, modo teste) ou ligado e sem cadastro aqui: aparece para poder desligar
    const hab = await csa.habilitados();
    const daqui = new Set(n.rows.filter((x) => x.confirmado_em).map((x) => x.canon));
    const naCsa = hab.ok ? hab.dados.habilitados.filter((h) => !(h.origem === "painel" && daqui.has(canonico(h.fone)))) : [];
    return reply.send({
      csa: naCsa.map((h) => ({ ...h, fone: h.fone.length >= 10 ? `(${h.fone.slice(0, 2)}) ${h.fone.slice(2, -4)}-${h.fone.slice(-4)}` : h.fone, fone_canon: h.fone })),
      perfis: Object.entries(PERFIS).map(([id, nome]) => ({ id, nome })),
      numeros: n.rows.map((x) => ({ id: x.id, perfil: x.perfil, nome: x.nome, email: x.email, fone: x.fone_digitado, glpi_id: x.glpi_id, glpi_nome: x.glpi_nome,
        confirmado: !!x.confirmado_em, codigo_enviado_em: x.codigo_enviado_em, criado_em: x.criado_em })),
      aprovadores: ap.ok ? ap.dados.aprovadores : [],
      equipe: eq.ok ? eq.dados.equipe : [],
      modelo_cobranca: await modeloAprovado(),
    });
  });
  app.post("/api/executivo/painel/numero", async (req, reply) => {
    const b = (req.body ?? {}) as { perfil?: string; fone?: string; nome?: string; email?: string; glpi_id?: number };
    const perfil = (Object.keys(PERFIS) as Perfil[]).find((p) => p === b.perfil);
    const fone = String(b.fone ?? "").trim();
    const canon = canonico(fone);
    const nome = String(b.nome ?? "").trim().slice(0, 80);
    if (!perfil) return reply.code(400).send({ ok: false, erro: "Escolha o perfil." });
    if (canon.length < 10) return reply.code(400).send({ ok: false, erro: "Número inválido. Use DDD + número, ex.: (67) 99290-3040." });
    let glpi: { id: number; nome: string } | null = null;
    if (perfil === "aprovacao") {
      const ap = await csa.aprovadores();
      glpi = ap.ok ? ap.dados.aprovadores.find((a) => a.id === Number(b.glpi_id)) ?? null : null;
      if (!glpi) return reply.code(400).send({ ok: false, erro: "Escolha em nome de quem esse número aprova." });
    }
    if (ehEquipe(perfil)) {
      const eq = await csa.equipe();
      const setor = perfil.startsWith("suprimentos") ? "suprimentos" : "financeiro";
      const p = eq.ok ? eq.dados.equipe.find((x) => x.id === Number(b.glpi_id) && x.setor === setor && x.gestor === perfil.endsWith("_gestor")) : null;
      if (!p) return reply.code(400).send({ ok: false, erro: "Escolha a pessoa (do grupo certo na CSA)." });
      const ja2 = await query("SELECT 1 FROM public.exec_numeros WHERE ativo AND glpi_id=$1 AND perfil=$2 AND canon<>$3", [p.id, perfil, canon]);
      if (ja2.rowCount) return reply.code(409).send({ ok: false, erro: `${p.nome} já tem um número neste perfil. Remova o antigo antes.` });
      glpi = { id: p.id, nome: p.nome };
    }
    if (!nome && !glpi) return reply.code(400).send({ ok: false, erro: "Informe o nome da pessoa." });
    const ja = await query<{ id: number; ativo: boolean; perfil: string }>("SELECT id, ativo, perfil FROM public.exec_numeros WHERE canon=$1", [canon]);
    if (ja.rows[0]?.ativo) return reply.code(409).send({ ok: false, erro: `Esse número já está cadastrado (${PERFIS[ja.rows[0].perfil as Perfil]}).` });
    const email = String(b.email ?? "").trim().slice(0, 120) || null;
    const quem = (req as unknown as { authUser?: { email: string } }).authUser?.email ?? null;
    const r = await query<Numero>(
      `INSERT INTO public.exec_numeros (canon, fone_digitado, perfil, nome, email, glpi_id, glpi_nome, criado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (canon) DO UPDATE SET fone_digitado=$2, perfil=$3, nome=$4, email=$5, glpi_id=$6, glpi_nome=$7, criado_por=$8,
         ativo=true, confirmado_em=NULL, codigo=NULL, codigo_enviado_em=NULL, criado_em=now()
       RETURNING *`,
      [canon, fone, perfil, nome || glpi!.nome, email, glpi?.id ?? null, glpi?.nome ?? null, quem]);
    const n = r.rows[0];
    let codigo = false;
    if (perfil === "aprovacao") codigo = await enviarCodigoAprovador(n, paraEnvio(n));
    return reply.send({ ok: true, id: n.id, codigo_enviado: codigo });
  });
  // ---- prazos da cadeia (Suprimentos e Financeiro): o que está aberto, com quem e até quando
  app.get("/api/executivo/painel/prazos", async (_req, reply) => {
    const r = await csa.relogioPainel();
    if (!r.ok) return reply.code(502).send({ erro: r.erro });
    const nums = await query<{ glpi_id: number; perfil: string; ok: boolean }>(
      "SELECT glpi_id, perfil, fone_wa IS NOT NULL AS ok FROM public.exec_numeros WHERE ativo AND glpi_id IS NOT NULL");
    const com = new Map(nums.rows.map((x) => [x.glpi_id, x.ok]));
    return reply.send({ ...r.dados, whatsapp: Object.fromEntries(com), modelo_cobranca: await modeloAprovado() });
  });
  app.post("/api/executivo/painel/numero/:id/codigo", async (req, reply) => {
    const r = await query<Numero>("SELECT * FROM public.exec_numeros WHERE id=$1 AND ativo AND perfil='aprovacao'", [Number((req.params as { id: string }).id)]);
    if (!r.rows[0]) return reply.code(404).send({ ok: false });
    return reply.send({ ok: true, codigo_enviado: await enviarCodigoAprovador(r.rows[0], paraEnvio(r.rows[0])) });
  });
  app.delete("/api/executivo/painel/numero/:id", async (req, reply) => {
    const r = await query<Numero>("UPDATE public.exec_numeros SET ativo=false WHERE id=$1 RETURNING *", [Number((req.params as { id: string }).id)]);
    const n = r.rows[0];
    if (n?.perfil === "aprovacao" && n.confirmado_em) await csa.vincular(n.fone_wa || n.fone_digitado, 0);
    return reply.send({ ok: !!n });
  });
  app.post("/api/executivo/painel/csa-desligar", async (req, reply) => {
    const b = (req.body ?? {}) as { origem?: string; usuario?: number; fone?: string };
    const r = b.origem === "painel" ? await csa.vincular(String(b.fone ?? ""), 0) : await csa.desabilitar(Number(b.usuario));
    if (b.fone) await query("DELETE FROM public.exec_contatos WHERE fone LIKE '%' || $1", [String(b.fone).replace(/\D/g, "").slice(-8)]);
    return reply.code(r.ok ? 200 : 502).send({ ok: r.ok });
  });

  app.get("/api/executivo/painel/requisicoes", async (_req, reply) => {
    const r = await query("SELECT id, ref, perfil, nome, empresa, projeto_nome, itens, nivel, equipamento, prefixo, fotos, fotos_token, cod_omie, etapa, situacao, encerrada, criado_em, atualizado_em, recebida_em, instalada_em FROM public.exec_requisicoes ORDER BY id DESC LIMIT 60");
    return reply.send({ requisicoes: r.rows.map((x) => ({ ...x, fotos_link: x.fotos_token ? `/api/executivo/fotos/${x.fotos_token}` : null, fotos_token: undefined })) });
  });

  app.get("/api/executivo/painel/conversa/:fone", async (req, reply) => {
    const { fone } = req.params as { fone: string };
    const r = await query("SELECT direcao, tipo, ticket, texto, resultado, criado_em FROM public.exec_log WHERE fone=$1 ORDER BY id DESC LIMIT 150", [fone]);
    return reply.send({ mensagens: r.rows.reverse() });
  });

  app.post("/api/executivo/painel/pessoa/:fone", async (req, reply) => {
    const { fone } = req.params as { fone: string };
    const pausado = (req.body as { pausado?: boolean } | null)?.pausado === true;
    await query("UPDATE public.exec_contatos SET pausado=$2 WHERE fone=$1", [fone, pausado]);
    return reply.send({ ok: true, pausado });
  });

  app.post("/api/executivo/painel/helena", async (req, reply) => {
    const pausada = (req.body as { pausada?: boolean } | null)?.pausada === true;
    await setSetting("executivo_helena", { pausada });
    return reply.send({ ok: true, pausada });
  });
}
