// Validação de CPF (dígitos verificadores). Sem dependência externa.

/** Remove tudo que não for dígito. */
export function onlyDigits(v: string): string {
  return (v || "").replace(/\D/g, "");
}

/**
 * Valida um CPF pelos dígitos verificadores. Aceita com ou sem máscara.
 * Rejeita os 11 dígitos iguais (000..., 111...), que passam na conta mas são
 * inválidos por convenção.
 */
export function isValidCpf(input: string): boolean {
  const cpf = onlyDigits(input);
  if (cpf.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false;

  const digit = (sliceLen: number): number => {
    let sum = 0;
    for (let i = 0; i < sliceLen; i++) {
      sum += parseInt(cpf[i], 10) * (sliceLen + 1 - i);
    }
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };

  return digit(9) === parseInt(cpf[9], 10) && digit(10) === parseInt(cpf[10], 10);
}

/** Normaliza para 11 dígitos (armazenamento), ou null se inválido. */
export function normalizeCpf(input: string): string | null {
  const cpf = onlyDigits(input);
  return isValidCpf(cpf) ? cpf : null;
}

/** Formata 11 dígitos como 000.000.000-00. */
export function formatCpf(cpf: string): string {
  const d = onlyDigits(cpf);
  if (d.length !== 11) return cpf;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}
