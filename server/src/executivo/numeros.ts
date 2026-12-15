// Números cadastrados no painel do Executivo (30/11/2026), por perfil:
//   aprovacao   aprova pedidos em nome de uma pessoa do GLPI; só vale depois que a própria pessoa devolve o código
//   engenharia  pede material (requisição no Omie)
//   manutencao  idem, para a manutenção de máquinas
import { randomInt } from "node:crypto";
import { query } from "../db";

//   suprimentos_gestor / suprimentos_equipe / financeiro_gestor / financeiro_equipe (01/12/2026): a Helena cobra os prazos da
//   cadeia de compras e pagamentos (equipe.ts); o número fica ligado a uma pessoa do grupo no GLPI
//   manutencao_gestor (04/12/2026): o Gerente de Manutenção acompanha os pedidos da manutenção e recebe as mudanças (mgerente.ts)
//   fiscal (09/12/2026): quem cadastra os itens novos no Omie (Alenicia, Matheus); recebe a fila da fiscal (fiscal.ts)
export type Perfil = "aprovacao" | "engenharia" | "manutencao" | "manutencao_gestor" | "fiscal" | PerfilEquipe;
export type PerfilEquipe = "suprimentos_gestor" | "suprimentos_equipe" | "financeiro_gestor" | "financeiro_equipe";
export const PERFIS: Record<Perfil, string> = {
  aprovacao: "Aprovação (diretoria)", engenharia: "Engenharia", manutencao: "Manutenção de máquinas", manutencao_gestor: "Manutenção · gerente",
  fiscal: "Fiscal · cadastro de itens",
  suprimentos_gestor: "Suprimentos · gestor", suprimentos_equipe: "Suprimentos · equipe", financeiro_gestor: "Financeiro · gestora", financeiro_equipe: "Financeiro · equipe",
};
export const PERFIS_EQUIPE: PerfilEquipe[] = ["suprimentos_gestor", "suprimentos_equipe", "financeiro_gestor", "financeiro_equipe"];
export const ehEquipe = (p: string): p is PerfilEquipe => (PERFIS_EQUIPE as string[]).includes(p);

export interface Numero {
  id: number; canon: string; fone_digitado: string; fone_wa: string | null; perfil: Perfil; nome: string; email: string | null;
  glpi_id: number | null; glpi_nome: string | null; codigo: string | null; codigo_enviado_em: Date | null; confirmado_em: Date | null; ativo: boolean; criado_em: Date;
}

/** Celular brasileiro como DDD + 8 dígitos (com ou sem o nono dígito dá o mesmo); outros países: os dígitos. */
export function canonico(fone: string): string {
  let d = fone.replace(/\D+/g, "");
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) d = d.slice(2);
  if (d.length === 11 && d[2] === "9") d = d.slice(0, 2) + d.slice(3);
  return d;
}

/** Para enviar a quem ainda não escreveu: +55 DDD 9XXXX-XXXX como digitado. */
export function paraEnvio(n: Numero): string {
  if (n.fone_wa) return n.fone_wa;
  const d = n.fone_digitado.replace(/\D+/g, "");
  return d.length <= 11 ? "55" + d : d;
}

export async function numeroDe(fone: string): Promise<Numero | null> {
  const r = await query<Numero>("SELECT * FROM public.exec_numeros WHERE canon = $1 AND ativo", [canonico(fone)]);
  return r.rows[0] ?? null;
}

export async function lembrarFoneWa(n: Numero, fone: string): Promise<void> {
  if (n.fone_wa !== fone) await query("UPDATE public.exec_numeros SET fone_wa = $2 WHERE id = $1", [n.id, fone]);
}

export async function novoCodigo(n: Numero): Promise<string> {
  const c = String(randomInt(100000, 1000000));
  await query("UPDATE public.exec_numeros SET codigo = $2, codigo_enviado_em = now() WHERE id = $1", [n.id, c]);
  return c;
}

export async function confirmar(n: Numero): Promise<void> {
  await query("UPDATE public.exec_numeros SET confirmado_em = now(), codigo = NULL WHERE id = $1", [n.id]);
}
