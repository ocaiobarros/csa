// Painel do CSA-Infra+ (30/11/2026): administração do CSA-Infra+.
// Login de administrador do servidor; a sessão fica só nesta aba (sessionStorage).

import React, { useCallback, useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

const CHAVE_SESSAO = "executivo_painel_token";
const lerToken = () => { try { return sessionStorage.getItem(CHAVE_SESSAO) || ""; } catch { return ""; } };
const gravarToken = (t) => { try { t ? sessionStorage.setItem(CHAVE_SESSAO, t) : sessionStorage.removeItem(CHAVE_SESSAO); } catch { /* sem armazenamento */ } };

async function api(caminho, opcoes = {}, token = lerToken()) {
  const r = await fetch(caminho, {
    ...opcoes,
    headers: { ...(opcoes.body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  let j = null;
  try { j = await r.json(); } catch { /* sem corpo */ }
  if (!r.ok) throw Object.assign(new Error(j?.erro || j?.error || `Erro ${r.status}`), { status: r.status });
  return j;
}

const hora = (d) => (d ? new Date(d).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "");
function quando(d) {
  if (!d) return "nunca";
  const min = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  if (min < 1440) return `há ${Math.floor(min / 60)} h`;
  return new Date(d).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) + " " + hora(d);
}
const semCredito = (e) => /credit|prepay|depleted|billing|quota|saldo|crédito/i.test(e || "");

export default function Painel() {
  const [token, setToken] = useState(lerToken());
  const [d, setD] = useState(null);
  const [erro, setErro] = useState("");
  const [conversa, setConversa] = useState(null);

  const carregar = useCallback(async (atualizar = false) => {
    try {
      setD(await api(`/api/executivo/painel${atualizar ? "?atualizar=1" : ""}`));
      setErro("");
    } catch (e) {
      if (e.status === 401 || e.status === 403) { gravarToken(""); setToken(""); }
      setErro(e.message);
    }
  }, []);

  useEffect(() => { if (token) carregar(); }, [token, carregar]);
  useEffect(() => {
    if (!token) return undefined;
    const t = setInterval(() => carregar(), 30000);
    return () => clearInterval(t);
  }, [token, carregar]);

  if (!token) return <Entrar onEntrar={(t) => { gravarToken(t); setToken(t); }} erroAntes={erro} />;
  if (!d) return <div className="centro"><img src="/mesa/logo.svg" alt="" className="logo-grande" /><p className="discreto">{erro || "Carregando o painel…"}</p></div>;

  return (
    <div className="painel">
      <header className="p-topo">
        <div className="p-marca">
          <img src="/mesa/logo.svg" alt="" />
          <div><p className="rotulo">Grupo Inframais</p><h1>Painel do CSA-Infra+</h1></div>
        </div>
        <div className="p-topo-dir">
          <Interruptor ligado={!d.helena.pausada} rotulo={d.helena.pausada ? "CSA-Infra+ pausado" : "CSA-Infra+ ativo"}
            onTroca={async (v) => { await api("/api/executivo/painel/helena", { method: "POST", body: JSON.stringify({ pausada: !v }) }); carregar(); }} />
          <button className="p-sair" onClick={() => { gravarToken(""); setToken(""); }}>Sair</button>
        </div>
      </header>

      <Hoje hoje={d.hoje} pessoas={d.pessoas} />
      <Inteligencia ia={d.ia} voz={d.voz} pessoas={d.pessoas} onMudou={() => carregar(true)} />
      <VozHelena voz={d.voz} onMudou={() => carregar()} />
      <Perfis />
      <Prazos />
      <Requisicoes />
      <Pessoas pessoas={d.pessoas} onAbrir={setConversa} onMudou={carregar} />
      <Atividade itens={d.atividade} />

      <AnimatePresence>{conversa && <Conversa key={conversa.fone} pessoa={conversa} onFechar={() => setConversa(null)} />}</AnimatePresence>
    </div>
  );
}

function Entrar({ onEntrar, erroAntes }) {
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState(erroAntes && !/autentic|token|sess/i.test(erroAntes) ? erroAntes : "");
  const [indo, setIndo] = useState(false);
  const enviar = async (e) => {
    e.preventDefault();
    setIndo(true); setErro("");
    try {
      const r = await api("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password: senha }) }, "");
      await api("/api/executivo/painel", {}, r.token); // confere se é administrador
      onEntrar(r.token);
    } catch (x) {
      setErro(x.status === 403 ? "Esta conta não é de administrador." : x.message);
    } finally { setIndo(false); }
  };
  return (
    <div className="centro">
      <motion.form className="p-login" onSubmit={enviar} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
        <img src="/mesa/logo.svg" alt="" className="logo-grande" />
        <h1>Painel do CSA-Infra+</h1>
        <p className="discreto">Acesso da administração.</p>
        <input type="email" autoComplete="username" placeholder="E-mail" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input type="password" autoComplete="current-password" placeholder="Senha" value={senha} onChange={(e) => setSenha(e.target.value)} required />
        {erro && <p className="p-erro">{erro}</p>}
        <button className="enviar p-botao" disabled={indo}>{indo ? "Entrando…" : "Entrar"}</button>
      </motion.form>
    </div>
  );
}

function Interruptor({ ligado, rotulo, onTroca }) {
  return (
    <button className={ligado ? "p-interruptor ligado" : "p-interruptor"} onClick={() => onTroca(!ligado)} aria-pressed={ligado}>
      <span className="p-trilho"><motion.span className="p-bola" layout transition={{ type: "spring", stiffness: 500, damping: 32 }} /></span>
      <span>{rotulo}</span>
    </button>
  );
}

function Hoje({ hoje, pessoas }) {
  const aguardando = pessoas.reduce((s, p) => s + (p.aguardando || 0), 0);
  const itens = [
    ["Aprovados hoje", (hoje.aprovar || 0)],
    ["Recusados", (hoje.recusar || 0)],
    ["Ajustes pedidos", (hoje.ajuste || 0)],
    ["Mensagens recebidas", (hoje.entrada || 0)],
    ["Mensagens enviadas", (hoje.saida || 0)],
    ["Aguardando agora", aguardando],
  ];
  return (
    <section className="p-hoje">
      {itens.map(([n, v], i) => (
        <motion.div key={n} className="p-num" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}>
          <span className="p-num-v">{v}</span><span className="p-num-n">{n}</span>
        </motion.div>
      ))}
    </section>
  );
}

const PROVEDORES = [
  { id: "redacao", nome: "IA de redação", empresa: "", desc: "Escreve muito bem em português. Recomendada para a voz do CSA-Infra+." },
  { id: "gemini", nome: "Gemini", empresa: "Google", desc: "Também transcreve os áudios do WhatsApp." },
  { id: "alternativa", nome: "IA alternativa", empresa: "", desc: "Reserva." },
];

function Inteligencia({ ia, voz: vozCfg, pessoas, onMudou }) {
  const [chave, setChave] = useState("");
  const [indo, setIndo] = useState(false);
  const [msg, setMsg] = useState(null);
  const [modelos, setModelos] = useState(null);
  const [voz, setVoz] = useState(null);
  const [ouvindo, setOuvindo] = useState(false);
  const [alvo, setAlvo] = useState(pessoas[0]?.fone || "");
  const c = ia.conectores || {};

  useEffect(() => {
    if (ia.chave_redacao && !modelos) api("/api/executivo/painel/redacao/modelos").then((r) => setModelos(r.modelos)).catch(() => {});
  }, [ia.chave_redacao, modelos]);

  const conectar = async () => {
    setIndo(true); setMsg(null);
    try {
      const r = await api("/api/executivo/painel/redacao", { method: "POST", body: JSON.stringify({ chave: chave.trim() }) });
      setModelos(r.modelos); setChave("");
      setMsg({ tom: "ok", texto: `Conectado. ${r.modelos.length} modelos na conta; usando ${r.modelo}.` });
      onMudou();
    } catch (e) { setMsg({ tom: "erro", texto: e.message }); } finally { setIndo(false); }
  };
  const usar = async (provedor, modelo) => {
    await api("/api/executivo/painel/ia", { method: "POST", body: JSON.stringify({ provedor, ...(modelo ? { modelo_redacao: modelo } : {}) }) });
    onMudou();
  };
  const ouvir = async () => {
    setOuvindo(true); setVoz(null);
    try { setVoz(await api("/api/executivo/painel/voz", { method: "POST", body: JSON.stringify({ fone: alvo }) })); }
    catch (e) { setVoz({ erro: e.message }); } finally { setOuvindo(false); }
  };

  const situacao = (id) => {
    const s = c[id] || {};
    if (!s.configurado) return { txt: "Não conectado", cls: "neutro" };
    if (s.ok) return { txt: "Funcionando", cls: "ok" };
    if (semCredito(s.erro)) return { txt: "Sem crédito", cls: "alerta" };
    return { txt: "Com erro", cls: "erro" };
  };

  return (
    <section className="p-bloco">
      <div className="p-bloco-cab">
        <div><h2>Inteligência do CSA-Infra+</h2><p className="discreto">Quem escreve as mensagens. Se falhar, o CSA-Infra+ usa textos prontos e nada para.</p></div>
      </div>
      <div className="p-provedores">
        {PROVEDORES.map((p) => {
          const s = situacao(p.id);
          const ativo = ia.provedor === p.id;
          return (
            <motion.div key={p.id} className={ativo ? "p-prov ativo" : "p-prov"} layout>
              <div className="p-prov-cab">
                <div><strong>{p.nome}</strong> <span className="p-prov-emp">{p.empresa}</span></div>
                <span className={`p-chip ${s.cls}`}>{s.txt}</span>
              </div>
              <p className="p-prov-desc">{p.desc}</p>
              {c[p.id]?.erro && !c[p.id]?.ok && <p className="p-prov-erro">{c[p.id].erro}</p>}

              {p.id === "redacao" && !ia.chave_redacao && (
                <div className="p-conectar">
                  <input type="password" placeholder="Cole a chave (sk-ant-…)" value={chave} onChange={(e) => setChave(e.target.value)} autoComplete="off" spellCheck={false} />
                  <motion.button whileTap={{ scale: 0.97 }} className="enviar p-botao" disabled={indo || chave.trim().length < 20} onClick={conectar}>{indo ? "Testando…" : "Conectar"}</motion.button>
                </div>
              )}
              {p.id === "redacao" && ia.chave_redacao && (
                <div className="p-conectar">
                  <label className="p-rot">Modelo</label>
                  <select value={ia.modelo_redacao} onChange={(e) => usar("redacao", e.target.value)}>
                    {(modelos || [{ id: ia.modelo_redacao, nome: ia.modelo_redacao }]).map((m) => <option key={m.id} value={m.id}>{m.nome}</option>)}
                  </select>
                  <p className="p-prov-desc">Chave …{ia.chave_redacao}. <button className="link" onClick={async () => { await api("/api/executivo/painel/redacao", { method: "DELETE" }); setModelos(null); onMudou(); }}>Remover</button></p>
                </div>
              )}
              {ativo
                ? <p className="p-ativo">✓ Em uso</p>
                : <button className="enviar enviar-neutro p-usar" disabled={!c[p.id]?.configurado} onClick={() => usar(p.id)}>Usar {p.nome}</button>}
            </motion.div>
          );
        })}
      </div>
      <AnimatePresence>{msg && <motion.p className={msg.tom === "ok" ? "p-ok" : "p-erro"} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>{msg.texto}</motion.p>}</AnimatePresence>

      {pessoas.length > 0 && (
        <div className="p-voz">
          <div className="p-voz-cab">
            <strong>Ouvir o CSA-Infra+</strong>
            <span className="discreto">Gera a mensagem que o CSA-Infra+ mandaria agora. Não envia nada.</span>
          </div>
          <div className="p-voz-acoes">
            <select value={alvo} onChange={(e) => setAlvo(e.target.value)}>{pessoas.map((p) => <option key={p.fone} value={p.fone}>{p.nome}</option>)}</select>
            <motion.button whileTap={{ scale: 0.97 }} className="enviar p-botao" onClick={ouvir} disabled={ouvindo}>{ouvindo ? "Escrevendo…" : "Gerar mensagem"}</motion.button>
          </div>
          <AnimatePresence mode="wait">
            {voz && (
              <motion.div key={voz.texto || voz.erro} className={voz.texto ? "p-balao" : "p-erro"} initial={{ opacity: 0, y: 8, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0 }}>
                {voz.texto || `A IA não respondeu: ${voz.erro}`}
                {voz.texto && <span className="p-balao-hora">{hora(new Date())}</span>}
              </motion.div>
            )}
          </AnimatePresence>
          {voz?.texto && vozCfg?.chave && <Tocar key={voz.texto} texto={voz.texto} vozId={vozCfg.voz_id} />}
        </div>
      )}
    </section>
  );
}

function Pessoas({ pessoas, onAbrir, onMudou }) {
  return (
    <section className="p-bloco">
      <div className="p-bloco-cab"><div><h2>Pessoas atendidas</h2><p className="discreto">Quem conversa com o CSA-Infra+. Quem pode é decidido na CSA (celular cadastrado e lista de habilitados).</p></div></div>
      {pessoas.length === 0 && <p className="discreto">Ninguém escreveu para o CSA-Infra+ ainda.</p>}
      <div className="p-pessoas">
        {pessoas.map((p) => (
          <motion.div key={p.fone} className="p-pessoa" layout>
            <div className="p-pessoa-cab">
              <div className="p-avatar">{p.nome.split(/\s+/).map((x) => x[0]).slice(0, 2).join("")}</div>
              <div className="p-pessoa-nome"><strong>{p.nome}</strong><span className="discreto">{p.fone_mascara}</span></div>
              {p.ensaio && <span className="p-chip alerta">Teste · vê {p.como}</span>}
            </div>
            <div className="p-pessoa-nums">
              <div><b>{p.aguardando ?? "–"}</b><span>aguardando</span></div>
              <div><b>{p.criticos ?? "–"}</b><span>críticos</span></div>
              <div><b>{quando(p.ultima_msg_em)}</b><span>escreveu</span></div>
            </div>
            <div className="p-pessoa-pe">
              <Interruptor ligado={!p.pausado} rotulo={p.pausado ? "Avisos pausados" : "Recebe avisos"}
                onTroca={async (v) => { await api(`/api/executivo/painel/pessoa/${p.fone}`, { method: "POST", body: JSON.stringify({ pausado: !v }) }); onMudou(); }} />
              <button className="link" onClick={() => onAbrir(p)}>Ver conversa</button>
            </div>
          </motion.div>
        ))}
      </div>
    </section>
  );
}

const ROTULO = {
  "entrada:texto": "escreveu", "entrada:botao": "tocou um botão", "entrada:audio": "mandou áudio", "entrada:transcricao": "áudio entendido",
  "entrada:mesa:abriu": "abriu a mesa", "entrada:mesa:negado": "link usado em outro aparelho", "entrada:mesa:anexo": "abriu um anexo",
  "saida:texto": "CSA-Infra+ escreveu", "saida:link": "CSA-Infra+ mandou a mesa", "saida:botoes": "CSA-Infra+ perguntou", "saida:anexo": "CSA-Infra+ mandou anexo",
  "acao:aprovar": "aprovou", "acao:recusar": "recusou", "acao:ajuste": "pediu ajuste",
};
const rotulo = (a) => ROTULO[`${a.direcao}:${a.tipo}`] || (a.tipo.startsWith("modelo:") ? "CSA-Infra+ mandou aviso (modelo)" : `${a.direcao} · ${a.tipo}`);

function Atividade({ itens }) {
  return (
    <section className="p-bloco">
      <div className="p-bloco-cab"><div><h2>Atividade</h2><p className="discreto">Tudo que entrou e saiu, com as decisões. Atualiza sozinho.</p></div></div>
      <ol className="p-linha">
        {itens.map((a, i) => (
          <li key={i} className={`p-ev p-ev-${a.direcao}${a.direcao === "acao" ? ` p-ev-${a.tipo}` : ""}`}>
            <span className="p-ev-hora">{hora(a.criado_em)}</span>
            <span className="p-ev-ponto" />
            <div className="p-ev-txt">
              <span><b>{a.direcao === "saida" ? "CSA-Infra+" : a.quem}</b> {a.direcao === "saida" ? rotulo(a).replace(/^CSA-Infra\+ /, "") + (a.quem ? ` para ${a.quem}` : "") : rotulo(a)}{a.ticket ? ` · #${a.ticket}` : ""}
                {a.resultado?.ensaio && <em className="p-ev-teste"> teste</em>}
                {a.resultado?.erro && <em className="p-ev-falha"> não feito: {String(a.resultado.erro).slice(0, 80)}</em>}
              </span>
              {a.texto && a.direcao !== "acao" && <p>{a.texto.length > 220 ? a.texto.slice(0, 219) + "…" : a.texto}</p>}
              {a.texto && a.direcao === "acao" && <p>“{a.texto}”</p>}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Conversa({ pessoa, onFechar }) {
  const [msgs, setMsgs] = useState(null);
  useEffect(() => { api(`/api/executivo/painel/conversa/${pessoa.fone}`).then((r) => setMsgs(r.mensagens)).catch(() => setMsgs([])); }, [pessoa.fone]);
  return (
    <>
      <motion.div className="veu" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onFechar} />
      <motion.aside className="p-gaveta" initial={{ x: "100%" }} animate={{ x: 0 }} exit={{ x: "100%" }} transition={{ type: "spring", stiffness: 320, damping: 34 }}>
        <div className="folha-cab"><h3>{pessoa.nome}</h3><button className="fechar" onClick={onFechar} aria-label="Fechar">✕</button></div>
        <div className="p-chat">
          {msgs === null && <p className="discreto">Carregando…</p>}
          {msgs?.map((m, i) => (
            m.direcao === "acao"
              ? <div key={i} className={`p-chat-acao p-ev-${m.tipo}`}>{rotulo(m)}{m.ticket ? ` #${m.ticket}` : ""}{m.resultado?.ensaio ? " (teste)" : ""} · {hora(m.criado_em)}</div>
              : <div key={i} className={m.direcao === "saida" ? "p-chat-msg dela" : "p-chat-msg dele"}>
                  {m.texto || <em>{rotulo(m)}</em>}
                  <span className="p-balao-hora">{hora(m.criado_em)}</span>
                </div>
          ))}
        </div>
      </motion.aside>
    </>
  );
}

function Tocar({ texto, vozId, rotulo = "Ouvir com a voz escolhida" }) {
  const [estado, setEstado] = useState("parado");
  const [url, setUrl] = useState(null);
  const tocar = async () => {
    setEstado("gerando");
    try {
      const r = await fetch("/api/executivo/painel/voz/amostra", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${lerToken()}` }, body: JSON.stringify({ texto, voz_id: vozId }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || "Não gerou o áudio.");
      const u = URL.createObjectURL(await r.blob());
      setUrl(u);
      setEstado("pronto");
      new Audio(u).play().catch(() => {});
    } catch (e) { setEstado("erro:" + e.message); }
  };
  return (
    <div className="p-tocar">
      <motion.button whileTap={{ scale: 0.96 }} className="enviar enviar-neutro p-tocar-btn" onClick={tocar} disabled={estado === "gerando"}>
        {estado === "gerando" ? "Gerando a voz…" : `🔊 ${rotulo}`}
      </motion.button>
      {url && <audio className="p-audio" src={url} controls />}
      {estado.startsWith("erro:") && <p className="p-erro">{estado.slice(5)}</p>}
    </div>
  );
}

function VozHelena({ voz, onMudou }) {
  const [chave, setChave] = useState("");
  const [vozes, setVozes] = useState(null);
  const [indo, setIndo] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => {
    if (voz?.chave && !vozes) api("/api/executivo/painel/vozes").then((r) => setVozes(r.vozes)).catch(() => {});
  }, [voz?.chave, vozes]);
  const conectar = async () => {
    setIndo(true); setMsg(null);
    try {
      const r = await api("/api/executivo/painel/elevenlabs", { method: "POST", body: JSON.stringify({ chave: chave.trim() }) });
      setVozes(r.vozes); setChave("");
      setMsg({ tom: "ok", texto: `Conectado. ${r.vozes.length} vozes na conta. Escolha uma, ouça e ligue.` });
      onMudou();
    } catch (e) { setMsg({ tom: "erro", texto: e.message }); } finally { setIndo(false); }
  };
  const salvar = async (patch) => { await api("/api/executivo/painel/voz/ajuste", { method: "POST", body: JSON.stringify(patch) }); onMudou(); };
  const atual = vozes?.find((v) => v.id === voz?.voz_id);
  return (
    <section className="p-bloco">
      <div className="p-bloco-cab">
        <div><h2>Voz do CSA-Infra+</h2><p className="discreto">Com a voz ligada, os avisos e os resumos chegam como mensagem de voz, com os botões logo abaixo. Quando a pessoa manda áudio, a resposta vai em áudio.</p></div>
      </div>
      {!voz?.chave ? (
        <div className="p-voz-conectar">
          <p className="p-prov-desc"><strong>ElevenLabs</strong>: cole a chave da API (Perfil → API Keys).</p>
          <div className="p-voz-acoes">
            <input type="password" placeholder="Chave da ElevenLabs" value={chave} onChange={(e) => setChave(e.target.value)} autoComplete="off" spellCheck={false} />
            <motion.button whileTap={{ scale: 0.97 }} className="enviar p-botao" disabled={indo || chave.trim().length < 20} onClick={conectar}>{indo ? "Testando…" : "Conectar"}</motion.button>
          </div>
        </div>
      ) : (
        <div className="p-voz-conectado">
          <div className="p-voz-linha">
            <Interruptor ligado={voz.ativa} rotulo={voz.ativa ? "Mandando áudio" : "Só texto"} onTroca={(v) => salvar({ ativa: v })} />
            <span className="p-chip ok">ElevenLabs …{voz.chave}</span>
            <button className="link" onClick={async () => { await api("/api/executivo/painel/elevenlabs", { method: "DELETE" }); setVozes(null); onMudou(); }}>Remover</button>
          </div>
          <label className="p-rot">Voz</label>
          <select value={voz.voz_id} onChange={(e) => { const v = vozes?.find((x) => x.id === e.target.value); salvar({ voz_id: e.target.value, voz_nome: v?.nome || "" }); }}>
            {(vozes || [{ id: voz.voz_id, nome: voz.voz_nome || voz.voz_id, descricao: "" }]).map((v) => (
              <option key={v.id} value={v.id}>{v.nome}{v.descricao ? ` — ${v.descricao}` : ""}{v.ptbr ? " · pt-BR" : ""}</option>
            ))}
          </select>
          {atual?.descricao && <p className="p-prov-desc">{atual.descricao}</p>}
          <Tocar vozId={voz.voz_id} rotulo="Ouvir esta voz" />
        </div>
      )}
      <AnimatePresence>{msg && <motion.p className={msg.tom === "ok" ? "p-ok" : "p-erro"} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>{msg.texto}</motion.p>}</AnimatePresence>
    </section>
  );
}

const DESC_PERFIL = {
  aprovacao: "Recebem os pedidos para aprovar, como o Sr. Sérgio. O número só passa a aprovar depois que a própria pessoa responde o código que o CSA-Infra+ manda.",
  engenharia: "Pedem material pelo WhatsApp: o CSA-Infra+ monta a requisição e abre no Omie. Recebem os avisos até o comprovante.",
  manutencao: "Pedem peças e serviços para as máquinas (com prefixo). Mesmo acompanhamento até o comprovante.",
  suprimentos_gestor: "Gestor do Suprimentos (Alex). Recebe cada requisição nova para escolher quem cuida e é cobrado junto quando alguém da equipe atrasa.",
  suprimentos_equipe: "Compradores. O CSA-Infra+ avisa quando um item passa a ser deles e cobra quando passa do prazo da etapa (P1 2 h, P2 4 h, P3 1 dia, P4 3 dias úteis).",
  financeiro_gestor: "Gestora do Financeiro (Daniela). Cobrada pelas aprovações dela e junto quando alguém da equipe atrasa o pagamento (prazo oficial do chamado).",
  financeiro_equipe: "Equipe do Financeiro. Cobrada pelos chamados atribuídos a ela que passam do prazo oficial.",
  manutencao_gestor: "Gerente de Manutenção. Acompanha os pedidos da manutenção pelo kanban da CSA e recebe o que mudou de fase.",
  fiscal: "Quem cadastra os itens novos no Omie (Alenicia, Matheus). O CSA-Infra+ avisa na hora cada item que entra na fila da fiscal, com o botão para abrir a tela, e lembra o que está esperando há mais de 2 h (dias úteis, 7h às 19h).",
};
const EQUIPE = (aba) => aba.startsWith("suprimentos") || aba.startsWith("financeiro");

function Perfis() {
  const [d, setD] = useState(null);
  const [aba, setAba] = useState("aprovacao");
  const [form, setForm] = useState({ fone: "", nome: "", email: "", glpi_id: "" });
  const [msg, setMsg] = useState(null);
  const [indo, setIndo] = useState(false);
  const carregar = useCallback(() => api("/api/executivo/painel/perfis").then(setD).catch((e) => setMsg({ tom: "erro", texto: e.message })), []);
  useEffect(() => { carregar(); }, [carregar]);
  if (!d) return null;
  const lista = d.numeros.filter((n) => n.perfil === aba);
  const salvar = async (e) => {
    e.preventDefault();
    setIndo(true); setMsg(null);
    try {
      const r = await api("/api/executivo/painel/numero", { method: "POST", body: JSON.stringify({ perfil: aba, ...form, glpi_id: Number(form.glpi_id) || undefined }) });
      setForm({ fone: "", nome: "", email: "", glpi_id: "" });
      setMsg({ tom: "ok", texto: aba === "aprovacao"
        ? (r.codigo_enviado ? "Cadastrado. O CSA-Infra+ mandou o código para a pessoa; ela passa a aprovar quando responder com ele." : "Cadastrado. Peça para a pessoa mandar um \"oi\" para o CSA-Infra+ (+55 67 8146-2379): ela recebe o código na hora e responde com ele para ativar.")
        : EQUIPE(aba) ? (d.modelo_cobranca
          ? "Cadastrado. O CSA-Infra+ já pode cobrar essa pessoa."
          : "Cadastrado. Peça para a pessoa mandar um \"oi\" para o CSA-Infra+ (+55 67 8146-2379): até a Meta aprovar o modelo de cobrança, o CSA-Infra+ só consegue escrever para quem falou com ele nas últimas 24 h.")
        : "Cadastrado. Já pode mandar mensagem para o CSA-Infra+." });
      carregar();
    } catch (x) { setMsg({ tom: "erro", texto: x.message }); } finally { setIndo(false); }
  };
  return (
    <section className="p-bloco">
      <div className="p-bloco-cab"><div><h2>Perfis e números</h2><p className="discreto">Quem conversa com o CSA-Infra+ e o que cada um pode fazer.</p></div></div>
      <div className="filtros p-abas" role="tablist">
        {d.perfis.map((p) => (
          <button key={p.id} role="tab" aria-selected={aba === p.id} className={aba === p.id ? "filtro ativo" : "filtro"} onClick={() => { setAba(p.id); setMsg(null); }}>
            {aba === p.id && <motion.span layoutId="aba-perfil" className="filtro-fundo" transition={{ type: "spring", stiffness: 400, damping: 30 }} />}
            <span className="filtro-txt">{p.nome} · {d.numeros.filter((n) => n.perfil === p.id).length + (p.id === "aprovacao" ? (d.csa?.length || 0) : 0)}</span>
          </button>
        ))}
      </div>
      <p className="p-prov-desc p-perfil-desc">{DESC_PERFIL[aba]}</p>
      <form className="p-num-form" onSubmit={salvar}>
        <input type="tel" inputMode="tel" placeholder="WhatsApp, ex.: (67) 99290-3040" value={form.fone} onChange={(e) => setForm({ ...form, fone: e.target.value })} required />
        {aba === "aprovacao" ? (
          <select value={form.glpi_id} onChange={(e) => setForm({ ...form, glpi_id: e.target.value })} required>
            <option value="">Aprova em nome de…</option>
            {d.aprovadores.map((a) => <option key={a.id} value={a.id}>{a.nome} ({a.perfil})</option>)}
          </select>
        ) : EQUIPE(aba) ? (
          <select value={form.glpi_id} onChange={(e) => setForm({ ...form, glpi_id: e.target.value })} required>
            <option value="">Quem é (na CSA)…</option>
            {(d.equipe || []).filter((p) => aba.startsWith(p.setor) && p.gestor === aba.endsWith("_gestor"))
              .map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
          </select>
        ) : (
          <>
            <input placeholder="Nome" value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })} required />
            <input type="email" placeholder="E-mail (opcional)" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </>
        )}
        <motion.button whileTap={{ scale: 0.97 }} className="enviar p-botao" disabled={indo}>{indo ? "Salvando…" : "Adicionar número"}</motion.button>
      </form>
      <AnimatePresence>{msg && <motion.p className={msg.tom === "ok" ? "p-ok" : "p-erro"} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>{msg.texto}</motion.p>}</AnimatePresence>
      <div className="p-num-lista">
        {lista.length === 0 && !(aba === "aprovacao" && d.csa?.length) && <p className="discreto">Nenhum número neste perfil.</p>}
        {aba === "aprovacao" && d.csa?.map((h) => (
          <div key={`csa-${h.origem}-${h.usuario}-${h.fone_canon}`} className="p-num-linha">
            <div className="p-avatar">{h.nome.split(/\s+/).map((x) => x[0]).slice(0, 2).join("")}</div>
            <div className="p-pessoa-nome">
              <strong>{h.nome}</strong>
              <span className="discreto">{h.fone} · {h.origem === "teste" ? `modo teste (vê os pedidos de ${h.como})` : h.origem === "cadastro" ? "pelo celular do cadastro da CSA" : "ligado na CSA"}</span>
            </div>
            <span className={h.origem === "teste" ? "p-chip alerta" : "p-chip ok"}>{h.origem === "teste" ? "Teste" : "Ativo"}</span>
            <button className="link p-remover" onClick={async () => {
              if (!confirm(`Desvincular ${h.nome} (${h.fone})? Esse número deixa de aprovar pelo WhatsApp.`)) return;
              await api("/api/executivo/painel/csa-desligar", { method: "POST", body: JSON.stringify({ origem: h.origem, usuario: h.usuario, fone: h.fone_canon }) });
              setMsg({ tom: "ok", texto: `${h.nome} desvinculado.` });
              carregar();
            }}>Desvincular</button>
          </div>
        ))}
        <AnimatePresence initial={false}>
          {lista.map((n) => (
            <motion.div key={n.id} className="p-num-linha" layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 20 }}>
              <div className="p-avatar">{(n.glpi_nome || n.nome).split(/\s+/).map((x) => x[0]).slice(0, 2).join("")}</div>
              <div className="p-pessoa-nome">
                <strong>{n.perfil === "aprovacao" || EQUIPE(n.perfil) ? n.glpi_nome : n.nome}</strong>
                <span className="discreto">{n.fone}{n.email ? ` · ${n.email}` : ""}</span>
              </div>
              {n.perfil === "aprovacao" && (n.confirmado
                ? <span className="p-chip ok">Confirmado</span>
                : <span className="p-chip alerta">Aguardando código</span>)}
              {n.perfil === "aprovacao" && !n.confirmado && (
                <button className="link" onClick={async () => { const r = await api(`/api/executivo/painel/numero/${n.id}/codigo`, { method: "POST" }); setMsg(r.codigo_enviado ? { tom: "ok", texto: "Código reenviado." } : { tom: "erro", texto: "Ainda não dá para enviar: peça para a pessoa mandar um \"oi\" para o CSA-Infra+ (+55 67 8146-2379). A pessoa recebe o código na hora (regra do WhatsApp)." }); carregar(); }}>Reenviar código</button>
              )}
              <button className="link p-remover" onClick={async () => { if (confirm(`${n.perfil === "aprovacao" ? "Desvincular" : "Remover"} ${n.glpi_nome || n.nome}?`)) { await api(`/api/executivo/painel/numero/${n.id}`, { method: "DELETE" }); carregar(); } }}>{n.perfil === "aprovacao" ? "Desvincular" : "Remover"}</button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </section>
  );
}

const ETAPA = {
  requisicao: ["No Compras (cotação)", "neutro"], pedido: ["Virou pedido", "ok"], aprovacao: ["Em aprovação", "alerta"], financeiro: ["No Financeiro", "alerta"],
  pago: ["Pago", "ok"], solucionado: ["Concluído", "ok"], removida: ["Retirada", "erro"], cancelada: ["Cancelada pelo solicitante", "erro"], desconhecida: ["—", "neutro"],
};
const NIVEL_NOME = { 5: "P1", 4: "P2", 3: "P3", 2: "P4" };

function Requisicoes() {
  const [d, setD] = useState(null);
  useEffect(() => {
    const ler = () => api("/api/executivo/painel/requisicoes").then(setD).catch(() => {});
    ler();
    const t = setInterval(ler, 30000);
    return () => clearInterval(t);
  }, []);
  if (!d) return null;
  return (
    <section className="p-bloco">
      <div className="p-bloco-cab"><div><h2>Requisições pelo WhatsApp</h2><p className="discreto">Abertas pela Engenharia e pela Manutenção, com o caminho até o pagamento.</p></div></div>
      {d.requisicoes.length === 0 && <p className="discreto">Nenhuma ainda.</p>}
      <div className="p-req-lista">
        {d.requisicoes.map((r) => {
          const [et, cls] = ETAPA[r.etapa] || ETAPA.desconhecida;
          const p = r.situacao?.pedido;
          return (
            <div key={r.id} className="p-req">
              <div className="p-req-cab">
                <strong>{r.itens.length === 1 ? `${r.itens[0].qtde} ${r.itens[0].descricao}` : `${r.itens.length} itens · ${r.itens[0].descricao}…`}</strong>
                <span className={`p-chip ${cls}`}>{et}</span>
              </div>
              <p className="discreto p-req-linha">{r.nome} ({r.perfil === "manutencao" ? "Manutenção" : "Engenharia"}) · {NIVEL_NOME[r.nivel]} · {r.empresa} · {(r.projeto_nome || "").replace(/^[\d.]+\s*-\s*/, "")}</p>
              <p className="discreto p-req-linha">Omie {r.cod_omie}{p ? ` · pedido ${p.numero} · ${p.fornecedor || ""}` : ""}{r.situacao?.chamado?.aguardando ? ` · com ${r.situacao.chamado.aguardando}` : ""}{r.instalada_em ? ` · 🔧 peça instalada ${quando(r.instalada_em)}` : r.recebida_em ? ` · 📦 peça recebida ${quando(r.recebida_em)}` : ""} · {quando(r.criado_em)}
                {r.fotos_link && <> · <a href={r.fotos_link} target="_blank" rel="noreferrer">{r.fotos} foto{r.fotos > 1 ? "s" : ""}</a></>}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

const ETAPA_PRAZO = {
  requisicao: "Requisição", pedido: "Pedido (aprovar no Omie)", sem_chamado: "Abrir na CSA", aprovacao: "Aprovação", devolvido: "Devolvido",
  diretoria: "Sr. Sérgio", financeiro_aprovacao: "Aprovação Financeiro", financeiro: "Pagamento",
};
function duracao(min) {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, "0") : ""}`;
  return `${Math.floor(m / 1440)} d`;
}

function Prazos() {
  const [d, setD] = useState(null);
  const [filtro, setFiltro] = useState("atrasados");
  useEffect(() => {
    const ler = () => api("/api/executivo/painel/prazos").then(setD).catch(() => {});
    ler();
    const t = setInterval(ler, 60000);
    return () => clearInterval(t);
  }, []);
  if (!d) return null;
  const itens = d.itens.filter((x) => x.grupo !== "diretoria");
  const atr = itens.filter((x) => x.atrasado);
  const vis = (filtro === "atrasados" ? atr : itens).slice(0, 80);
  const porPessoa = new Map();
  for (const x of atr) porPessoa.set(x.responsavel_nome || "sem dono", (porPessoa.get(x.responsavel_nome || "sem dono") || 0) + 1);
  return (
    <section className="p-bloco">
      <div className="p-bloco-cab"><div><h2>Prazos da cadeia</h2><p className="discreto">Suprimentos e Financeiro: cada etapa tem um relógio; quem passa do prazo é cobrado pelo CSA-Infra+, com o gestor junto.</p></div></div>
      {!d.modelo_cobranca && <p className="p-erro">O modelo de cobrança ainda está em análise na Meta: até aprovar, o CSA-Infra+ só cobra quem falou com ele nas últimas 24 h.</p>}
      <p className="discreto">{itens.length} itens abertos · <strong>{atr.length} com prazo vencido</strong>{porPessoa.size ? " · " + [...porPessoa].sort((a, b) => b[1] - a[1]).map(([n, k]) => `${n.split(/\s+/)[0]} ${k}`).join(", ") : ""}</p>
      <div className="filtros p-abas" role="tablist">
        {[["atrasados", `Vencidos · ${atr.length}`], ["todos", `Todos · ${itens.length}`]].map(([id, nome]) => (
          <button key={id} role="tab" aria-selected={filtro === id} className={filtro === id ? "filtro ativo" : "filtro"} onClick={() => setFiltro(id)}><span className="filtro-txt">{nome}</span></button>
        ))}
      </div>
      <div className="p-req-lista">
        {vis.length === 0 && <p className="discreto">Nada aqui. 👍</p>}
        {vis.map((x) => (
          <div key={x.id} className="p-req">
            <div className="p-req-cab">
              <strong>{x.nivel} · {x.rotulo}</strong>
              <span className={`p-chip ${x.atrasado ? "alerta" : "ok"}`}>{x.atrasado ? `venceu há ${duracao(x.min_atraso)}` : x.prazo_em ? `até ${x.prazo_em.slice(8, 10)}/${x.prazo_em.slice(5, 7)} ${x.prazo_em.slice(11, 16)}` : "sem prazo"}</span>
            </div>
            <p className="discreto p-req-linha">{ETAPA_PRAZO[x.etapa] || x.etapa} · {x.responsavel_nome || "sem dono"}{x.sem_dono ? " (Alex distribui)" : ""}{d.whatsapp[x.responsavel] === undefined ? " · sem WhatsApp cadastrado" : ""}{x.cobrancas ? ` · cobrado ${x.cobrancas}x` : ""}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
