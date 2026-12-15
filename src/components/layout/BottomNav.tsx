// Navegação inferior — só mobile (< lg). Acesso direto às telas principais, com
// área de toque confortável e safe-area. A sidebar completa continua disponível pelo
// trigger da topbar. Puramente navegação (rotas inalteradas).
import { NavLink } from "react-router-dom";
import { LayoutDashboard, ArrowLeftRight, ClipboardCheck, FileText, UserCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const items: { to: string; label: string; icon: LucideIcon }[] = [
  { to: "/dashboard", label: "Início", icon: LayoutDashboard },
  { to: "/transacoes", label: "Movimentos", icon: ArrowLeftRight },
  { to: "/revisao", label: "Revisão", icon: ClipboardCheck },
  { to: "/documents", label: "Documentos", icon: FileText },
  { to: "/profile", label: "Perfil", icon: UserCircle },
];

export function BottomNav() {
  return (
    <nav
      aria-label="Navegação principal"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border/70 bg-card/95 backdrop-blur-lg lg:hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <ul className="mx-auto flex max-w-lg items-stretch justify-around">
        {items.map((it) => (
          <li key={it.to} className="flex-1">
            <NavLink
              to={it.to}
              end
              className={({ isActive }) =>
                cn(
                  "flex flex-col items-center gap-0.5 py-2 text-[0.65rem] font-medium transition-colors duration-200",
                  isActive ? "text-primary" : "text-muted-foreground hover:text-foreground",
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span
                    className={cn(
                      "flex h-8 w-12 items-center justify-center rounded-full transition-colors duration-200",
                      isActive && "bg-primary/10",
                    )}
                  >
                    <it.icon className="h-[1.15rem] w-[1.15rem]" />
                  </span>
                  {it.label}
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
