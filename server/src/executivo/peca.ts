// Requisição de PEÇA PARA EQUIPAMENTO (01/12/2026). O comprador precisa saber exatamente o que comprar, então a Helena junta:
//   1. o equipamento do cadastro da CSA (prefixo/placa/chassi → cartão para confirmar; fora do cadastro: descrição + plaqueta)
//   2. a foto da plaqueta (uma vez por equipamento: se já temos, não pede de novo); a IA lê fabricante, modelo e série
//   3. o horímetro ou o hodômetro (foto que a IA lê e a pessoa confirma, ou o número digitado)
//   4. por item: o código da peça (escrito ou lido na foto da etiqueta/peça velha), a foto da peça, as perguntas técnicas que a
//      peça exige (a IA sabe que bico injetor depende do motor, mangueira da bitola e dos terminais…) e a busca no cadastro do
//      Omie: código igual → "é esta?"; parecidos → sugestões que vão só para o comprador.
// Quem pede não precisa saber se o item existe no Omie. Tudo vai na requisição: item, observação e fotos anexadas.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { query } from "../db";
import { csa, type Equip } from "./csa";
import { botoes, menu, texto } from "./envio";
import { DIR_EVIDENCIAS } from "./evidencias";
import { pesquisarNaWeb, perguntar, verFotos, type Imagem } from "./ia";
import { gravarRascunho, type Item, type Rascunho } from "./rascunho";

/** Cadastro de produtos onde a busca é feita enquanto a empresa não foi escolhida (as 6 empresas do grupo usam os mesmos códigos). */
export const EMPRESA_CATALOGO = process.env.EXEC_EMPRESA_CATALOGO || "INFRA+ S/A - Filial";
const MAX_PERGUNTAS = 2;

type Seguir = () => Promise<void>;

const um = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
export const eqNome = (e: Equip) => `${e.patrimonio} · ${e.descricao}`;
export const numero = (v: number, u: "h" | "km") => `${v.toLocaleString("pt-BR", { maximumFractionDigits: u === "h" ? 1 : 0 })} ${u}`;
const medidorNome = (u: "h" | "km") => (u === "km" ? "hodômetro (km)" : "horímetro");
/** Medidores do equipamento: o principal (o da preventiva) e, no caminhão de obra controlado por horas, também o km. */
const principal = (r: Rascunho): "h" | "km" => r.eq?.medidor ?? "h";
const segundo = (r: Rascunho): "h" | "km" | undefined => (r.eq?.medidores ?? []).find((u) => u !== principal(r));
const valorLido = (d: Record<string, unknown> | null, u: "h" | "km"): number => { const v = Number(d?.[u === "h" ? "horas" : "km"]); return Number.isFinite(v) && v > 0 ? v : 0; };

function cartao(e: Equip): string {
  const l = [`*${e.patrimonio}* · ${e.descricao}`];
  const d = [e.ano && `ano ${e.ano}`, e.chassi && `série/chassi ${e.chassi}`, e.placa && `placa ${e.placa}`].filter(Boolean);
  if (d.length) l.push(d.join(" · "));
  return l.join("\n");
}

/** Número escrito pela pessoa: "5432", "5.432,5", "5432h", "123.456 km". */
export function lerNumero(t: string): { valor: number; unidade?: "h" | "km" } | null {
  const s = t.toLowerCase().replace(/\s+/g, "");
  const m = /(\d[\d.,]*)(h|hs|hrs|horas?|km)?/.exec(s);
  if (!m) return null;
  let n = m[1];
  if (n.includes(",")) n = n.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(n)) n = n.replace(/\./g, "");
  const valor = Number(n);
  if (!Number.isFinite(valor) || valor <= 0 || valor > 9_999_999) return null;
  return { valor, unidade: m[2] ? (m[2] === "km" ? "km" : "h") : undefined };
}

/** Parece código de peça: tem número, sem frase ("0445120123", "PSL 558", "8PK1275", "1R-0750"). */
export function pareceCodigo(t: string): boolean {
  const s = t.trim();
  return s.length >= 3 && s.length <= 40 && /\d/.test(s) && s.split(/\s+/).length <= 3 && !/\b(n[aã]o|sem|tenho|sei)\b/i.test(s);
}

async function imagemDaEvidencia(id: number): Promise<Imagem | null> {
  const r = await query<{ arquivo: string; mime: string }>("SELECT arquivo, mime FROM public.exec_evidencias WHERE id=$1", [id]);
  if (!r.rows[0]) return null;
  try { return { bytes: await readFile(join(DIR_EVIDENCIAS, r.rows[0].arquivo)), mime: r.rows[0].mime }; } catch { return null; }
}

// ---------------------------------------------------------------- IA: ler fotos e especificar a peça

const LER: Record<"plaqueta" | "horimetro" | "peca", { sistema: string; schema: Record<string, unknown> }> = {
  plaqueta: {
    sistema: "Você lê a PLAQUETA DE IDENTIFICAÇÃO de máquinas pesadas e veículos. Transcreva só o que estiver escrito e legível; nunca invente. Responda pela ferramenta.",
    schema: { type: "object", properties: { legivel: { type: "boolean" }, fabricante: { type: "string" }, modelo: { type: "string" }, numero_serie: { type: "string" },
      ano: { type: "string" }, motor: { type: "string", description: "modelo/série do motor, se a plaqueta mostrar" } }, required: ["legivel"] },
  },
  horimetro: {
    sistema: "Você lê o HORÍMETRO (horas) e o HODÔMETRO (km) no painel de máquinas e veículos. Devolva cada número que aparecer, exatamente como está (o dígito depois da vírgula ou do ponto no horímetro é décimo de hora): horas no campo horas, quilômetros no campo km. Se nenhum estiver legível, legivel=false. Nunca invente. Responda pela ferramenta.",
    schema: { type: "object", properties: { legivel: { type: "boolean" }, horas: { type: "number" }, km: { type: "number" } }, required: ["legivel"] },
  },
  peca: {
    sistema: "Você lê o CÓDIGO DA PEÇA (part number do fabricante) e a MARCA na etiqueta, na caixa ou gravado na peça. Transcreva exatamente o que estiver legível; nunca invente. Código de barras sem número legível não conta. Responda pela ferramenta.",
    schema: { type: "object", properties: { legivel: { type: "boolean" }, codigo: { type: "string" }, marca: { type: "string" }, descricao: { type: "string", description: "o que é a peça, se der para ver" } }, required: ["legivel"] },
  },
};

export async function lerFoto(tipo: keyof typeof LER, evidencia: number, contexto: string): Promise<Record<string, unknown> | null> {
  const img = await imagemDaEvidencia(evidencia);
  if (!img) return null;
  const d = await verFotos(LER[tipo].sistema, contexto, [img], { nome: "foto", descricao: "O que está escrito na foto", schema: LER[tipo].schema });
  if (d) await query("UPDATE public.exec_evidencias SET lido=$2::jsonb WHERE id=$1", [evidencia, JSON.stringify({ tipo, ...d })]);
  return d && d.legivel !== false ? d : null;
}

const ESPECIALISTA = `Você é comprador técnico de peças do Grupo Inframais (máquinas de terraplenagem e pavimentação, caminhões, usinas de asfalto).
Recebe o equipamento, a peça pedida e o que já se sabe dela. Decida se o comprador consegue COTAR A PEÇA CERTA com isso.
Se não, faça UMA pergunta curta e objetiva, no jeito de falar de oficina, sobre o que mais falta. O que cada peça exige:
- motor (bico injetor, bomba injetora, turbina, junta, pistão, bronzina, camisa, bomba d'água, filtro de combustível): modelo e número de série do MOTOR (plaqueta do motor), além do modelo da máquina;
- mangueira hidráulica: bitola, comprimento, os dois terminais (rosca e ângulo) e a pressão, ou foto da etiqueta;
- rolamento, retentor, anel: o código gravado, ou diâmetro interno, externo e largura;
- filtro: o código do filtro velho; correia: o código (ex.: 8PK1275) ou comprimento e número de canais;
- pneu: medida, número de lonas ou índice de carga, com ou sem câmara; bateria: amperagem e posição do polo;
- elétrico (lâmpada, relé, sensor, motor de partida, alternador): tensão 12 V ou 24 V e o código;
- material rodante (sapata, rolete, roda guia, esteira): modelo da máquina, lado e quantidade de elos se for esteira;
- dente, unha, adaptador, lâmina, faca: modelo do adaptador ou medidas e furação;
- óleo, graxa, fluido: especificação (viscosidade, norma API/ISO) e a embalagem (balde 20 L, tambor 200 L).
Com o código do fabricante, normalmente não pergunte nada (só se faltar algo essencial, como o lado).
Nunca pergunte empresa, obra, urgência ou preço. Nunca repita o que já foi perguntado ou respondido. Se já dá para cotar, pergunta vazia.
Devolva também "descricao": o nome padronizado da peça em MAIÚSCULAS, curto e GENÉRICO: só a função, o tipo, as características e a posição
(material, medida, lado, com/sem chave), nunca a marca, o modelo ou a montadora da máquina, do caminhão ou do motor, nem o ano. A mesma peça
atende várias marcas; com a marca no nome, o cadastro do Omie duplica. Ex.: "TAMPA DO TANQUE DE COMBUSTÍVEL COM CHAVE, LADO DIREITO"
(nunca "TAMPA DO TANQUE DE COMBUSTÍVEL MERCEDES-BENZ AXOR 2544 COM CHAVE"); "BICO INJETOR ROSCA M14" (nunca "BICO INJETOR MOTOR DEUTZ TCD 2013").
A máquina já vai em campo próprio; os códigos (original e de conversão) também. Nunca invente atributo.
Devolva "especificacao": só os atributos já confirmados, curtos, em MAIÚSCULAS, separados por "; " (ex.: "DIANTEIRA DIREITA; MANUAL; 12 V").
Nunca escreva perguntas, nunca repita o nome da peça, o código ou a máquina, e nunca ponha o que não foi confirmado.
A "descricao" e a "especificacao" seguem SEMPRE a última resposta da pessoa: se ela disse MANUAL, nunca escreva ELÉTRICA.
E "ncm": o NCM mais provável da peça (formato 0000.00.00, da tabela TIPI) pela descrição e pelo material (aço, plástico, borracha muda o NCM),
com "ncm_motivo" em poucas palavras; vazio se não tiver segurança.
O NCM é usado para cadastrar a peça no Omie (a fiscal confere depois): na dúvida entre dois, deixe vazio.
Se vier "final": true, não pergunte nada: só devolva descricao, especificacao e ncm com tudo o que já foi respondido.
Nunca ponha código de peça (part number) na "descricao" nem na "especificacao": se a pessoa disse um código, devolva-o em "codigo".
Confira o código (o informado em peca.codigo ou o citado nas respostas): se você SABE que esse código é de outra peça (ex.: da tampa ou da
carcaça do filtro, de um kit, de outro modelo) ou que não existe para esse fabricante, devolva "codigo_alerta" explicando em uma frase curta
(ex.: "4798987 parece ser a TAMPA do filtro de ar, não o elemento"). Se não tiver certeza, deixe "codigo_alerta" vazio.
O "codigo_alerta" é só interno (a pessoa não vê nem decide nada): nunca pergunte sobre ele.
Devolva "vaga": true quando, com tudo o que foi dito (descrição e respostas), ainda NÃO dá para saber que peça é (ex.: "peça do motor",
"aquele negócio que quebrou", "uma parte da esteira", "o sensor"). Nome de peça definido (filtro de ar, correia do alternador, bico injetor,
rolamento 6205) não é vago, mesmo sem medida: vaga false.`;

type Especificada = { pergunta?: string; descricao?: string; especificacao?: string; ncm?: string; ncm_motivo?: string; codigo?: string; codigo_alerta?: string; vaga?: boolean };

async function especificar(r: Rascunho, it: Item, final = false): Promise<Especificada | null> {
  const eq = r.eq ? { prefixo: r.eq.patrimonio, equipamento: r.eq.descricao, ano: r.eq.ano, serie: r.eq.chassi, lido_na_plaqueta: r.eq_lido } : { equipamento: r.eq_livre, lido_na_plaqueta: r.eq_lido };
  const out = await perguntar(ESPECIALISTA, JSON.stringify({ equipamento: eq, peca: { descricao: it.descricao, qtde: it.qtde, codigo: it.codigo, marca: it.marca, ja_respondido: it.spec }, ...(final ? { final: true } : {}) }), true,
    { nome: "peca", descricao: "Avaliação da peça", schema: { type: "object", properties: { pergunta: { type: "string" }, descricao: { type: "string" }, especificacao: { type: "string" }, ncm: { type: "string" }, ncm_motivo: { type: "string" },
      codigo: { type: "string" }, codigo_alerta: { type: "string" }, vaga: { type: "boolean" } } } });
  return (out?.dados as Especificada | undefined) ?? null;
}

/** Guarda o que a IA devolveu (descrição padrão, atributos limpos e NCM). */
function aplicarEspecificada(it: Item, x: Especificada | null): void {
  if (x?.descricao) it.padrao = x.descricao.trim().toUpperCase().slice(0, 200);
  if (typeof x?.especificacao === "string") it.atributos = x.especificacao.trim().toUpperCase().slice(0, 300);
  if (x?.ncm && /^\d{4}\.\d{2}\.\d{2}$/.test(x.ncm.trim())) { it.ncm = x.ncm.trim(); it.ncm_motivo = (x.ncm_motivo || "").slice(0, 200); }
  if (!it.codigo && x?.codigo && pareceCodigo(x.codigo)) it.codigo = x.codigo.trim().toUpperCase().slice(0, 60);
  // 04/12/2026: código da tampa informado como se fosse do filtro: a IA avisa e a Helena pergunta antes de cadastrar
  if (x?.codigo_alerta && x.codigo_alerta.trim() && it.codigo) it.codigo_alerta = x.codigo_alerta.trim().slice(0, 240);
  // 04/12/2026: descrição que não diz que peça é. Sem a IA (ou sem o campo), vale a regra das palavras genéricas
  it.vaga = typeof x?.vaga === "boolean" ? x.vaga : generica(it);
}

const GENERICA = /^\s*(\d+\s*)?(uma?s?\s+)?(pe[cç]as?|neg[oó]cios?|coisas?|trecos?|parte|componentes?|itens?|aquel[ea]|aquilo|reposi[cç][aã]o|o que quebrou)\b/i;
/** Regra sem IA: começa por "peça", "negócio", "coisa"... e as respostas não acrescentaram nada que diga a peça. */
export function generica(it: Item): boolean {
  if (!GENERICA.test(it.descricao)) return false;
  return (it.spec ?? "").split(/\s+/).filter((w) => w.length > 2).length < 3;
}

/** Sem código, sem foto e sem saber que peça é: ninguém consegue cotar (nem a pesquisa na internet, nem a Alenicia, nem o Compras). */
const semNada = (it: Item) => !!it.vaga && !it.codigo && !it.foto_ok && !it.produto && !it.candidato && !it.desconhece;
/** "não possui", "não sei", "não tenho", "sem número": a pessoa não tem como informar (17/12/2026: Tiago respondeu isso 15 vezes). */
export const naoSabe = (msg: string) => /^\s*(n[aã]+o+|nada|nenhum|sem\b|desconhe[cç]o)|n[aã]o\s+(possui|sei|tenho|tem|consigo|d[aá]|h[aá])/i.test(msg.trim());

// ---------------------------------------------------------------- passos (true = perguntou algo e parou)

async function plaquetaJa(patrimonio: string): Promise<Date | null> {
  const r = await query<{ criado_em: Date }>(
    `SELECT e.criado_em FROM public.exec_evidencias e JOIN public.exec_requisicoes q ON q.id = e.requisicao_id
      WHERE e.fase = 'plaqueta' AND q.prefixo = $1 ORDER BY e.id DESC LIMIT 1`, [patrimonio]);
  return r.rows[0]?.criado_em ?? null;
}

async function ultimaLeitura(patrimonio: string): Promise<{ leitura: number; unidade: "h" | "km"; criado_em: Date } | null> {
  const r = await query<{ leitura: string; leitura_unidade: "h" | "km"; criado_em: Date }>(
    "SELECT leitura, leitura_unidade, criado_em FROM public.exec_requisicoes WHERE prefixo=$1 AND leitura IS NOT NULL AND etapa <> 'cancelada' ORDER BY id DESC LIMIT 1", [patrimonio]);
  return r.rows[0] ? { leitura: Number(r.rows[0].leitura), unidade: r.rows[0].leitura_unidade, criado_em: r.rows[0].criado_em } : null;
}

const dataCurta = (d: Date) => new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Campo_Grande", day: "2-digit", month: "2-digit" }).format(new Date(d));

function escolherEq(r: Rascunho, e: Equip): void {
  r.eq = e;
  r.eq_opcoes = undefined;
  r.eq_livre = undefined;
  r.prefixo = e.patrimonio;
  r.equipamento = e.descricao;
  r.plaqueta = undefined;
  r.leitura = undefined;
  r.leitura_sem = undefined;
}

async function mostrarOpcoes(fone: string, r: Rascunho, lista: Equip[], busca: string): Promise<void> {
  r.eq_opcoes = lista.slice(0, 9);
  r.esperando = "eq";
  await gravarRascunho(fone, r);
  if (lista.length === 1) {
    return void (await botoes(fone, `Achei no cadastro:\n\n${cartao(lista[0])}\n\nÉ essa?`, [{ id: `eq:sel:${lista[0].id}`, titulo: "✅ É essa" }, { id: "eq:outro", titulo: "Não é" }]));
  }
  const linhas = r.eq_opcoes.map((e) => ({ id: `eq:sel:${e.id}`, titulo: um(e.patrimonio, 24), descricao: um([e.descricao, e.chassi && `série ${e.chassi}`, e.placa].filter(Boolean).join(" · "), 72) }));
  linhas.push({ id: "eq:outro", titulo: "Nenhuma destas", descricao: "Escrever o prefixo, a placa ou o chassi" });
  await menu(fone, `Achei ${lista.length >= 9 ? "várias" : lista.length} com "${um(busca, 30)}". Qual é?`, "Escolher máquina", linhas);
}

async function buscarEq(fone: string, r: Rascunho, q: string): Promise<boolean> {
  const b = await csa.equipBuscar(q, 9);
  const lista = b.ok ? b.dados.equipamentos : [];
  if (!lista.length) return false;
  await mostrarOpcoes(fone, r, lista, q);
  return true;
}

/** 17/12/2026: com a máquina vinculada: é compra de peças ou de serviço (mão de obra, conserto, torno, borracharia)? */
export async function perguntarNatureza(fone: string, r: Rascunho): Promise<void> {
  r.esperando = null;
  await gravarRascunho(fone, r);
  const maq = r.eq ? r.eq.patrimonio : r.prefixo || r.eq_livre || r.equipamento || "máquina";
  await botoes(fone, `Para a ${maq}: é compra de *peças* ou de *serviço* (conserto, mão de obra, torno, borracharia…)?`,
    [{ id: "nat:peca", titulo: "🔩 Peças" }, { id: "nat:servico", titulo: "🛠️ Serviço" }]);
}

/** 17/12/2026: antes de pedir a máquina: é para uma máquina ou insumo da manutenção (uso da oficina, lavagem, graxa para todas)? */
export async function perguntarDestino(fone: string, r: Rascunho): Promise<void> {
  r.esperando = null;
  await gravarRascunho(fone, r);
  await botoes(fone, "Isso é para uma máquina específica ou é *insumo da manutenção* (uso da oficina, material de lavagem, graxa para todas as máquinas…)?",
    [{ id: "dst:maquina", titulo: "🚜 Para uma máquina" }, { id: "dst:insumo", titulo: "🧰 Insumo/oficina" }]);
}

async function pedirEq(fone: string, r: Rascunho, aviso = ""): Promise<void> {
  r.esperando = "eq";
  await gravarRascunho(fone, r);
  await botoes(fone, `${aviso}Pra qual máquina é? Me manda o *prefixo* (ex.: VA-06), a *placa* ou o *final do chassi*.`, [{ id: "eq:naocad", titulo: "Não está no cadastro" }]);
}

function achadoTexto(it: Item): string {
  const c = it.candidato!;
  return `Achei no cadastro do Omie${c.via ? ` pelo código similar ${c.via}` : ""}: *${c.descricao}* (cód. ${c.codigo}). É essa peça?`;
}

/** Próximo passo da peça. true = mandou uma pergunta e espera a resposta. */
export async function passoPeca(fone: string, r: Rascunho): Promise<boolean> {
  // 1) equipamento
  if (!r.eq && !r.eq_livre) {
    if (r.eq_opcoes?.length) { await mostrarOpcoes(fone, r, r.eq_opcoes, r.prefixo || r.equipamento || ""); return true; }
    if (!r.eq_tentativas && (r.prefixo || r.equipamento)) {
      r.eq_tentativas = 1;
      if (await buscarEq(fone, r, [r.prefixo, r.equipamento].filter(Boolean).join(" "))) return true;
      if (r.prefixo && r.equipamento && (await buscarEq(fone, r, r.prefixo))) return true;
    }
    // não citou máquina: primeiro pergunta se é para uma máquina ou insumo da manutenção
    if (!r.destino_ok && !r.prefixo && !r.equipamento) { await perguntarDestino(fone, r); return true; }
    await pedirEq(fone, r);
    return true;
  }
  // 1b) com a máquina vinculada: compra de peças ou de serviço? (17/12/2026)
  if (!r.natureza) { await perguntarNatureza(fone, r); return true; }
  // 2) plaqueta (uma vez por equipamento)
  if (!r.plaqueta) {
    const ja = r.eq ? await plaquetaJa(r.eq.patrimonio) : null;
    if (ja) { r.plaqueta = "ja"; r.plaqueta_em = new Date(ja).toISOString(); }
    else {
      r.esperando = "plaqueta";
      await gravarRascunho(fone, r);
      await botoes(fone, `📷 Manda uma foto da *plaqueta de identificação* da ${r.eq ? r.eq.patrimonio : "máquina"} (a chapinha com o modelo e o número de série). Com ela o fornecedor acha a peça certa${r.eq ? " e eu não peço de novo nas próximas" : ""}.`,
        [{ id: "plq:sem", titulo: "Não consigo agora" }]);
      return true;
    }
  }
  // 3) horímetro / hodômetro
  if (!r.leitura && !r.leitura_sem) {
    const u = principal(r);
    r.esperando = r.leitura_lida ? "leitura_conf" : "leitura";
    await gravarRascunho(fone, r);
    if (r.leitura_lida) {
      await botoes(fone, `Li *${numero(r.leitura_lida, u)}*. Está certo?`, [{ id: "lt:ok", titulo: "✅ Está certo" }, { id: "lt:fix", titulo: "✏️ Corrigir" }]);
      return true;
    }
    await botoes(fone, `Agora o ${medidorNome(u)}${segundo(r) ? ` e o ${medidorNome(segundo(r)!)}` : ""}: manda a foto do painel ou escreve o número.`, [{ id: "lt:sem", titulo: "Não tenho como" }]);
    return true;
  }
  const u2 = segundo(r);
  if (u2 && !r.leitura2 && !r.leitura2_sem) {
    r.esperando = r.leitura2_lida ? "leitura2_conf" : "leitura2";
    await gravarRascunho(fone, r);
    if (r.leitura2_lida) {
      await botoes(fone, `E o ${medidorNome(u2)}: li *${numero(r.leitura2_lida, u2)}*. Está certo?`, [{ id: "lt2:ok", titulo: "✅ Está certo" }, { id: "lt2:fix", titulo: "✏️ Corrigir" }]);
      return true;
    }
    await botoes(fone, `Agora o ${medidorNome(u2)}: foto do painel ou o número.`, [{ id: "lt2:sem", titulo: "Não tenho como" }]);
    return true;
  }
  // 4) cada item (serviço não tem código de peça, foto da peça nem cadastro de peça: o comprador cota o serviço)
  if (r.natureza === "servico") {
    for (const it of r.itens) { it.pronto = true; it.buscado = true; it.sem_codigo = it.sem_codigo ?? !it.codigo; it.sem_foto = it.sem_foto ?? !it.foto_ok; }
    r.cur = undefined;
    return false;
  }
  for (let i = 0; i < r.itens.length; i++) {
    const it = r.itens[i];
    if (it.pronto) continue;
    r.cur = i;
    const nome = `*${r.itens.length > 1 ? `Item ${i + 1}/${r.itens.length}: ` : ""}${it.descricao}*`;
    if (it.candidato) {
      r.esperando = null;
      await gravarRascunho(fone, r);
      await botoes(fone, `${nome}\n${achadoTexto(it)}`,
        [{ id: `pr:ok:${i}`, titulo: "✅ É essa" }, { id: `pr:nao:${i}`, titulo: "Não é" }]);
      return true;
    }
    if (!it.codigo && !it.sem_codigo) {
      r.esperando = "peca_codigo";
      await gravarRascunho(fone, r);
      await botoes(fone, `${nome}\nTem o *código da peça*? Escreve, ou manda foto da etiqueta, da caixa ou da peça velha que eu leio.`, [{ id: `pc:semcod:${i}`, titulo: "Não tenho o código" }]);
      return true;
    }
    if (!it.foto_ok && !it.sem_foto) {
      r.esperando = "peca_foto";
      await gravarRascunho(fone, r);
      await botoes(fone, `${nome}\nManda a *foto da peça* (a velha, a quebrada ou a do catálogo).`, [{ id: `pc:semfoto:${i}`, titulo: "Não tenho foto" }]);
      return true;
    }
    if (it.pergunta) {
      r.esperando = "peca_spec";
      await gravarRascunho(fone, r);
      await texto(fone, `${nome}\n${it.pergunta}`);
      return true;
    }
    if ((it.perguntas ?? 0) < MAX_PERGUNTAS && !it.final && !it.desconhece && !(it.produto && it.codigo)) {
      const x = await especificar(r, it);
      aplicarEspecificada(it, x);
      const p = (x?.pergunta || "").trim();
      if (p && !semNada(it)) {
        it.perguntas = (it.perguntas ?? 0) + 1;
        it.pergunta = p.slice(0, 300);
        r.esperando = "peca_spec";
        await gravarRascunho(fone, r);
        await texto(fone, `${nome}\n${it.pergunta}`);
        return true;
      }
      if (!semNada(it)) it.perguntas = MAX_PERGUNTAS;
      it.final = true;
    } else if (it.spec && !it.final && !(it.produto && it.codigo)) {
      // a última resposta chegou depois da última leitura da IA: relê tudo, sem perguntar (04/12/2026: saía "ELÉTRICA" com a
      // resposta "MANUAL")
      aplicarEspecificada(it, await especificar(r, it, true));
      it.final = true;
    }
    if (semNada(it)) {
      // 04/12/2026: o "Não tenho" deixa de ser saída quando falta tudo. Fica no rascunho até vir a foto ou o nome da peça
      it.insistiu = (it.insistiu ?? 0) + 1;
      r.esperando = "peca_foto";
      await gravarRascunho(fone, r);
      await texto(fone, it.insistiu === 1
        ? `${nome}\nSó com isso o Compras não consegue saber qual peça é, e sem código nem foto eu não consigo achar. Preciso de *uma foto da peça* (ou da etiqueta, da caixa ou do lugar onde ela fica na máquina).\nSe não tiver como fotografar, me escreve *qual peça é e onde fica* (ex.: "filtro de óleo do motor", "correia do alternador").`
        : `${nome}\nAinda não deu para saber qual peça é. Manda uma foto ou escreve o nome da peça e onde ela fica na máquina. Sem isso a requisição fica guardada aqui, sem ir para o Compras.`);
      return true;
    }
    if (!it.buscado) {
      it.buscado = true;
      const b = await csa.prodBuscar(r.empresa || EMPRESA_CATALOGO, it.codigo || "", [it.padrao || it.descricao, it.marca].filter(Boolean).join(" "), 5, it.descricao);
      const lista = b.ok ? b.dados.produtos : [];
      const porCodigo = lista.filter((p) => p.por === "codigo");
      if (b.ok && b.dados.similares) it.similares = b.dados.similares.slice(0, 300);
      if (porCodigo.length >= 1) {
        // pelo código dito ou por um similar dele (tabela de conversão); mais de um cadastro: o primeiro e os outros vão como duplicados
        const p = porCodigo[0];
        it.candidato = { codigo: p.codigo, descricao: p.descricao, unidade: p.unidade, via: p.equivalente ? p.via : undefined };
        if (p.similares && !it.similares) it.similares = p.similares.slice(0, 300);
        if (porCodigo.length > 1) it.duplicados = porCodigo.slice(1).map((x) => x.codigo);
        r.esperando = null;
        await gravarRascunho(fone, r);
        await botoes(fone, `${nome}\n${achadoTexto(it)}`,
          [{ id: `pr:ok:${i}`, titulo: "✅ É essa" }, { id: `pr:nao:${i}`, titulo: "Não é" }]);
        return true;
      }
      // 04/12/2026: sem código, mas um cadastro com quase todas as palavras: pergunta se é ele (antes ia "sem produto")
      const forte = lista.find((p) => p.por === "texto" && p.nota >= 85);
      if (forte) {
        it.candidato = { codigo: forte.codigo, descricao: forte.descricao, unidade: forte.unidade };
        r.esperando = null;
        await gravarRascunho(fone, r);
        await botoes(fone, `${nome}\n${achadoTexto(it)}`,
          [{ id: `pr:ok:${i}`, titulo: "✅ É essa" }, { id: `pr:nao:${i}`, titulo: "Não é" }]);
        return true;
      }
      it.sugestoes = lista.filter((p) => p.por === "texto").slice(0, 3).map((p) => ({ codigo: p.codigo, descricao: p.descricao }));
    }
    it.pronto = true;
  }
  r.cur = undefined;
  if (r.esperando && ["eq", "eq_livre", "plaqueta", "leitura", "leitura_conf", "leitura2", "leitura2_conf", "peca_codigo", "peca_foto", "peca_spec"].includes(r.esperando)) r.esperando = null;
  return false;
}

// ---------------------------------------------------------------- respostas

/** Texto da pessoa numa pergunta da peça. true = tratado. */
export async function textoPeca(fone: string, r: Rascunho, msg: string, seguir: Seguir): Promise<boolean> {
  const e = r.esperando;
  if (e === "eq") {
    r.eq_tentativas = (r.eq_tentativas ?? 0) + 1;
    if (await buscarEq(fone, r, msg)) return true;
    if (r.eq_tentativas >= 3) {
      r.esperando = "eq_livre";
      await gravarRascunho(fone, r);
      await botoes(fone, `Não achei "${um(msg, 30)}" no cadastro. Me descreve a máquina (tipo, marca e modelo) que eu sigo assim; a foto da plaqueta vai ser importante.`, [{ id: "eq:sel:volta", titulo: "Tentar de novo" }]);
      return true;
    }
    await pedirEq(fone, r, `Não achei "${um(msg, 30)}" no cadastro. `);
    return true;
  }
  if (e === "eq_livre") {
    r.eq_livre = msg.slice(0, 160);
    r.equipamento = r.eq_livre;
    r.esperando = null;
    await gravarRascunho(fone, r);
    await seguir();
    return true;
  }
  if (e === "plaqueta") {
    // escreveu em vez de mandar a foto: anota o que disse da plaqueta (série, modelo) e segue
    r.eq_lido = { ...(r.eq_lido ?? {}), escrito: msg.slice(0, 200) };
    r.plaqueta = "sem";
    r.esperando = null;
    await gravarRascunho(fone, r);
    await seguir();
    return true;
  }
  if (e === "leitura2" || e === "leitura2_conf") {
    const n = lerNumero(msg);
    const u2 = segundo(r) ?? "km";
    if (!n) { await texto(fone, `Não entendi o número. Escreve só o que aparece no ${medidorNome(u2)} (ex.: 154321).`); return true; }
    r.leitura2 = { valor: n.valor, unidade: u2 };
    r.leitura2_lida = undefined;
    r.esperando = null;
    await gravarRascunho(fone, r);
    await seguir();
    return true;
  }
  if (e === "leitura" || e === "leitura_conf") {
    const n = lerNumero(msg);
    if (!n) {
      await texto(fone, `Não entendi o número. Escreve só o que aparece no ${medidorNome(principal(r))} (ex.: 5432).`);
      return true;
    }
    // escreveu o número do outro medidor (ex.: "154321 km" quando a pergunta era o horímetro): guarda no lugar certo e pergunta o que falta
    if (n.unidade && n.unidade !== principal(r) && n.unidade === segundo(r)) {
      r.leitura2 = { valor: n.valor, unidade: n.unidade };
      await gravarRascunho(fone, r);
      await seguir();
      return true;
    }
    r.leitura = { valor: n.valor, unidade: principal(r) };
    r.leitura_lida = undefined;
    r.esperando = null;
    await gravarRascunho(fone, r);
    await seguir();
    return true;
  }
  const it = r.cur !== undefined ? r.itens[r.cur] : undefined;
  if (!it) return false;
  if (e === "peca_codigo") {
    if (pareceCodigo(msg)) { it.codigo = msg.trim().toUpperCase().slice(0, 60); }
    else if (/n[aã]o\s*(tenho|sei|tem)|sem c[oó]d/i.test(msg) || naoSabe(msg)) { it.sem_codigo = true; }
    else { it.spec = [it.spec, msg.slice(0, 300)].filter(Boolean).join("; "); it.sem_codigo = true; }
    r.esperando = null;
    await gravarRascunho(fone, r);
    await seguir();
    return true;
  }
  if (e === "peca_foto") {
    if (naoSabe(msg)) {
      // 17/12/2026: não tem foto nem como descrever: segue sem insistir
      Object.assign(it, { desconhece: true, sem_foto: true, perguntas: MAX_PERGUNTAS });
      r.esperando = null;
      await gravarRascunho(fone, r);
      await seguir();
      return true;
    }
    // escreveu em vez de mandar foto: vale como especificação; a foto continua faltando (pergunta de novo, com o botão)
    it.spec = [it.spec, msg.slice(0, 300)].filter(Boolean).join("; ");
    // peça vaga: a IA relê com o que ele escreveu (pode ter dito qual peça é)
    if (it.vaga) { it.final = false; it.buscado = false; }
    await gravarRascunho(fone, r);
    await seguir();
    return true;
  }
  if (e === "peca_spec") {
    it.spec = [it.spec, `${it.pergunta ? it.pergunta.replace(/\?+\s*$/, "") + ": " : ""}${msg.slice(0, 300)}`].filter(Boolean).join("; ");
    it.pergunta = undefined;
    // não sabe: não pergunta mais nada deste item (segue para o Compras com o que tem)
    if (naoSabe(msg)) { it.desconhece = true; it.perguntas = MAX_PERGUNTAS; }
    // 04/12/2026: código só com números ("código fabricante 4798987") também vale, quando a pessoa fala em código
    const c = msg.trim().split(/\s+/).map((w) => w.replace(/[.,;:]+$/, "")).find((w) => /\d/.test(w) && w.replace(/\D/g, "").length >= 4 && (/[a-z]/i.test(w) || /c[oó]d/i.test(msg)) && w.length >= 5);
    if (!it.codigo && c && /c[oó]d/i.test(msg)) { it.codigo = c.toUpperCase(); it.buscado = false; }
    r.esperando = null;
    await gravarRascunho(fone, r);
    await seguir();
    return true;
  }
  return false;
}

/** Botões da peça. true = tratado. */
export async function botaoPeca(fone: string, r: Rascunho, id: string, seguir: Seguir): Promise<boolean> {
  if (id === "tp:peca" || id === "tp:material") {
    r.tipo = id === "tp:peca" ? "peca" : "material";
    r.esperando = "itens";
    await gravarRascunho(fone, r);
    await texto(fone, r.tipo === "peca"
      ? "Me fala a peça e a quantidade (e a máquina, se já souber). Pode ser áudio. Ex.: \"2 filtro de óleo pra VA-06\"."
      : "Manda aí: material e quantidade, um por linha. Pode ser áudio, e foto ajuda.");
    return true;
  }
  let m = /^eq:sel:(\d+|volta)$/.exec(id);
  if (m) {
    if (m[1] === "volta") { r.eq_tentativas = 1; await pedirEq(fone, r); return true; }
    const e = (r.eq_opcoes ?? []).find((x) => x.id === Number(m![1]));
    if (!e) { await pedirEq(fone, r); return true; }
    escolherEq(r, e);
    r.esperando = null;
    await gravarRascunho(fone, r);
    await seguir();
    return true;
  }
  if (id === "eq:outro") { r.eq_opcoes = undefined; await pedirEq(fone, r); return true; }
  if (id === "eq:naocad") {
    r.eq_opcoes = undefined;
    r.esperando = "eq_livre";
    await gravarRascunho(fone, r);
    await texto(fone, "Sem problema. Me descreve a máquina: tipo, marca e modelo (ex.: \"rolo compactador Dynapac CA250\"). Vou te pedir a foto da plaqueta, que é o que identifica ela.");
    return true;
  }
  if (id === "plq:sem") { r.plaqueta = "sem"; r.esperando = null; await gravarRascunho(fone, r); await seguir(); return true; }
  if (id === "lt:ok" && r.leitura_lida) { r.leitura = { valor: r.leitura_lida, unidade: principal(r) }; r.leitura_lida = undefined; r.esperando = null; await gravarRascunho(fone, r); await seguir(); return true; }
  if (id === "lt:fix") { r.leitura_lida = undefined; r.esperando = "leitura"; await gravarRascunho(fone, r); await texto(fone, "Escreve o número certo que aparece no painel."); return true; }
  if (id === "lt2:ok" && r.leitura2_lida) { r.leitura2 = { valor: r.leitura2_lida, unidade: segundo(r) ?? "km" }; r.leitura2_lida = undefined; r.esperando = null; await gravarRascunho(fone, r); await seguir(); return true; }
  if (id === "lt2:fix") { r.leitura2_lida = undefined; r.esperando = "leitura2"; await gravarRascunho(fone, r); await texto(fone, `Escreve o número certo do ${medidorNome(segundo(r) ?? "km")}.`); return true; }
  if (id === "lt2:sem") { r.leitura2_sem = true; r.esperando = null; await gravarRascunho(fone, r); await seguir(); return true; }
  if (id === "lt:sem") { r.leitura_sem = true; r.esperando = null; await gravarRascunho(fone, r); await seguir(); return true; }
  m = /^(pc:semcod|pc:semfoto|pr:ok|pr:nao):(\d+)$/.exec(id);
  if (m) {
    const it = r.itens[Number(m[2])];
    if (!it) { await seguir(); return true; }
    if (m[1] === "pc:semcod") it.sem_codigo = true;
    if (m[1] === "pc:semfoto") it.sem_foto = true;
    if (m[1] === "pr:ok" && it.candidato) { it.produto = it.candidato; it.candidato = undefined; it.pronto = true; }
    if (m[1] === "pr:nao" && it.candidato) { it.sugestoes = [{ codigo: it.candidato.codigo, descricao: it.candidato.descricao }]; it.candidato = undefined; it.pronto = true; }
    r.esperando = null;
    await gravarRascunho(fone, r);
    await seguir();
    return true;
  }
  return false;
}

/** Em que pergunta da peça a foto que chegou se encaixa (null = foto de referência comum). */
export function faseDaFoto(r: Rascunho): { fase: "plaqueta" | "horimetro" | "peca"; item?: number } | null {
  if (r.tipo !== "peca") return null;
  if (r.esperando === "plaqueta") return { fase: "plaqueta" };
  if (r.esperando === "leitura" || r.esperando === "leitura_conf" || r.esperando === "leitura2" || r.esperando === "leitura2_conf") return { fase: "horimetro" };
  if ((r.esperando === "peca_codigo" || r.esperando === "peca_foto" || r.esperando === "peca_spec") && r.cur !== undefined) return { fase: "peca", item: r.cur };
  return null;
}

/** Foto que chegou numa pergunta da peça (já guardada como evidência). */
export async function fotoPeca(fone: string, r: Rascunho, ev: number, f: { fase: "plaqueta" | "horimetro" | "peca"; item?: number }, seguir: Seguir): Promise<void> {
  await query("UPDATE public.exec_evidencias SET fase=$2, item_ordem=$3 WHERE id=$1", [ev, f.fase, f.item !== undefined ? f.item + 1 : null]);
  if (f.fase === "plaqueta") {
    r.plaqueta = "ok";
    r.esperando = null;
    const d = await lerFoto("plaqueta", ev, r.eq ? `Equipamento: ${r.eq.descricao}` : `Equipamento: ${r.eq_livre ?? ""}`);
    if (d) r.eq_lido = { ...(r.eq_lido ?? {}), ...d };
    await gravarRascunho(fone, r);
    const serie = typeof d?.numero_serie === "string" && d.numero_serie ? ` Série ${d.numero_serie}.` : "";
    await texto(fone, `Plaqueta recebida ✓${serie}`);
    return void (await seguir());
  }
  if (f.fase === "horimetro") {
    const doSegundo = r.esperando === "leitura2" || r.esperando === "leitura2_conf";
    const u = doSegundo ? (segundo(r) ?? "km") : principal(r);
    const d = await lerFoto("horimetro", ev, `Medidor esperado: ${u === "km" ? "hodômetro em km" : "horímetro em horas"}`);
    const v = valorLido(d, u);
    if (doSegundo) {
      if (v) { r.leitura2_lida = v; r.esperando = "leitura2_conf"; await gravarRascunho(fone, r);
        return void (await botoes(fone, `Li *${numero(v, u)}*. Está certo?`, [{ id: "lt2:ok", titulo: "✅ Está certo" }, { id: "lt2:fix", titulo: "✏️ Corrigir" }])); }
      r.esperando = "leitura2"; await gravarRascunho(fone, r);
      return void (await botoes(fone, "Guardei a foto, mas não consegui ler o número. Escreve pra mim o que aparece.", [{ id: "lt2:sem", titulo: "Não tenho como" }]));
    }
    // a mesma foto do painel pode trazer o segundo medidor (horas e km): fica para confirmar depois
    const u2 = segundo(r);
    if (u2 && valorLido(d, u2)) r.leitura2_lida = valorLido(d, u2);
    if (v) {
      r.leitura_lida = v;
      r.esperando = "leitura_conf";
      await gravarRascunho(fone, r);
      const ant = r.eq ? await ultimaLeitura(r.eq.patrimonio) : null;
      const aviso = ant && ant.leitura > v ? `\n⚠️ A última registrada foi ${numero(ant.leitura, ant.unidade)} em ${dataCurta(ant.criado_em)}, maior que esta.` : "";
      return void (await botoes(fone, `Li *${numero(v, u)}*. Está certo?${aviso}`, [{ id: "lt:ok", titulo: "✅ Está certo" }, { id: "lt:fix", titulo: "✏️ Corrigir" }]));
    }
    r.esperando = "leitura";
    await gravarRascunho(fone, r);
    return void (await botoes(fone, "Guardei a foto, mas não consegui ler o número. Escreve pra mim o que aparece no painel.", [{ id: "lt:sem", titulo: "Não tenho como" }]));
  }
  // peça: a foto vale como foto da peça; se ainda falta o código, tenta ler
  const it = f.item !== undefined ? r.itens[f.item] : undefined;
  if (!it) return void (await seguir());
  it.foto_ok = true;
  if (it.vaga) it.final = false; // a foto da peça vaga: a IA relê (e pode fazer a pergunta técnica)
  if (!it.codigo && !it.sem_codigo) {
    const d = await lerFoto("peca", ev, `Peça: ${it.descricao}`);
    const cod = typeof d?.codigo === "string" ? d.codigo.trim().toUpperCase().slice(0, 60) : "";
    if (cod) {
      it.codigo = cod;
      if (typeof d?.marca === "string" && d.marca && !it.marca) it.marca = d.marca.slice(0, 60);
      r.esperando = null;
      await gravarRascunho(fone, r);
      await texto(fone, `Li o código *${cod}*${it.marca ? ` (${it.marca})` : ""} ✓`);
      return void (await seguir());
    }
    if (r.esperando === "peca_codigo") {
      await gravarRascunho(fone, r);
      return void (await botoes(fone, "Foto guardada ✓ Não achei código nela. Se tiver o código, escreve; se não, toca no botão.", [{ id: `pc:semcod:${f.item}`, titulo: "Não tenho o código" }]));
    }
  }
  if (r.esperando === "peca_spec") { await gravarRascunho(fone, r); return void (await texto(fone, "Foto guardada ✓")); }
  r.esperando = null;
  await gravarRascunho(fone, r);
  await seguir();
}

// ---------------------------------------------------------------- resumo e envio

export function resumoPeca(r: Rascunho): string[] {
  const l: string[] = [];
  if (r.eq) {
    l.push(`Máquina: ${eqNome(r.eq)}`);
    const d = [r.eq.chassi && `série/chassi ${r.eq.chassi}`, r.eq.placa && `placa ${r.eq.placa}`].filter(Boolean);
    if (d.length) l.push(d.join(" · "));
  } else if (r.eq_livre) l.push(`Máquina: ${r.eq_livre} (fora do cadastro)`);
  l.push(`Plaqueta: ${r.plaqueta === "ok" ? "foto ✓" : r.plaqueta === "ja" ? `já temos (${dataCurta(new Date(r.plaqueta_em!))})` : "sem foto"}`
    + ` · ${r.leitura ? numero(r.leitura.valor, r.leitura.unidade) : `${medidorNome(principal(r))}: sem leitura`}`
    + (segundo(r) ? ` · ${r.leitura2 ? numero(r.leitura2.valor, r.leitura2.unidade) : `${medidorNome(segundo(r)!)}: sem leitura`}` : ""));
  return l;
}

export function itemTexto(it: Item): string {
  const q = Number.isInteger(it.qtde) ? String(it.qtde) : it.qtde.toLocaleString("pt-BR");
  const partes = [`${q}${it.unidade ? " " + it.unidade : ""} ${it.descricao}`];
  if (it.codigo) partes.push(`cód. ${it.codigo}`);
  if (it.marca) partes.push(it.marca);
  // os atributos limpos pela IA (sem o diálogo); sem eles, as respostas como vieram
  const spec = it.atributos !== undefined ? it.atributos : it.spec;
  if (spec) partes.push(um(spec, 120));
  if (it.produto) partes.push("✓ no cadastro do Omie");
  if (it.sem_foto) partes.push("sem foto");
  return "• " + partes.join(" · ");
}

const PESQUISADOR = `Você é comprador técnico de peças do Grupo Inframais (terraplenagem, pavimentação, caminhões). Uma peça pedida não existe
no cadastro do Omie e vai ser cadastrada. Pesquise SEM LIMITE de fontes: busque e ABRA as páginas (web_fetch) de catálogos oficiais do
fabricante, catálogos e lojas de distribuidores, tabelas de conversão de marcas paralelas, fóruns de mecânica e a tabela NCM/TIPI, até ter
certeza. Cruze as fontes: o código original é confiável quando aparece para a mesma peça e a mesma máquina/motor em mais de uma fonte,
ou no catálogo oficial. Código de conversão (marca paralela) vale quando o catálogo ou a tabela de conversão da própria marca paralela, ou
um distribuidor, liga esse código ao código original: procure ativamente (ex.: "<código original> equivalente", "<código original> similar").
Use também o "cadastro_omie" que vem na pergunta (itens que JÁ existem no Omie, parecidos com a peça): é a referência do padrão de nome e
do NCM que a empresa usa em peças parecidas, e mostra se a peça já está cadastrada com outro nome ou pelo código de conversão.
Regras do cadastro (da fiscal): nome GENÉRICO (função, tipo, características, lado, material), nunca a marca, o modelo ou a montadora
da máquina; depois vêm o código original e os de conversão; o NCM depende do material (aço, plástico, borracha).
Responda SÓ com um JSON, sem texto em volta:
{"codigo": "part number ORIGINAL com a pontuação do fabricante, ou vazio",
 "descricao": "nome GENÉRICO da peça em MAIÚSCULAS, curto (ex.: TAMPA DO TANQUE DE COMBUSTÍVEL COM CHAVE, LADO DIREITO)",
 "similares": [{"marca": "marca paralela (ex.: FLEETGUARD, MANN, DONALDSON)", "codigo": "código de conversão"}] (até 3, os mais usados),
 "ncm": "0000.00.00, ou vazio", "ncm_motivo": "poucas palavras (material e posição)",
 "existente": "código do item do cadastro_omie que é EXATAMENTE esta peça (mesmo código original ou de conversão), ou vazio",
 "confianca": "alta" (fontes confirmam a peça E a máquina/motor) | "media" | "baixa", "fonte": "url principal",
 "nota": "uma frase: o que achou e em que fontes"}
Nunca invente código, NCM nem item existente. Sem certeza, confianca "baixa".`;

/**
 * Antes de mandar ao Compras (04/12/2026, sem perguntar nada à pessoa): peça sem produto do cadastro e sem código, ou com o código que a IA
 * acha que é de outra peça, tem o código pesquisado na internet. Achou com confiança alta: troca pelo código certo (a CSA liga ao produto
 * do cadastro ou cadastra no padrão). Senão: marca para a fila da fiscal (Alenicia), com a nota do que foi achado.
 */
/** Algum item vai para a pesquisa na internet (sem produto do cadastro e sem código, ou com código duvidoso). */
export const precisaPesquisa = (r: Rascunho) => r.natureza !== "servico" && r.itens.some((it) => !it.produto && !it.pesquisa?.similares?.length);

export async function pesquisarCodigos(r: Rascunho): Promise<void> {
  const eq = r.eq ? { prefixo: r.eq.patrimonio, equipamento: r.eq.descricao, ano: r.eq.ano, serie: r.eq.chassi, plaqueta: r.eq_lido }
    : { equipamento: r.eq_livre, plaqueta: r.eq_lido };
  // 09/12/2026: os itens são pesquisados ao mesmo tempo (a pesquisa é longa e a requisição espera por ela)
  const pesquisarItem = async (it: Item): Promise<void> => {
    // o cadastro do Omie como referência: pelo nome e pelo código informado (padrão de nome, NCM usado e se a peça já existe)
    const ref = await csa.prodBuscar(r.empresa || EMPRESA_CATALOGO, it.codigo ?? "", it.padrao || it.descricao, 10, it.descricao).catch(() => null);
    const cadastro = ref?.ok ? ref.dados.produtos.map((x) => ({ codigo: x.codigo, descricao: x.descricao, ncm: x.ncm, familia: x.familia })) : [];
    const pergunta = JSON.stringify({ maquina: eq, peca: { descricao: it.padrao || it.descricao, marca: it.marca, atributos: it.atributos ?? it.spec,
      codigo_informado: it.codigo, alerta: it.codigo_alerta }, cadastro_omie: cadastro });
    const txt = await pesquisarNaWeb(PESQUISADOR, pergunta, 150000).catch(() => null);
    const j = txt ? (() => { try { return JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1)); } catch { return null; } })() : null;
    it.pesquisa = j ? { codigo: String(j.codigo ?? "").trim(), descricao: String(j.descricao ?? "").trim(), confianca: String(j.confianca ?? ""),
      fonte: String(j.fonte ?? "").slice(0, 200), nota: String(j.nota ?? "").slice(0, 240),
      // 09/12/2026: códigos de conversão de marcas paralelas (vão em campo próprio e no fim da descrição do cadastro, sem a marca)
      similares: (Array.isArray(j.similares) ? j.similares : []).map((x: { marca?: unknown; codigo?: unknown }) => ({ marca: String(x?.marca ?? "").trim().toUpperCase().slice(0, 30), codigo: String(x?.codigo ?? "").trim().toUpperCase().slice(0, 40) }))
        .filter((x: { codigo: string }) => pareceCodigo(x.codigo)).slice(0, 3) } : { confianca: "falhou" };
    // 09/12/2026: o NCM achado na pesquisa vale quando a IA não tinha um (a fiscal confere na fila ou no cadastro automático)
    const ncmWeb = String(j?.ncm ?? "").replace(/\D/g, "");
    if (!it.ncm && ncmWeb.length === 8) { it.ncm = `${ncmWeb.slice(0, 4)}.${ncmWeb.slice(4, 6)}.${ncmWeb.slice(6)}`; it.ncm_motivo = ("pesquisa: " + String(j?.ncm_motivo ?? "")).slice(0, 200); }
    // a peça já existe no cadastro (mesmo código original/de conversão): com confiança alta usa o produto existente e não cadastra outro
    const ex = String(j?.existente ?? "").trim().toUpperCase();
    const achado = ex && ref?.ok ? ref.dados.produtos.find((x) => x.codigo.toUpperCase() === ex) : undefined;
    if (achado && it.pesquisa.confianca === "alta") { it.produto = achado; it.pesquisa.nota = `já cadastrado: ${achado.codigo} · ${it.pesquisa.nota ?? ""}`.slice(0, 240); return; }
    if (achado) it.pesquisa.nota = `possível já cadastrado: ${achado.codigo} ${achado.descricao} · ${it.pesquisa.nota ?? ""}`.slice(0, 240);
    const p = it.pesquisa;
    // confiança média vale quando o código achado já está no cadastro do Omie como a mesma peça (ex.: 479-8989 = FLT-00221 FILTRO DE AR PRIMÁRIO)
    let confirmado = p.confianca === "alta";
    if (!confirmado && p.confianca === "media" && p.codigo && pareceCodigo(p.codigo)) {
      const b = await csa.prodBuscar(r.empresa || EMPRESA_CATALOGO, p.codigo, "", 3).catch(() => null);
      const nome = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().split(/\W+/)[0];
      confirmado = !!b?.ok && b.dados.produtos.some((x) => x.por === "codigo" && nome(x.descricao) === nome(it.padrao || it.descricao));
    }
    p.confirmado = confirmado && !!p.codigo && pareceCodigo(p.codigo);
    if (p.confirmado && p.codigo) {
      if (it.codigo && it.codigo.replace(/\W/g, "") !== p.codigo.replace(/\W/g, "")) it.codigo_informado = it.codigo;
      it.codigo = p.codigo.toUpperCase();
      it.codigo_alerta = undefined;
      it.sugestoes = undefined;
    } else if (it.codigo_alerta || !it.codigo) {
      it.revisar = [it.codigo_alerta, p.nota, p.codigo && `código provável: ${p.codigo} (confiança ${p.confianca})`].filter(Boolean).join(" · ").slice(0, 400)
        || "sem código da peça e a pesquisa na internet não achou com segurança";
    }
  };
  await Promise.all(r.itens.map(async (it) => {
    if (it.produto) return;
    if (!it.pesquisa && (!it.codigo || it.codigo_alerta)) await pesquisarItem(it);
    if (!it.produto) await buscarConversoes(r, eq, it);
  }));
}

const CONVERSOR = `Você é comprador técnico de peças do Grupo Inframais. Ache os CÓDIGOS DE CONVERSÃO (equivalentes de marcas paralelas) do código
original de uma peça. Pesquise sem limite e ABRA as páginas (web_fetch): tabelas de equivalência (spareto, autodoc, oscaro, catálogos online
das marcas paralelas como FEBI, SAMPA, FLEETGUARD, MANN, DONALDSON, TECFIL, WEGA, etc.), distribuidores e lojas brasileiras (Mercado Livre,
Peres Diesel, Davoli...). Busque pelo código original com e sem espaços/pontos (ex.: "A0004707105", "A 000 470 71 05", "0004707105")
e com "equivalente", "similar", "referência cruzada", "cross reference".
Só vale a conversão que a fonte liga a ESTE código original (não a outro código parecido). Para cada uma, liste as URLs que a confirmam.
Responda SÓ com um JSON: {"conversoes": [{"marca": "MARCA PARALELA", "codigo": "código com a pontuação da marca", "oficial": true se a fonte
é o catálogo da própria marca paralela, "fontes": ["url", ...]}], "nota": "uma frase"}. Ordene da mais confirmada para a menos. Nunca invente.`;

/**
 * Códigos de conversão do código original (09/12/2026, regra da fiscal: NOME - ORIGINAL - CONVERSÃO 1 - CONVERSÃO 2). Pesquisa própria,
 * depois de saber o código; vale a conversão confirmada em 2 fontes ou no catálogo da própria marca paralela (até 3).
 */
async function buscarConversoes(r: Rascunho, eq: unknown, it: Item): Promise<void> {
  const cod = it.codigo || it.pesquisa?.codigo || "";
  if (!cod || !pareceCodigo(cod)) return;
  const txt = await pesquisarNaWeb(CONVERSOR, JSON.stringify({ codigo_original: cod, peca: it.pesquisa?.descricao || it.padrao || it.descricao, maquina: eq }), 90000).catch(() => null);
  const j = txt ? (() => { try { return JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1)); } catch { return null; } })() : null;
  const chave = (x: string) => x.replace(/\W/g, "").toUpperCase();
  const lista = (Array.isArray(j?.conversoes) ? j.conversoes : []) as { marca?: unknown; codigo?: unknown; oficial?: unknown; fontes?: unknown }[];
  const boas = lista.map((x) => ({ marca: String(x?.marca ?? "").trim().toUpperCase().slice(0, 30), codigo: String(x?.codigo ?? "").trim().toUpperCase().slice(0, 40),
    n: new Set((Array.isArray(x?.fontes) ? x.fontes : []).map((u) => { try { return new URL(String(u)).hostname.replace(/^www\./, ""); } catch { return ""; } }).filter(Boolean)).size,
    oficial: x?.oficial === true }))
    .filter((x) => pareceCodigo(x.codigo) && chave(x.codigo) !== chave(cod) && (x.n >= 2 || (x.oficial && x.n >= 1)));
  if (!boas.length) return;
  const ja = new Set([...(it.pesquisa?.similares ?? []), ...(it.similares ?? "").split(/[,;]+/).map((x) => ({ marca: "", codigo: x.trim().split(/\s+/).pop() ?? "" }))].map((x) => chave(x.codigo)));
  const novas = boas.filter((x) => !ja.has(chave(x.codigo))).map(({ marca, codigo }) => ({ marca, codigo }));
  it.pesquisa ??= { confianca: it.codigo ? "informado" : "" , confirmado: !!it.codigo };
  if (it.codigo && !it.pesquisa.codigo) it.pesquisa.confirmado = true; // código dito pela pessoa (ou do cadastro): as conversões vão direto
  it.pesquisa.similares = [...(it.pesquisa.similares ?? []), ...novas].slice(0, 3);
}

const simTexto = (l?: { marca: string; codigo: string }[]) => (l ?? []).map((x) => `${x.marca} ${x.codigo}`.trim()).join(", ");

/** Similares do cadastro (tabela de conversão) mais os da pesquisa confirmada, sem repetir código. */
function similaresEnvio(it: Item): string {
  const base = it.similares ?? "";
  if (!it.pesquisa?.confirmado || !it.pesquisa.similares?.length) return base;
  const tem = new Set(base.split(/[,;]+/).map((x) => x.trim().split(/\s+/).pop()?.replace(/\W/g, "") ?? "").filter(Boolean));
  const novos = it.pesquisa.similares.filter((x) => !tem.has(x.codigo.replace(/\W/g, "")) && x.codigo.replace(/\W/g, "") !== (it.codigo ?? "").replace(/\W/g, ""));
  return [base, simTexto(novos)].filter(Boolean).join(", ").slice(0, 300);
}

/** Campos da peça para a CSA abrir a requisição no Omie. */
export function dadosEnvio(r: Rascunho): Record<string, unknown> {
  const eq = r.eq
    ? { patrimonio: r.eq.patrimonio, descricao: r.eq.descricao, ano: r.eq.ano || (r.eq_lido?.ano as string) || "", chassi: r.eq.chassi || (r.eq_lido?.numero_serie as string) || "", placa: r.eq.placa }
    : { patrimonio: "", descricao: [r.eq_livre, r.eq_lido?.fabricante, r.eq_lido?.modelo].filter(Boolean).join(" "), ano: (r.eq_lido?.ano as string) || "", chassi: (r.eq_lido?.numero_serie as string) || "", placa: "" };
  const motor = typeof r.eq_lido?.motor === "string" && r.eq_lido.motor ? `MOTOR: ${r.eq_lido.motor}` : "";
  return {
    equip: eq,
    leitura: r.leitura ?? null,
    leitura2: r.leitura2 ?? null,
    itens: r.itens.map((it) => ({
      descricao: it.padrao || it.descricao, pedido_como: it.descricao, qtde: it.qtde, unidade: it.unidade ?? "", codigo_peca: it.codigo ?? "", marca: it.marca ?? "",
      // 04/12/2026: só os atributos limpos (a IA tira o diálogo); similares, parecidos e duplicados vão em campos próprios
      especificacao: [it.atributos ?? it.spec, motor && /motor|bico|injet|turbin|pist|junta|bronzin|camisa/i.test(it.descricao) ? motor : "", it.sem_foto ? "SEM FOTO DA PEÇA" : ""]
        .filter(Boolean).join("; "),
      similares: similaresEnvio(it),
      // 09/12/2026: código e conversões que a pesquisa achou sem confirmar: só para a proposta da fila da fiscal (ela confere)
      codigo_provavel: !it.codigo && it.pesquisa?.codigo && pareceCodigo(it.pesquisa.codigo) ? it.pesquisa.codigo.toUpperCase() : "",
      similares_provaveis: it.pesquisa && !it.pesquisa.confirmado ? simTexto(it.pesquisa.similares) : "",
      duplicados: it.duplicados?.join(", ") ?? "",
      parecidos: it.sugestoes?.map((s) => s.codigo).join(", ") ?? "",
      familia: it.familia ?? "",
      // 04/12/2026: a IA não deu conta do código: a CSA não cadastra sozinha, manda para a fila da fiscal com o motivo
      revisar: it.revisar ?? "",
      nota: [it.codigo_informado && `código informado ${it.codigo_informado} trocado pelo pesquisado ${it.codigo}`, it.pesquisa?.nota,
        it.pesquisa?.fonte && `fonte: ${it.pesquisa.fonte}`].filter(Boolean).join(" · ").slice(0, 400),
      produto: it.produto?.codigo ?? "", ncm_sugerido: it.ncm ?? "", ncm_motivo: it.ncm_motivo ?? "",
    })),
  };
}
