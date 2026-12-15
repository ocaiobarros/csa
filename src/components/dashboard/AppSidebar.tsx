import { LayoutDashboard, ArrowLeftRight, Shield, LogOut, UserCircle, ListTodo, Receipt, CreditCard, FileText, Moon, Sun, ClipboardCheck, Repeat, Users, Tag, Wallet, BarChart3, CalendarClock, StickyNote, Target, Plug } from "lucide-react";
import { useTheme } from "next-themes";
import { NavLink } from "@/components/NavLink";
import { Logo } from "@/components/Logo";
import { useAuth } from "@/contexts/AuthContext";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarFooter,
  useSidebar,
} from "@/components/ui/sidebar";

const mainItems = [
  { title: "Dashboard", url: "/dashboard", icon: LayoutDashboard },
  { title: "Transações", url: "/transacoes", icon: ArrowLeftRight },
  { title: "Revisão", url: "/revisao", icon: ClipboardCheck },
  { title: "Agenda", url: "/agenda", icon: CalendarClock },
  { title: "Tarefas", url: "/tasks", icon: ListTodo },
  { title: "Cobranças", url: "/charges", icon: Receipt },
  { title: "Pessoas", url: "/pessoas", icon: Users },
  { title: "Recorrências", url: "/recorrencias", icon: Repeat },
  { title: "Categorias", url: "/categorias", icon: Tag },
  { title: "Orçamentos", url: "/orcamentos", icon: Target },
  { title: "Contas", url: "/contas", icon: Wallet },
  { title: "Cartões", url: "/cards", icon: CreditCard },
  { title: "Relatórios", url: "/relatorios", icon: BarChart3 },
  { title: "Notas", url: "/notas", icon: StickyNote },
  { title: "Documentos", url: "/documents", icon: FileText },
  { title: "Integrações", url: "/integracoes", icon: Plug },
  { title: "Meu Perfil", url: "/profile", icon: UserCircle },
];

// Estados visuais do item de navegação: barra dourada à esquerda quando ativo,
// realce suave no hover, transição fluida. (Só aparência — destino/rotas iguais.)
const navBase =
  "relative rounded-lg text-sidebar-foreground/85 transition-all duration-200 ease-smooth hover:bg-sidebar-accent/60 hover:text-sidebar-foreground before:absolute before:left-0 before:top-1/2 before:h-0 before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-sidebar-primary before:transition-all before:duration-200 before:content-['']";
const navActive =
  "bg-sidebar-accent text-sidebar-accent-foreground font-semibold shadow-xs before:h-5";

export function AppSidebar() {
  const { state } = useSidebar();
  const collapsed = state === "collapsed";
  const { profile, user, signOut } = useAuth();
  const { resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const { isAdmin } = useIsAdmin();

  return (
    <Sidebar collapsible="icon">
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel className="h-14">
            <div className="flex items-center gap-2.5 py-1">
              <img
                src="/brand/capivara-mark.png"
                alt="CSA-Infra+ Money"
                className="h-7 w-7 shrink-0 drop-shadow-[0_2px_6px_hsl(45_100%_58%/0.35)]"
              />
              {/* wordmark da marca (verde + laranja) sobre a sidebar clara */}
              {!collapsed && <Logo variant="inline" size="sm" />}
            </div>
          </SidebarGroupLabel>
          <SidebarGroupContent className="mt-2">
            <SidebarMenu className="gap-1">
              {/* Conta administradora não tem funções de usuário — só administra. */}
              {!isAdmin && mainItems.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton asChild tooltip={item.title}>
                    <NavLink to={item.url} end className={navBase} activeClassName={navActive}>
                      <item.icon className="mr-2 h-4 w-4 shrink-0" />
                      {!collapsed && <span>{item.title}</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
              {isAdmin && (
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Administração">
                    <NavLink to="/admin" end className={navBase} activeClassName={navActive}>
                      <Shield className="mr-2 h-4 w-4 shrink-0" />
                      {!collapsed && <span>Administração</span>}
                    </NavLink>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu className="gap-1">
          <SidebarMenuItem>
            <SidebarMenuButton
              onClick={() => setTheme(isDark ? "light" : "dark")}
              tooltip={isDark ? "Tema claro" : "Tema escuro"}
              className="rounded-lg text-sidebar-foreground/85 transition-colors duration-200 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
            >
              {isDark ? <Sun className="mr-2 h-4 w-4" /> : <Moon className="mr-2 h-4 w-4" />}
              {!collapsed && <span>{isDark ? "Tema claro" : "Tema escuro"}</span>}
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              onClick={signOut}
              tooltip="Sair"
              className="rounded-lg text-sidebar-foreground/85 transition-colors duration-200 hover:bg-destructive/15 hover:text-sidebar-foreground"
            >
              <LogOut className="mr-2 h-4 w-4" />
              {!collapsed && <span>Sair</span>}
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        {!collapsed && (
          <div className="mt-1 flex items-center gap-2 border-t border-sidebar-border/60 px-3 pb-1 pt-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-sidebar-primary/20 text-[0.7rem] font-bold uppercase text-sidebar-primary">
              {(profile?.full_name || user?.email || "?").trim().charAt(0)}
            </div>
            <p className="min-w-0 truncate text-xs text-sidebar-foreground/70">
              {profile?.full_name || user?.email}
            </p>
          </div>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}
