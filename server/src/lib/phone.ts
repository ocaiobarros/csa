// Telefone brasileiro e o eterno problema do "nono dígito".
//
// Celular no Brasil tem 11 dígitos nacionais (DDD + 9 + 8): 67 9 9290-3040.
// Mas o WhatsApp/Baileys às vezes reporta o número SEM esse 9 (formato antigo,
// 10 dígitos), enquanto o usuário cadastra COM o 9 no perfil — ou o contrário.
// Se a comparação for literal, o bot "não reconhece" o número. Por isso todo
// lookup usa os dois formatos.

/**
 * Gera todas as formas equivalentes de um telefone para casar no banco:
 * com/sem "+" e com/sem o nono dígito (quando é celular BR).
 *
 * "+5567992903040"  → +5567992903040, 5567992903040, +556792903040, 556792903040
 * "+556792903040"   → +556792903040, 556792903040, +5567992903040, 5567992903040
 */
export function phoneCandidates(phone: string): string[] {
  const digits = phone.replace(/\D/g, "");
  const forms = new Set<string>();
  const add = (d: string) => {
    if (!d) return;
    forms.add("+" + d);
    forms.add(d);
  };

  add(digits);

  // Só mexe no nono dígito de número BR (+55) com DDD + 8 ou 9 dígitos locais.
  if (digits.startsWith("55")) {
    const ddd = digits.slice(2, 4);
    const local = digits.slice(4);
    if (local.length === 9 && local.startsWith("9")) {
      // Com o 9 → também sem o 9 (formato antigo).
      add("55" + ddd + local.slice(1));
    } else if (local.length === 8) {
      // Sem o 9 → também com o 9 (formato atual). Celular começa em 6–9;
      // fixo (2–5) não ganha nono dígito.
      if (/^[6-9]/.test(local)) add("55" + ddd + "9" + local);
    }
  }

  return [...forms];
}

/**
 * Normaliza para E.164 com o nono dígito quando for celular BR — é a forma
 * canônica que guardamos no perfil. Devolve null se não parecer telefone.
 */
export function normalizeBRPhone(phone: string): string | null {
  let digits = phone.replace(/\D/g, "");
  if (!digits) return null;
  // Sem código do país: assume Brasil.
  if (!digits.startsWith("55") && (digits.length === 10 || digits.length === 11)) {
    digits = "55" + digits;
  }
  if (digits.startsWith("55")) {
    const ddd = digits.slice(2, 4);
    const local = digits.slice(4);
    // Insere o nono dígito em celular de 8 dígitos que começa com 6–9.
    if (local.length === 8 && /^[6-9]/.test(local)) {
      digits = "55" + ddd + "9" + local;
    }
  }
  if (digits.length < 12 || digits.length > 13) return null;
  return "+" + digits;
}
