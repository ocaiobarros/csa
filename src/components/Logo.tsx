import { cn } from "@/lib/utils";

/**
 * Wordmark oficial do CSA-Infra+ Money.
 * - CSA-INFRA+ em verde folha, MONEY em laranja (cores-assinatura da marca).
 * - Slogan "Seu assistente pessoal" em azul-petróleo (descritor de serviço).
 *
 * Variações:
 *   variant="full"    → nome + slogan (hero, login/registro)
 *   variant="inline"  → só o nome, em linha (header/nav)
 *   variant="mono"    → uma cor só (footer / fundos coloridos), via `tone`
 */
type Variant = "full" | "inline" | "mono";

const SIZES = {
  sm: { name: "text-lg", slogan: "text-[0.5rem]", mark: "h-6 w-6" },
  md: { name: "text-2xl", slogan: "text-[0.6rem]", mark: "h-8 w-8" },
  lg: { name: "text-4xl sm:text-5xl", slogan: "text-xs sm:text-sm", mark: "h-12 w-12" },
  // Símbolo de 72px — usado como logo de destaque (login/cadastro).
  xl: { name: "text-3xl", slogan: "text-[0.72rem]", mark: "h-[72px] w-[72px]" },
} as const;

interface LogoProps {
  variant?: Variant;
  size?: keyof typeof SIZES;
  /** Cor única no modo mono ("light" p/ fundos escuros, "dark" p/ claros). */
  tone?: "light" | "dark";
  withMark?: boolean;
  className?: string;
}

export function Logo({
  variant = "inline",
  size = "md",
  tone = "dark",
  withMark = false,
  className,
}: LogoProps) {
  const s = SIZES[size];
  const mono = variant === "mono";
  const monoColor = tone === "light" ? "text-white" : "text-brand-petrol";

  return (
    <span className={cn("inline-flex select-none items-center gap-2", className)}>
      {withMark && (
        <img src="/brand/capivara-mark.png" alt="" aria-hidden className={cn("shrink-0", s.mark)} />
      )}
      <span className="inline-flex flex-col leading-none">
        <span className={cn("font-display font-extrabold tracking-tight", s.name)}>
          <span className={mono ? monoColor : "text-brand-green"}>CSA-INFRA+</span>{" "}
          <span className={mono ? monoColor : "text-brand-orange"}>MONEY</span>
        </span>
        {variant === "full" && (
          <span
            className={cn(
              "mt-0.5 font-sans font-bold uppercase tracking-[0.18em]",
              s.slogan,
              mono ? monoColor : "text-brand-petrol",
            )}
          >
            Seu assistente pessoal
          </span>
        )}
      </span>
    </span>
  );
}
