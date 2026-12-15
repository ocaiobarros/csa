import { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Logo } from "@/components/Logo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { ArrowLeft } from "lucide-react";

// Layout legível e com acabamento premium para páginas de texto legal
// (privacidade/termos): header sticky glass, backdrop de marca e card de leitura.
export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <div className="relative min-h-screen overflow-hidden bg-gradient-to-b from-primary/[0.04] to-background">
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute -top-32 right-[-6rem] h-80 w-80 rounded-full bg-primary/[0.07] blur-3xl" />
        <div className="absolute top-1/4 -left-24 h-72 w-72 rounded-full bg-brand-turquoise/[0.06] blur-3xl" />
      </div>
      <header className="sticky top-0 z-20 border-b border-border/60 bg-card/70 backdrop-blur-lg">
        <div className="container mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
          <Link to="/"><Logo variant="full" size="sm" withMark /></Link>
          <ThemeToggle variant="ghost" />
        </div>
      </header>
      <main className="container mx-auto max-w-3xl px-4 py-10">
        <Link to="/" className="mb-6 inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Voltar ao início
        </Link>
        <div className="animate-fade-in-up">
          <span className="eyebrow mb-2">Documento legal</span>
          <h1 className="page-title">{title}</h1>
          <p className="mt-1 text-sm text-muted-foreground">Última atualização: {updated}</p>
        </div>
        <div className="legal-body surface mt-8 space-y-6 p-6 text-sm leading-relaxed text-foreground/90 sm:p-8">
          {children}
        </div>
        <p className="mt-6 text-center text-xs text-muted-foreground/70">
          © {new Date().getFullYear()} CSA-Infra+ Money. Desenvolvido por CB67 Labs.
        </p>
      </main>
      <style>{`
        .legal-body h2 { font-family: var(--font-display, inherit); font-weight: 700; font-size: 1.1rem; margin-top: 1.75rem; padding-top: 0.25rem; color: hsl(var(--foreground)); }
        .legal-body h2:first-child { margin-top: 0; }
        .legal-body ul { list-style: disc; padding-left: 1.25rem; display: flex; flex-direction: column; gap: 0.35rem; }
        .legal-body a { color: hsl(var(--primary)); text-decoration: underline; text-underline-offset: 2px; }
        .legal-body strong { color: hsl(var(--foreground)); font-weight: 700; }
      `}</style>
    </div>
  );
}
