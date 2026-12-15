import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/dashboard/AppSidebar";
import { BottomNav } from "@/components/layout/BottomNav";

/**
 * BrandBackdrop — assinatura visual nº 1.
 * Camada decorativa recorrente atrás do conteúdo: orbs de marca desfocados,
 * uma malha pontilhada tênue e um filete de luz no topo. Dá profundidade sem
 * pesar (só CSS/gradientes, sem imagens). Puramente decorativa (aria-hidden).
 */
export function BrandBackdrop() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      <div className="absolute -top-32 right-[-8rem] h-96 w-96 rounded-full bg-primary/[0.07] blur-3xl" />
      <div className="absolute top-1/3 -left-32 h-80 w-80 rounded-full bg-brand-turquoise/[0.06] blur-3xl" />
      <div className="absolute bottom-0 right-1/4 h-72 w-72 rounded-full bg-secondary/[0.05] blur-3xl" />
      <div className="absolute inset-0 opacity-60 [background-image:radial-gradient(hsl(var(--foreground)/0.035)_1px,transparent_1px)] [background-size:24px_24px] [mask-image:radial-gradient(ellipse_at_top,black,transparent_75%)]" />
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/30 to-transparent" />
    </div>
  );
}

interface PageHeaderProps {
  icon?: LucideIcon;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}

/**
 * PageHeader — assinatura visual nº 2.
 * Cabeçalho de página estruturado: chip-eyebrow (ícone + rótulo da seção),
 * título display grande, subtítulo e área de ações. Fecha com um filete em
 * degradê. Recorrente em todas as páginas → hierarquia e identidade imediatas.
 */
export function PageHeader({ icon: Icon, eyebrow, title, subtitle, actions }: PageHeaderProps) {
  return (
    <div>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          {eyebrow && (
            <span className="mb-2 inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-primary">
              {Icon && <Icon className="h-3.5 w-3.5" />}
              {eyebrow}
            </span>
          )}
          <h1 className="page-title text-balance">{title}</h1>
          {subtitle && <p className="mt-1.5 max-w-2xl text-[15px] leading-relaxed text-muted-foreground">{subtitle}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

interface AppShellProps {
  icon?: LucideIcon;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  /** Rótulo na trilha (topbar) quando diferente do título do hero. */
  breadcrumbLabel?: string;
  /** Ações principais da página (topo do hero). */
  actions?: ReactNode;
  /** Faixa/alerta global renderizada acima do hero (ex.: aviso de assinatura). */
  banner?: ReactNode;
  children: ReactNode;
}

/**
 * AppShell — shell unificado das páginas internas (assinatura visual nº 3:
 * topbar-breadcrumb + contêiner centralizado com respiro premium). Encapsula
 * SidebarProvider + Sidebar + topbar "glass" + backdrop + PageHeader, para que
 * todas as páginas compartilhem a mesma composição. Só apresentação — nenhum
 * contrato funcional passa por aqui (ações e conteúdo vêm por props/children).
 */
export function AppShell({ icon, eyebrow, title, subtitle, breadcrumbLabel, actions, banner, children }: AppShellProps) {
  return (
    <SidebarProvider>
      <div className="flex min-h-screen w-full">
        <AppSidebar />
        <div className="relative flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-border/60 bg-background/90 px-4 backdrop-blur-sm">
            <SidebarTrigger />
            <nav aria-label="Trilha" className="flex min-w-0 items-center gap-1.5 text-sm">
              <span className="font-medium text-muted-foreground">CSA-Infra+ Money</span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/50" />
              <span className="truncate font-semibold text-foreground">{breadcrumbLabel ?? title}</span>
            </nav>
          </header>

          {/* pb extra no mobile p/ o conteúdo não ficar sob a navegação inferior.
              overflow-x-clip: nenhuma página rola na horizontal. Sem orbes decorativos. */}
          <main className="flex-1 overflow-x-clip px-4 py-7 pb-24 md:px-8 lg:px-10 lg:py-9 lg:pb-9">
            <div className="mx-auto w-full max-w-[1280px] space-y-7">
              {banner}
              <PageHeader icon={icon} eyebrow={eyebrow} title={title} subtitle={subtitle} actions={actions} />
              {children}
            </div>
          </main>
          <BottomNav />
        </div>
      </div>
    </SidebarProvider>
  );
}
