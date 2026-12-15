// Mesa de aprovação do Inframais Executivo (30/11/2026).
// Um pedido por vez. Arrastar para a direita aprova, para a esquerda recusa, para cima pede ajuste (ou os botões).
// Toda decisão espera 4 s com "Desfazer" antes de ir para a CSA, que confere tudo de novo (travas do fluxo).

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useTransform } from "framer-motion";

const DESFAZER_MS = 4000;
const LIMIAR = 110;

// ------------------------------------------------------------------ dados

async function api(caminho, opcoes = {}) {
  const r = await fetch(`/api/mesa/${caminho}`, {
    credentials: "same-origin",
    headers: opcoes.body ? { "Content-Type": "application/json" } : undefined,
    ...opcoes,
  });
  let j = null;
  try { j = await r.json(); } catch { /* sem corpo */ }
  if (!r.ok) throw Object.assign(new Error(j?.erro || "Não foi possível falar com a CSA."), { status: r.status, dados: j });
  return j;
}

const reais = (v) => (v == null ? "Valor não informado" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
const curto = (f) => (f || "Fornecedor não informado").replace(/\s+(LTDA|S\/?A|ME|EPP|EIRELI)\.?$/i, "").replace(/^\d[\d./-]+\s+/, "").trim();
const NIVEL = { 5: { nome: "Crítico", cor: "var(--critico)" }, 4: { nome: "Emergencial", cor: "var(--emergencial)" }, 3: { nome: "Prioritário", cor: "var(--prioritario)" }, 2: { nome: "Programado", cor: "var(--programado)" } };
const nivel = (p) => NIVEL[p.nivel] || NIVEL[3];

function espera(desde, agora) {
  if (!desde) return "";
  const min = Math.max(0, Math.round((Date.parse(agora.replace(" ", "T")) - Date.parse(desde.replace(" ", "T"))) / 60000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} dias`;
}
const ordenar = (a, b) => b.nivel - a.nivel || String(a.aguardando_desde).localeCompare(String(b.aguardando_desde));
const vibrar = (ms = 12) => { try { navigator.vibrate?.(ms); } catch { /* sem vibração */ } };
function saudacao() {
  const h = new Date().getHours();
  return h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
}

// ------------------------------------------------------------------ app

export default function App() {
  const [estado, setEstado] = useState("entrando"); // entrando | pronto | erro
  const [erro, setErro] = useState("");
  const [eu, setEu] = useState(null);
  const [fila, setFila] = useState([]);
  const [agora, setAgora] = useState("");
  const [total, setTotal] = useState(0);
  const [feitos, setFeitos] = useState([]); // decididos nesta visita
  const [pendente, setPendente] = useState(null); // decisão esperando os 4 s
  const [folha, setFolha] = useState(null); // {tipo:'motivo'|'detalhe'|'anexo', ...}
  const [aviso, setAviso] = useState(null);
  const [filtro, setFiltro] = useState("todos");
  const foco = useRef(new URLSearchParams(location.search).get("foco"));
  const ignorar = useRef(new Set()); // validações decididas (não voltam no recarregar)

  const carregar = useCallback(async (primeira = false) => {
    const d = await api("pedidos");
    const lista = d.pendencias.filter((p) => !ignorar.current.has(p.validacao)).sort(ordenar);
    if (primeira && foco.current) {
      const i = lista.findIndex((p) => String(p.id) === foco.current);
      if (i > 0) lista.unshift(lista.splice(i, 1)[0]);
    }
    setAgora(d.agora || "");
    setFila((atual) => {
      if (primeira) return lista;
      // mantém a ordem do que já está na tela e acrescenta os novos no fim
      const ja = new Set(atual.map((p) => p.validacao));
      const continua = atual.filter((p) => lista.some((x) => x.validacao === p.validacao));
      return [...continua, ...lista.filter((p) => !ja.has(p.validacao))];
    });
    if (primeira) setTotal(lista.length);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const q = new URLSearchParams(location.search);
        const t = q.get("t");
        const r = await api("entrar", { method: "POST", body: JSON.stringify(t ? { t } : {}) });
        // o link não fica no histórico nem na barra
        q.delete("t");
        history.replaceState(null, "", location.pathname + (q.toString() ? `?${q}` : ""));
        setEu(r);
        await carregar(true);
        setEstado("pronto");
      } catch (e) {
        setErro(e.message);
        setEstado("erro");
      }
    })();
  }, [carregar]);

  useEffect(() => {
    if (estado !== "pronto") return undefined;
    const t = setInterval(() => { carregar().catch(() => {}); }, 60000);
    return () => clearInterval(t);
  }, [estado, carregar]);

  const visiveis = useMemo(() => (filtro === "criticos" ? fila.filter((p) => p.nivel >= 4) : fila), [fila, filtro]);
  const atual = visiveis[0];

  // ---------------- decisão com desfazer

  const enviar = useCallback(async (d) => {
    try {
      const r = await api("decidir", { method: "POST", body: JSON.stringify({ id: d.pedido.id, validacao: d.pedido.validacao, acao: d.acao, texto: d.texto || "" }) });
      setFeitos((f) => [...f, { ...d, ensaio: !!r.ensaio, destino: r.compras }]);
      if (r.ensaio) setAviso({ tom: "info", texto: "Teste: a CSA aceitou, mas nada foi gravado." });
    } catch (e) {
      ignorar.current.delete(d.pedido.validacao);
      const sumiu = /não está mais aguardando/i.test(e.message);
      setAviso({ tom: sumiu ? "info" : "erro", texto: sumiu ? `${curto(d.pedido.fornecedor)}: já foi resolvido por outra pessoa.` : `Não foi registrado: ${e.message}` });
      if (!sumiu) setFila((f) => [d.pedido, ...f.filter((p) => p.validacao !== d.pedido.validacao)]);
    }
  }, []);

  const decidir = useCallback((pedido, acao, texto = "") => {
    vibrar(acao === "aprovar" ? 18 : 10);
    ignorar.current.add(pedido.validacao);
    setFila((f) => f.filter((p) => p.validacao !== pedido.validacao));
    setPendente((anterior) => {
      if (anterior) { clearTimeout(anterior.timer); enviar(anterior); }
      const d = { pedido, acao, texto };
      d.timer = setTimeout(() => { setPendente((p) => (p === d ? null : p)); enviar(d); }, DESFAZER_MS);
      return d;
    });
  }, [enviar]);

  const desfazer = useCallback(() => {
    setPendente((d) => {
      if (!d) return null;
      clearTimeout(d.timer);
      ignorar.current.delete(d.pedido.validacao);
      setFila((f) => [d.pedido, ...f]);
      vibrar(8);
      return null;
    });
  }, []);

  // manda a decisão pendente se a pessoa fechar a tela
  useEffect(() => {
    const sair = () => {
      setPendente((d) => {
        if (d) {
          clearTimeout(d.timer);
          navigator.sendBeacon?.("/api/mesa/decidir", new Blob([JSON.stringify({ id: d.pedido.id, validacao: d.pedido.validacao, acao: d.acao, texto: d.texto || "" })], { type: "application/json" }));
        }
        return null;
      });
    };
    addEventListener("pagehide", sair);
    return () => removeEventListener("pagehide", sair);
  }, []);

  if (estado === "entrando") return <Abertura />;
  if (estado === "erro") return <Erro texto={erro} />;

  const decididos = feitos.length + (pendente ? 1 : 0);
  const base = Math.max(total, decididos + fila.length);
  const progresso = base ? decididos / base : 0;

  return (
    <div className="tela">
      <Topo eu={eu} restantes={fila.length} criticos={fila.filter((p) => p.nivel >= 4).length} progresso={progresso} filtro={filtro} setFiltro={setFiltro} />
      {eu?.ensaio && <div className="faixa-ensaio">Modo de teste · pedidos de {eu.como || "outra pessoa"} · nada é gravado</div>}

      <main className="mesa">
        <AnimatePresence initial={false}>
          {visiveis.slice(0, 3).reverse().map((p) => {
            const i = visiveis.indexOf(p);
            return (
              <Cartao
                key={p.validacao}
                p={p}
                agora={agora}
                indice={i}
                ativo={i === 0}
                onDecidir={(acao) => (acao === "aprovar" ? decidir(p, "aprovar") : setFolha({ tipo: "motivo", acao, pedido: p }))}
                onDetalhe={() => setFolha({ tipo: "detalhe", pedido: p })}
                onAnexo={(a) => setFolha({ tipo: "anexo", pedido: p, anexo: a })}
              />
            );
          })}
        </AnimatePresence>
        {!atual && <MesaLimpa feitos={feitos} filtro={filtro} restantes={fila.length} onTodos={() => setFiltro("todos")} />}
      </main>

      {atual && (
        <Acoes
          p={atual}
          onRecusar={() => setFolha({ tipo: "motivo", acao: "recusar", pedido: atual })}
          onAjuste={() => setFolha({ tipo: "motivo", acao: "ajuste", pedido: atual })}
          onAprovar={() => decidir(atual, "aprovar")}
        />
      )}

      <AnimatePresence>
        {pendente && <Desfazer key={pendente.pedido.validacao} d={pendente} onDesfazer={desfazer} />}
      </AnimatePresence>
      <AnimatePresence>
        {aviso && <Aviso key={aviso.texto} aviso={aviso} onFim={() => setAviso(null)} />}
      </AnimatePresence>
      <AnimatePresence>
        {folha?.tipo === "motivo" && (
          <FolhaMotivo key="m" folha={folha} onFechar={() => setFolha(null)} onEnviar={(texto) => { decidir(folha.pedido, folha.acao, texto); setFolha(null); }} />
        )}
        {folha?.tipo === "detalhe" && <FolhaDetalhe key="d" p={folha.pedido} agora={agora} onFechar={() => setFolha(null)} onAnexo={(a) => setFolha({ tipo: "anexo", pedido: folha.pedido, anexo: a })} />}
        {folha?.tipo === "anexo" && <FolhaAnexo key="a" p={folha.pedido} anexo={folha.anexo} onFechar={() => setFolha(null)} />}
      </AnimatePresence>
    </div>
  );
}

// ------------------------------------------------------------------ partes

function Abertura() {
  return (
    <div className="centro">
      <motion.img src="/mesa/logo.svg" alt="" className="logo-grande" initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 160, damping: 16 }} />
      <motion.p className="discreto" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.3 }}>Preparando a sua mesa…</motion.p>
    </div>
  );
}

function Erro({ texto }) {
  return (
    <div className="centro">
      <img src="/mesa/logo.svg" alt="" className="logo-grande apagado" />
      <h1 className="titulo-erro">Não deu para abrir a mesa</h1>
      <p className="discreto">{texto}</p>
    </div>
  );
}

function Topo({ eu, restantes, criticos, progresso, filtro, setFiltro }) {
  return (
    <header className="topo">
      <div className="topo-linha">
        <div>
          <p className="rotulo">Mesa de aprovação</p>
          <h1 className="ola">{saudacao()}, {eu?.nome || ""}</h1>
        </div>
        <motion.div className="contador" key={restantes} initial={{ scale: 1.25, opacity: 0.4 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 300, damping: 18 }}>
          <span className="contador-n">{restantes}</span>
          <span className="contador-r">{restantes === 1 ? "pedido" : "pedidos"}</span>
        </motion.div>
      </div>
      <div className="barra"><motion.div className="barra-cheia" animate={{ scaleX: progresso }} transition={{ type: "spring", stiffness: 120, damping: 20 }} /></div>
      <div className="filtros" role="tablist">
        {[["todos", "Todos"], ["criticos", `Críticos${criticos ? ` · ${criticos}` : ""}`]].map(([k, n]) => (
          <button key={k} role="tab" aria-selected={filtro === k} className={filtro === k ? "filtro ativo" : "filtro"} onClick={() => { vibrar(6); setFiltro(k); }}>
            {filtro === k && <motion.span layoutId="filtro-fundo" className="filtro-fundo" transition={{ type: "spring", stiffness: 400, damping: 30 }} />}
            <span className="filtro-txt">{n}</span>
          </button>
        ))}
      </div>
    </header>
  );
}

function Cartao({ p, agora, indice, ativo, onDecidir, onDetalhe, onAnexo }) {
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rot = useTransform(x, [-240, 240], [-12, 12]);
  const sim = useTransform(x, [30, LIMIAR], [0, 1]);
  const nao = useTransform(x, [-LIMIAR, -30], [1, 0]);
  const ajuste = useTransform(y, [-LIMIAR, -30], [1, 0]);
  const n = nivel(p);
  const pdf = p.anexos.filter((a) => /pdf|image/.test(a.tipo));

  const soltar = (_, info) => {
    const dx = info.offset.x, dy = info.offset.y, vx = info.velocity.x, vy = info.velocity.y;
    if (dx > LIMIAR || vx > 700) {
      animate(x, 520, { duration: 0.25 });
      return onDecidir("aprovar");
    }
    if (dx < -LIMIAR || vx < -700) {
      vibrar(8);
      animate(x, 0, { type: "spring", stiffness: 400, damping: 30 });
      animate(y, 0, { type: "spring", stiffness: 400, damping: 30 });
      return onDecidir("recusar");
    }
    if (dy < -LIMIAR || vy < -700) {
      vibrar(8);
      animate(x, 0, { type: "spring", stiffness: 400, damping: 30 });
      animate(y, 0, { type: "spring", stiffness: 400, damping: 30 });
      return onDecidir("ajuste");
    }
    animate(x, 0, { type: "spring", stiffness: 500, damping: 32 });
    animate(y, 0, { type: "spring", stiffness: 500, damping: 32 });
  };

  return (
    <motion.article
      className={ativo ? "cartao ativo" : "cartao"}
      style={{ x, y, rotate: rot, zIndex: 10 - indice, "--nivel": n.cor }}
      initial={{ scale: 0.92, y: 30, opacity: 0 }}
      animate={{ scale: 1 - indice * 0.045, y: indice * 14, opacity: indice > 2 ? 0 : 1 - indice * 0.25 }}
      exit={{ x: 520, opacity: 0, rotate: 14, transition: { duration: 0.28 } }}
      transition={{ type: "spring", stiffness: 260, damping: 26 }}
      drag={ativo}
      dragElastic={0.7}
      dragConstraints={{ left: 0, right: 0, top: 0, bottom: 0 }}
      onDragEnd={soltar}
      whileTap={ativo ? { cursor: "grabbing" } : undefined}
      aria-label={`${curto(p.fornecedor)}, ${reais(p.valor)}`}
    >
      <motion.div className="carimbo carimbo-sim" style={{ opacity: sim }}>Aprovar</motion.div>
      <motion.div className="carimbo carimbo-nao" style={{ opacity: nao }}>Recusar</motion.div>
      <motion.div className="carimbo carimbo-ajuste" style={{ opacity: ajuste }}>Ajuste</motion.div>

      <div className="cartao-topo">
        <span className="selo"><span className="selo-ponto" />{n.nome}</span>
        <span className="espera">{p.aguardando_desde ? `esperando há ${espera(p.aguardando_desde, agora)}` : ""}</span>
      </div>

      <h2 className="fornecedor">{curto(p.fornecedor)}</h2>
      <p className="valor">{reais(p.valor)}</p>

      <dl className="campos">
        {p.obra && <div><dt>Obra</dt><dd>{p.obra}</dd></div>}
        {p.empresa && <div><dt>Empresa</dt><dd>{p.empresa}</dd></div>}
        {(p.prefixo || p.equipamento) && <div><dt>Equipamento</dt><dd>{[p.prefixo, p.equipamento].filter(Boolean).join(" · ")}</dd></div>}
        {p.solicitante.length > 0 && <div><dt>Pedido por</dt><dd>{p.solicitante.join(", ")}</dd></div>}
      </dl>

      {p.descricao && <p className="descricao">{p.descricao}</p>}

      {Array.isArray(p.cotacao?.cotacoes) && p.cotacao.cotacoes.length > 1 && (
        <p className={p.cotacao.mais_barato_nao_escolhido ? "orcamentos alerta" : "orcamentos"}>
          {p.cotacao.cotacoes.length} orçamentos · {p.cotacao.mais_barato_nao_escolhido ? "não é o mais barato" : "escolhido o melhor preço"}
        </p>
      )}

      <div className="cartao-pe">
        <button className="link" onClick={onDetalhe} onPointerDownCapture={(e) => e.stopPropagation()}>Ver tudo</button>
        {pdf.slice(0, 2).map((a) => (
          <button key={a.id} className="anexo" onClick={() => onAnexo(a)} onPointerDownCapture={(e) => e.stopPropagation()}>
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm7 1.5V9h5.5" /></svg>
            {/pedido/i.test(a.nome) ? "Pedido" : /or[cç]/i.test(a.nome) ? "Orçamento" : "Anexo"}
          </button>
        ))}
        <span className="numero">#{p.id}{p.pedido ? ` · PC ${p.pedido}` : ""}</span>
      </div>
    </motion.article>
  );
}

function Acoes({ p, onRecusar, onAjuste, onAprovar }) {
  return (
    <nav className="acoes" aria-label="Decidir">
      <motion.button whileTap={{ scale: 0.88 }} className="acao acao-nao" onClick={onRecusar} disabled={!p.pode.recusar} aria-label="Recusar">
        <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /></svg>
      </motion.button>
      <motion.button whileTap={{ scale: 0.88 }} className="acao acao-ajuste" onClick={onAjuste} disabled={!p.pode.ajuste} aria-label="Pedir ajuste">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4Z" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinejoin="round" /></svg>
      </motion.button>
      <motion.button whileTap={{ scale: 0.88 }} className="acao acao-sim" onClick={onAprovar} disabled={!p.pode.aprovar} aria-label="Aprovar">
        <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" strokeWidth="2.8" fill="none" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </motion.button>
      <p className="dica">arraste → aprova · ← recusa · ↑ ajuste</p>
    </nav>
  );
}

function Desfazer({ d, onDesfazer }) {
  const nome = { aprovar: "Aprovado", recusar: "Recusado", ajuste: "Ajuste pedido" }[d.acao];
  return (
    <motion.div className={`desfazer desfazer-${d.acao}`} initial={{ y: 80, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 80, opacity: 0 }} transition={{ type: "spring", stiffness: 380, damping: 30 }}>
      <div className="desfazer-txt"><strong>{nome}</strong> · {curto(d.pedido.fornecedor)}</div>
      <button className="desfazer-btn" onClick={onDesfazer}>Desfazer</button>
      <motion.div className="desfazer-tempo" initial={{ scaleX: 1 }} animate={{ scaleX: 0 }} transition={{ duration: DESFAZER_MS / 1000, ease: "linear" }} />
    </motion.div>
  );
}

function Aviso({ aviso, onFim }) {
  useEffect(() => { const t = setTimeout(onFim, 4200); return () => clearTimeout(t); }, [onFim]);
  return (
    <motion.div className={`aviso aviso-${aviso.tom}`} initial={{ y: -60, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -60, opacity: 0 }}>
      {aviso.texto}
    </motion.div>
  );
}

function Folha({ titulo, onFechar, children }) {
  return (
    <>
      <motion.div className="veu" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onFechar} />
      <motion.section className="folha" role="dialog" aria-label={titulo}
        initial={{ y: "100%" }} animate={{ y: 0 }} exit={{ y: "100%" }} transition={{ type: "spring", stiffness: 340, damping: 34 }}
        drag="y" dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 0.6 }} onDragEnd={(_, i) => { if (i.offset.y > 120) onFechar(); }}>
        <div className="folha-pegador" />
        <div className="folha-cab">
          <h3>{titulo}</h3>
          <button className="fechar" onClick={onFechar} aria-label="Fechar">✕</button>
        </div>
        <div className="folha-corpo">{children}</div>
      </motion.section>
    </>
  );
}

const SUGESTOES = {
  recusar: ["Valor acima do esperado", "Não é prioridade agora", "Precisa de outro orçamento", "Já temos esse item"],
  ajuste: ["Mandar mais um orçamento", "Negociar o valor", "Detalhar a necessidade", "Corrigir a obra/centro de custo"],
};

function FolhaMotivo({ folha, onFechar, onEnviar }) {
  const [txt, setTxt] = useState("");
  const p = folha.pedido;
  const recusa = folha.acao === "recusar";
  const destino = p.recusa_volta_ao_compras ? "Volta para o Alex (Compras) com o seu comentário." : "Volta para quem pediu, com o seu comentário.";
  return (
    <Folha titulo={recusa ? "Recusar" : "Pedir ajuste"} onFechar={onFechar}>
      <p className="folha-sub">{curto(p.fornecedor)} · {reais(p.valor)}</p>
      <div className="sugestoes">
        {SUGESTOES[folha.acao].map((s) => (
          <motion.button whileTap={{ scale: 0.94 }} key={s} className={txt === s ? "sugestao ativa" : "sugestao"} onClick={() => { vibrar(5); setTxt(s); }}>{s}</motion.button>
        ))}
      </div>
      <textarea className="motivo" rows={3} value={txt} onChange={(e) => setTxt(e.target.value)} placeholder={recusa ? "Ou escreva o motivo…" : "Ou escreva o que ajustar…"} maxLength={1500} />
      <p className="folha-nota">{destino}</p>
      <motion.button whileTap={{ scale: 0.97 }} className={recusa ? "enviar enviar-nao" : "enviar enviar-ajuste"} disabled={!txt.trim()} onClick={() => onEnviar(txt.trim())}>
        {recusa ? "Recusar pedido" : "Pedir ajuste"}
      </motion.button>
    </Folha>
  );
}

function FolhaDetalhe({ p, agora, onFechar, onAnexo }) {
  const c = p.cotacao || {};
  return (
    <Folha titulo={curto(p.fornecedor)} onFechar={onFechar}>
      <p className="valor valor-folha">{reais(p.valor)}</p>
      <dl className="campos campos-folha">
        <div><dt>Criticidade</dt><dd>{p.criticidade}</dd></div>
        {p.aguardando_desde && <div><dt>Esperando há</dt><dd>{espera(p.aguardando_desde, agora)}</dd></div>}
        {p.pedido && <div><dt>Pedido de compra</dt><dd>{p.pedido}</dd></div>}
        <div><dt>Chamado</dt><dd>#{p.id}</dd></div>
        {p.empresa && <div><dt>Empresa</dt><dd>{p.empresa}</dd></div>}
        {p.obra && <div><dt>Obra</dt><dd>{p.obra}</dd></div>}
        {p.cc && <div><dt>Centro de custo</dt><dd>{p.cc}</dd></div>}
        {(p.prefixo || p.equipamento) && <div><dt>Equipamento</dt><dd>{[p.prefixo, p.equipamento].filter(Boolean).join(" · ")}</dd></div>}
        {p.solicitante.length > 0 && <div><dt>Pedido por</dt><dd>{p.solicitante.join(", ")}</dd></div>}
      </dl>
      {Array.isArray(c.cotacoes) && c.cotacoes.length > 1 && (
        <section className="bloco">
          <h4>Orçamentos</h4>
          {c.cotacoes.map((l, i) => (
            <div key={i} className={l.escolhido ? "cot cot-escolhido" : "cot"}><span>{curto(l.fornecedor)}{l.escolhido ? " · escolhido" : ""}</span><b>{reais(l.valor)}</b></div>
          ))}
          {c.ressalvas && <p className="texto-longo">{c.ressalvas}</p>}
        </section>
      )}
      {p.descricao && <section className="bloco"><h4>Descrição</h4><p className="texto-longo">{p.descricao}</p></section>}
      {p.mensagens.length > 0 && (
        <section className="bloco">
          <h4>Conversa</h4>
          {p.mensagens.map((m, i) => <div key={i} className="msg"><span className="msg-de">{m.de}</span><p>{m.texto}</p></div>)}
        </section>
      )}
      {p.anexos.length > 0 && (
        <section className="bloco">
          <h4>Anexos</h4>
          {p.anexos.map((a) => <button key={a.id} className="anexo-linha" onClick={() => onAnexo(a)}>{a.nome}</button>)}
        </section>
      )}
    </Folha>
  );
}

function FolhaAnexo({ p, anexo, onFechar }) {
  const url = `/api/mesa/anexo/${p.id}/${anexo.id}`;
  return (
    <Folha titulo={anexo.nome} onFechar={onFechar}>
      {/image/.test(anexo.tipo)
        ? <img className="anexo-img" src={url} alt={anexo.nome} />
        : <iframe className="anexo-quadro" src={url} title={anexo.nome} />}
      <a className="enviar enviar-neutro" href={url} target="_blank" rel="noreferrer">Abrir em tela cheia</a>
    </Folha>
  );
}

function MesaLimpa({ feitos, filtro, restantes, onTodos }) {
  if (filtro === "criticos" && restantes > 0) {
    return (
      <motion.div className="limpa" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
        <h2>Críticos resolvidos</h2>
        <p className="discreto">Ainda {restantes === 1 ? "há 1 pedido" : `há ${restantes} pedidos`} sem urgência.</p>
        <button className="enviar enviar-neutro" onClick={onTodos}>Ver os outros</button>
      </motion.div>
    );
  }
  const aprov = feitos.filter((f) => f.acao === "aprovar");
  const soma = aprov.reduce((s, f) => s + (f.pedido.valor || 0), 0);
  return (
    <motion.div className="limpa" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: "spring", stiffness: 200, damping: 20 }}>
      <div className="selo-limpo">
        <motion.svg viewBox="0 0 52 52" width="88" height="88">
          <motion.circle cx="26" cy="26" r="24" fill="none" stroke="url(#gl)" strokeWidth="2.5" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.8 }} />
          <motion.path d="M15 27l7 7 15-15" fill="none" stroke="url(#gl)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ delay: 0.6, duration: 0.5 }} />
          <defs><linearGradient id="gl" x1="0" x2="1"><stop offset="0" stopColor="#22D3EE" /><stop offset="1" stopColor="#34D399" /></linearGradient></defs>
        </motion.svg>
        {[...Array(10)].map((_, i) => (
          <motion.span key={i} className="faisca" initial={{ opacity: 0, x: 0, y: 0 }} animate={{ opacity: [0, 1, 0], x: Math.cos((i / 10) * Math.PI * 2) * 70, y: Math.sin((i / 10) * Math.PI * 2) * 70 }} transition={{ delay: 0.9, duration: 0.9 }} />
        ))}
      </div>
      <h2>Mesa limpa</h2>
      <p className="discreto">
        {feitos.length
          ? `${feitos.length} ${feitos.length === 1 ? "decisão" : "decisões"} agora${aprov.length ? ` · ${reais(soma)} aprovados` : ""}.`
          : "Nada esperando o senhor."}
      </p>
      <p className="discreto pequeno">O CSA-Infra+ avisa no WhatsApp quando chegar pedido novo.</p>
    </motion.div>
  );
}
