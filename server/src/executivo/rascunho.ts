// Rascunho da requisição em andamento (uma conversa por número, vale 2 dias). Compartilhado pelo fluxo de material
// (requisicao.ts) e pelo de peça para equipamento (peca.ts).
import { query } from "../db";
import type { Equip, ProdutoOmie } from "./csa";

export interface Item {
  descricao: string; qtde: number; unidade?: string;
  // peça para equipamento (peca.ts)
  codigo?: string;            // código da peça/do fabricante
  marca?: string;
  spec?: string;              // especificação: respostas às perguntas técnicas
  desconhece?: boolean;       // 17/12/2026: respondeu "não possui"/"não sei": a Helena não pergunta mais nada deste item
  padrao?: string;            // descrição padronizada pela IA (vai para o comprador)
  atributos?: string;         // especificação limpa pela IA: só os atributos confirmados (04/12/2026)
  final?: boolean;            // a IA já releu tudo depois da última resposta
  familia?: string;           // família do cadastro sugerida (PMQ, FLT, LUB, INS, EPI, ALO, MEQ)
  codigo_alerta?: string;     // a IA acha que o código é de outra peça (ex.: da tampa, não do filtro); resolvido em silêncio (pesquisa/fiscal)
  codigo_informado?: string;  // o código que a pessoa disse, quando a pesquisa achou outro (vai para o comprador e a fiscal)
  pesquisa?: { codigo?: string; descricao?: string; confianca?: string; fonte?: string; nota?: string; similares?: { marca: string; codigo: string }[]; confirmado?: boolean }; // pesquisa do código na internet
  vaga?: boolean;             // nem a descrição nem as respostas dizem que peça é ("peça do motor"): sem código nem foto, não sai do rascunho
  insistiu?: number;          // vezes que a Helena pediu a foto ou o nome da peça vaga
  revisar?: string;           // a IA não deu conta: não cadastra sozinho, vai para a fila da fiscal (Alenicia) com este motivo
  ncm?: string;               // NCM sugerido pela IA (só sugestão para a fila da fiscal)
  ncm_motivo?: string;
  sem_codigo?: boolean;
  foto_ok?: boolean;
  sem_foto?: boolean;
  perguntas?: number;         // perguntas técnicas já feitas sobre o item
  pergunta?: string;          // a pergunta em aberto
  produto?: { codigo: string; descricao: string; unidade: string };   // produto do Omie confirmado
  candidato?: { codigo: string; descricao: string; unidade: string; via?: string }; // achado pelo código (ou similar), esperando confirmação
  similares?: string;         // outros códigos da mesma peça (tabela de conversão da manutenção): o comprador cota em mais marcas
  duplicados?: string[];      // outros cadastros do Omie com o mesmo código
  sugestoes?: { codigo: string; descricao: string }[];                // parecidos pela descrição (só para o comprador)
  buscado?: boolean;
  pronto?: boolean;
}

export type Esperando = "itens" | "detalhe" | "foto" | "obra_busca" | "categoria_busca" | "equipamento" | "observacao"
  | "eq" | "eq_livre" | "plaqueta" | "leitura" | "leitura_conf" | "leitura2" | "leitura2_conf" | "peca_codigo" | "peca_foto" | "peca_spec" | null;

export interface Rascunho {
  itens: Item[];
  tipo?: "peca" | "material";
  empresa?: string;
  obra?: { codigo: number; nome: string };
  obra_texto?: string;
  equipamento?: string;
  prefixo?: string;
  nivel?: number;
  observacao?: string;
  fotos: { evidencia: number; mime: string }[];
  itens_ok?: boolean;                 // a pessoa confirmou a lista de itens
  pergunta?: string;                  // dúvida da IA sobre especificação (medida, modelo…)
  perguntou?: boolean;
  foto_ok?: boolean;                  // mandou foto ou disse que não tem
  categoria?: { codigo: string; nome: string };
  sem_prefixo?: boolean;              // citou máquina, mas disse que não tem prefixo
  // 17/12/2026: antes de pedir a máquina, a pessoa diz se é para uma máquina ou insumo da manutenção (oficina, lavagem, graxa para todas)
  destino_ok?: boolean;               // já respondeu
  insumo?: boolean;                   // insumo da manutenção: sem máquina, sem plaqueta, sem horímetro
  // 17/12/2026: com a máquina vinculada, a pessoa diz se é compra de peças ou de serviço; a categoria de compra é ela quem escolhe (como a obra)
  natureza?: "peca" | "servico";
  corrigindo?: boolean;               // pediu "Tirar ou trocar item": a próxima mensagem é correção, não item novo
  cat_sugerida?: string;              // código sugerido pela IA (vai em primeiro no menu)
  tipo_antes?: "peca" | "material";   // o tipo antes de virar insumo (volta se a pessoa trocar para máquina)
  // peça para equipamento
  eq?: Equip;                         // equipamento do cadastro, confirmado
  eq_opcoes?: Equip[];                // achados, esperando escolha/confirmação
  eq_livre?: string;                  // não está no cadastro: o que a pessoa descreveu
  eq_tentativas?: number;
  eq_lido?: Record<string, unknown>;  // o que a IA leu na plaqueta
  plaqueta?: "ok" | "ja" | "sem";
  plaqueta_em?: string;               // quando foi a foto que já temos
  leitura?: { valor: number; unidade: "h" | "km" };
  leitura_lida?: number;              // lida na foto, esperando confirmação
  leitura_sem?: boolean;
  leitura2?: { valor: number; unidade: "h" | "km" };   // segundo medidor (caminhão de obra: horas + km)
  leitura2_lida?: number;
  leitura2_sem?: boolean;
  cur?: number;                       // item sendo detalhado
  esperando?: Esperando;
}

export const vazio = (): Rascunho => ({ itens: [], fotos: [] });

export async function lerRascunho(fone: string): Promise<Rascunho | null> {
  const r = await query<{ dados: Rascunho }>("SELECT dados FROM public.exec_rascunho WHERE fone=$1 AND atualizado_em > now() - interval '2 days'", [fone]);
  return r.rows[0] ? { ...vazio(), ...r.rows[0].dados } : null;
}
export async function gravarRascunho(fone: string, d: Rascunho): Promise<void> {
  await query(`INSERT INTO public.exec_rascunho (fone, dados) VALUES ($1,$2::jsonb) ON CONFLICT (fone) DO UPDATE SET dados=$2::jsonb, atualizado_em=now()`, [fone, JSON.stringify(d)]);
}
export async function apagarRascunho(fone: string): Promise<void> {
  await query("DELETE FROM public.exec_rascunho WHERE fone=$1", [fone]);
}
export async function fotosSoltas(fone: string): Promise<number> {
  const r = await query<{ n: number }>("SELECT count(*)::int AS n FROM public.exec_evidencias WHERE fone=$1 AND requisicao_id IS NULL AND descartada_em IS NULL", [fone]);
  return r.rows[0]?.n ?? 0;
}
export type { Equip, ProdutoOmie };
