import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/ThemeToggle";

/**
 * AuthShell — moldura das páginas públicas de autenticação (login, cadastro,
 * recuperação de senha). Fundo com ornamentos de marca desfocados, toggle de
 * tema, contêiner centralizado com entrada suave e assinatura institucional.
 * Só apresentação — o conteúdo (formulário) entra via children.
 */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-primary/5 via-background to-secondary/5 px-4 py-10">
      <div className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-brand-turquoise/20 blur-3xl" aria-hidden />
      <div className="pointer-events-none absolute -bottom-24 -right-24 h-80 w-80 rounded-full bg-secondary/20 blur-3xl" aria-hidden />
      <div className="pointer-events-none absolute left-1/2 top-1/3 h-64 w-64 -translate-x-1/2 rounded-full bg-primary/10 blur-3xl" aria-hidden />
      <ThemeToggle className="absolute right-4 top-4 z-10" variant="outline" />
      <div className="relative z-10 w-full max-w-md animate-fade-in-up">
        {children}
        <p className="mt-6 text-center text-xs text-muted-foreground/70">
          © {new Date().getFullYear()} CSA-Infra+ Money. Desenvolvido por CB67 Labs.
        </p>
      </div>
    </div>
  );
}
