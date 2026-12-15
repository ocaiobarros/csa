import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import { Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Alterna entre tema claro e escuro (next-themes controla a classe .dark no html
 * e persiste a escolha). Resolve "system" para o tema efetivo antes de decidir.
 *
 * `mounted` evita o flash de hidratação: no primeiro render o tema ainda não é
 * conhecido, então só mostramos o ícone certo depois de montar no cliente.
 */
export function ThemeToggle({ className, variant = "ghost" }: { className?: string; variant?: "ghost" | "outline" }) {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const isDark = resolvedTheme === "dark";

  return (
    <Button
      variant={variant}
      size="icon"
      aria-label={isDark ? "Ativar tema claro" : "Ativar tema escuro"}
      title={isDark ? "Tema claro" : "Tema escuro"}
      onClick={() => setTheme(isDark ? "light" : "dark")}
      className={cn("relative", className)}
    >
      {/* Sol e lua com transição suave; só mostra o estado real após montar */}
      <Sun className={cn("h-5 w-5 transition-all", mounted && isDark ? "scale-0 -rotate-90 opacity-0" : "scale-100 rotate-0 opacity-100")} />
      <Moon className={cn("absolute h-5 w-5 transition-all", mounted && isDark ? "scale-100 rotate-0 opacity-100" : "scale-0 rotate-90 opacity-0")} />
    </Button>
  );
}
