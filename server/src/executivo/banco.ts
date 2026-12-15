// Banco de informações das requisições (30/11/2026): no disco, organizado para virar o catálogo de itens com código próprio e o
// cadastro de equipamentos. As fotos não são copiadas: o original fica em evidencias/ (pelo sha256) e as pastas usam link físico.
//
//   banco/requisicoes/AAAA/MM/<REF>_<codOmie>/requisicao.json · itens.csv · fotos/NN_<sha8>.<ext>
//   banco/equipamentos/<PREFIXO>/historico.csv · fotos/      (sem prefixo: _SEM_PREFIXO)
//   banco/itens.csv                                           (índice geral, uma linha por item)
//
// requisicao.json é regravado a cada mudança de etapa (pedido, aprovações, pagamento).

import { appendFile, link, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { query } from "../db";
import { logSystem } from "../lib/syslog";
import { DIR_EVIDENCIAS } from "./evidencias";

export const DIR_BANCO = process.env.EXEC_BANCO_DIR || "/var/lib/inframais-executivo/banco";
const CAB_ITENS = "data;ref;cod_omie;empresa;obra;prefixo;equipamento;ordem;qtde;unidade;descricao;fotos;solicitante;perfil\n";
const CAB_HIST = "data;ref;cod_omie;obra;ordem;qtde;unidade;descricao;fotos;solicitante\n";
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };

const csv = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const pasta = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9-]+/g, "_").replace(/^_+|_+$/g, "") || "_SEM_PREFIXO";
const existe = async (p: string) => { try { await stat(p); return true; } catch { return false; } };

async function ligar(origem: string, destino: string): Promise<void> {
  if (await existe(destino)) return;
  await link(origem, destino); // mesmo disco: link físico (sem cópia)
}

async function acrescentar(arquivo: string, cabecalho: string, linhas: string): Promise<void> {
  if (!(await existe(arquivo))) await writeFile(arquivo, "﻿" + cabecalho, { mode: 0o640 }); // BOM: o Excel abre com acento
  await appendFile(arquivo, linhas);
}

interface Req {
  id: number; ref: string; fone: string; perfil: string; nome: string; empresa: string; projeto_cod: string | null; projeto_nome: string | null;
  nivel: number; equipamento: string | null; prefixo: string | null; observacao: string | null; cod_omie: string | null; etapa: string;
  situacao: unknown; fotos_token: string | null; criado_em: Date; arquivado_em: Date | null;
}

function dirDaRequisicao(r: Req): string {
  const d = new Date(r.criado_em);
  return join(DIR_BANCO, "requisicoes", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), `${r.ref}_${r.cod_omie ?? "sem-omie"}`);
}

/** Nome da foto na pasta: referência "NN_sha8.ext"; recebida/instalada "recebida_NN_sha8.ext". */
function nomeFoto(f: { fase: string; sha256: string; mime: string }, n: number): string {
  return `${f.fase === "referencia" ? "" : f.fase + "_"}${String(n).padStart(2, "0")}_${f.sha256.slice(0, 8)}.${EXT[f.mime] ?? "bin"}`;
}

/** Liga (link físico) todas as fotos da requisição na pasta dela e na pasta da máquina. Idempotente. */
async function ligarFotos(reqId: number, dir: string, r: { ref: string; prefixo: string | null }): Promise<{ nome: string; fase: string }[]> {
  const fotos = await query<{ arquivo: string; mime: string; sha256: string; fase: string }>(
    "SELECT arquivo, mime, sha256, fase FROM public.exec_evidencias WHERE requisicao_id=$1 AND tipo IN ('foto','documento') ORDER BY id", [reqId]);
  await mkdir(join(dir, "fotos"), { recursive: true, mode: 0o750 });
  const eq = join(DIR_BANCO, "equipamentos", pasta(r.prefixo || ""), "fotos");
  await mkdir(eq, { recursive: true, mode: 0o750 });
  const cont = new Map<string, number>();
  const out: { nome: string; fase: string }[] = [];
  for (const f of fotos.rows) {
    const k = (cont.get(f.fase) ?? 0) + 1;
    cont.set(f.fase, k);
    const nome = nomeFoto(f, k);
    await ligar(join(DIR_EVIDENCIAS, f.arquivo), join(dir, "fotos", nome));
    await ligar(join(DIR_EVIDENCIAS, f.arquivo), join(eq, `${r.ref}_${nome}`));
    out.push({ nome, fase: f.fase });
  }
  return out;
}

/** Fotos novas (recebida/instalada) entram na pasta da requisição e da máquina, e a ficha é regravada. */
export async function atualizarFotos(reqId: number): Promise<void> {
  const r = (await query<Req>("SELECT * FROM public.exec_requisicoes WHERE id=$1", [reqId])).rows[0];
  if (!r) return;
  await ligarFotos(reqId, dirDaRequisicao(r), r);
  await gravarFicha(reqId);
}

/** Regrava o requisicao.json (dados atuais, inclusive a situação no Omie e na CSA). */
export async function gravarFicha(reqId: number): Promise<void> {
  const r = (await query<Req>("SELECT * FROM public.exec_requisicoes WHERE id=$1", [reqId])).rows[0];
  if (!r) return;
  const dir = dirDaRequisicao(r);
  await mkdir(dir, { recursive: true, mode: 0o750 });
  const itens = await query("SELECT ordem, descricao, qtde, unidade, prefixo, equipamento, obra_cod, item_codigo, omie_produto, omie_descricao, preco_unit, fornecedor FROM public.exec_req_itens WHERE requisicao_id=$1 ORDER BY ordem", [reqId]);
  const fotos = await query<{ id: number; arquivo: string; mime: string; bytes: number; sha256: string; criado_em: Date; fase: string }>(
    "SELECT id, arquivo, mime, bytes, sha256, criado_em, fase FROM public.exec_evidencias WHERE requisicao_id=$1 AND tipo IN ('foto','documento') ORDER BY id", [reqId]);
  const cont = new Map<string, number>();
  const ficha = {
    ref: r.ref, codigo_omie: r.cod_omie ? Number(r.cod_omie) : null, criada_em: r.criado_em,
    solicitante: { nome: r.nome, perfil: r.perfil, whatsapp: `+${r.fone}` },
    empresa: r.empresa, obra: { codigo: r.projeto_cod ? Number(r.projeto_cod) : null, nome: r.projeto_nome },
    maquina: { prefixo: r.prefixo, equipamento: r.equipamento }, urgencia: r.nivel, observacao: r.observacao,
    itens: itens.rows,
    fotos: fotos.rows.map((f) => { const k = (cont.get(f.fase) ?? 0) + 1; cont.set(f.fase, k);
      return { fase: f.fase, arquivo: `fotos/${nomeFoto(f, k)}`, sha256: f.sha256, bytes: f.bytes, mime: f.mime, enviada_em: f.criado_em }; }),
    recebimento: { peca_recebida_em: (r as unknown as { recebida_em: Date | null }).recebida_em ?? null, peca_instalada_em: (r as unknown as { instalada_em: Date | null }).instalada_em ?? null },
    etapa: r.etapa, situacao: r.situacao, atualizada_em: new Date().toISOString(),
  };
  await writeFile(join(dir, "requisicao.json"), JSON.stringify(ficha, null, 2), { mode: 0o640 });
}

/** Arquiva uma requisição no banco (uma vez): pasta, lista, fotos e os índices por equipamento e geral. */
export async function arquivar(reqId: number): Promise<boolean> {
  try {
    const r = (await query<Req>("SELECT * FROM public.exec_requisicoes WHERE id=$1", [reqId])).rows[0];
    if (!r) return false;
    const dir = dirDaRequisicao(r);
    await mkdir(join(dir, "fotos"), { recursive: true, mode: 0o750 });
    const nomes = (await ligarFotos(reqId, dir, r)).filter((x) => x.fase !== "recebida" && x.fase !== "instalada").map((x) => x.nome);
    const itens = await query<{ ordem: number; descricao: string; qtde: string; unidade: string | null }>(
      "SELECT ordem, descricao, qtde, unidade FROM public.exec_req_itens WHERE requisicao_id=$1 ORDER BY ordem", [reqId]);
    await writeFile(join(dir, "itens.csv"), "﻿ordem;qtde;unidade;descricao;prefixo;equipamento;obra\n" + itens.rows.map((it) =>
      [it.ordem, it.qtde, it.unidade, it.descricao, r.prefixo, r.equipamento, r.projeto_nome].map(csv).join(";")).join("\n") + "\n", { mode: 0o640 });
    await gravarFicha(reqId);

    if (!r.arquivado_em) {
      const data = new Date(r.criado_em).toISOString().slice(0, 10);
      const fotosTxt = nomes.join(" ");
      // por equipamento (base do cadastro de equipamentos)
      const eq = join(DIR_BANCO, "equipamentos", pasta(r.prefixo || ""));
      await mkdir(join(eq, "fotos"), { recursive: true, mode: 0o750 });
      for (const nome of nomes) await ligar(join(dir, "fotos", nome), join(eq, "fotos", `${r.ref}_${nome}`));
      await acrescentar(join(eq, "historico.csv"), CAB_HIST, itens.rows.map((it) =>
        [data, r.ref, r.cod_omie, r.projeto_nome, it.ordem, it.qtde, it.unidade, it.descricao, fotosTxt, r.nome].map(csv).join(";") + "\n").join(""));
      // índice geral de itens (base do catálogo com código próprio)
      await acrescentar(join(DIR_BANCO, "itens.csv"), CAB_ITENS, itens.rows.map((it) =>
        [data, r.ref, r.cod_omie, r.empresa, r.projeto_nome, r.prefixo, r.equipamento, it.ordem, it.qtde, it.unidade, it.descricao, fotosTxt, r.nome, r.perfil].map(csv).join(";") + "\n").join(""));
      await query("UPDATE public.exec_requisicoes SET arquivado_em = now() WHERE id=$1", [reqId]);
    }
    return true;
  } catch (e) {
    await logSystem("executivo", "error", "Requisição não arquivada no banco", { reqId, erro: (e as Error).message });
    return false;
  }
}
