// Definir o NOME do assistente pela conversa no WhatsApp: "seu nome é Valquíria",
// "quero te chamar de Jarvis", "muda seu nome pra Bianca". E limpar: "esquece seu
// nome". Retorna null se a mensagem NÃO for um comando de nome (segue o fluxo normal).
import { query } from "../db";

// Gatilhos ESPECÍFICOS de dar nome ao assistente (evita falso-positivo com "a loja
// se chama X"): exige "seu nome", "te chamar de", "muda/troca seu nome".
const SET_RE = /\b(?:seu nome (?:é|e|eh|vai ser|será|sera|agora (?:é|e|eh|vai ser)|passa a ser)|(?:quero|vou|gostaria de|prefiro) (?:te )?chamar (?:voc[êe] )?(?:de|por)|te chamar de|te chamo de|muda(?:r)? (?:o )?seu nome (?:para|pra|pro|p\/)|troca(?:r)? (?:o )?seu nome (?:para|pra|pro|p\/)|quero que (?:seu nome seja|(?:te )?chame? (?:voc[êe] )?de))\s+(.+)/i;
const CLEAR_RE = /\b(?:esquece|esqueça|apaga|apague|remove|remova|tira|tire)\b[^.]*\bseu nome\b|\bn[ãa]o (?:quero|preciso)\b[^.]*\bnome\b/i;

const titleCase = (s: string) => s.split(/\s+/).map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(" ");

export async function maybeSetAssistantName(userId: string, message: string): Promise<string | null> {
  const t = (message || "").trim();
  if (!t) return null;

  if (CLEAR_RE.test(t)) {
    await query("UPDATE public.profiles SET assistant_name=NULL WHERE id=$1", [userId]);
    return "Prontinho, tirei meu nome. Pode me chamar do jeito que quiser. 🧉";
  }

  const m = t.match(SET_RE);
  if (!m) return null;
  // 1ª(s) palavra(s) só de letras (nome tem 1-2 palavras).
  const nameWords: string[] = [];
  for (const w of m[1].trim().split(/\s+/).slice(0, 2)) {
    const clean = w.replace(/[^\p{L}'-]/gu, "");
    if (!clean || !/^\p{L}/u.test(clean)) break;
    nameWords.push(clean);
  }
  const name = titleCase(nameWords.join(" ")).slice(0, 30).trim();
  if (name.length < 2 || !/^\p{L}[\p{L} '-]*$/u.test(name)) return null;

  await query("UPDATE public.profiles SET assistant_name=$2 WHERE id=$1", [userId, name]);
  return `Fechado! Agora pode me chamar de *${name}*. 😊\nEx.: "${name}, gastei 20 no mercado".`;
}
