// Normalização de nome e e-mail, independente de como o usuário digitou.
// Nome: Title Case pt-BR — primeira letra de cada nome/sobrenome em maiúscula, o
// resto minúsculo. Conectivos (de, da, do, das, dos, e...) ficam minúsculos no
// meio ("João da Silva"). Trata acentos e nomes com hífen/apóstrofo (D'Ávila).

const CONNECTORS = new Set(["de", "da", "do", "das", "dos", "e", "di", "du", "del", "la", "van", "von"]);

export function titleCaseName(input: string | null | undefined): string {
  if (!input) return "";
  return input
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .split(" ")
    .map((word, i) => {
      if (i > 0 && CONNECTORS.has(word)) return word;
      // Capitaliza a 1ª letra e a letra após hífen/apóstrofo.
      return word.replace(/(^|[-'’])(\p{L})/gu, (_m, sep, ch) => sep + ch.toUpperCase());
    })
    .join(" ");
}

export function normalizeEmail(input: string | null | undefined): string {
  return (input ?? "").trim().toLowerCase();
}
