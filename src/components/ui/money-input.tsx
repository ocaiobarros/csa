import * as React from "react";
import { Input } from "@/components/ui/input";

interface MoneyInputProps extends Omit<React.ComponentProps<typeof Input>, "value" | "onChange"> {
  value: number | null;
  onChange: (value: number | null) => void;
}

/**
 * Campo de valor em R$ com máscara automática (estilo centavos, como app de banco):
 * o usuário digita só dígitos e o campo formata milhar (.) e decimal (,) sozinho.
 * Ex.: digitar "657688" mostra "6.576,88" e devolve o número 6576.88.
 */
export function MoneyInput({ value, onChange, ...props }: MoneyInputProps) {
  const display =
    value == null ? "" : value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const handle = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digits = e.target.value.replace(/\D/g, "").slice(0, 15); // só dígitos = centavos
    onChange(digits ? Number(digits) / 100 : null);
  };

  return <Input inputMode="numeric" value={display} onChange={handle} {...props} />;
}
