import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useIsAdmin } from "@/hooks/useIsAdmin";
import { useAdminStats } from "@/hooks/useAdminStats";
import { useWhatsAppStatus } from "@/hooks/useWhatsAppStatus";
import { Navigate } from "react-router-dom";
import { AppShell } from "@/components/layout/AppShell";
import { AdminUsers } from "@/components/admin/AdminUsers";
import { AdminSecurity } from "@/components/admin/AdminSecurity";
import { ChangePasswordCard } from "@/components/ChangePasswordCard";
import { AdminPricing } from "@/components/admin/AdminPricing";
import { AdminOperatorAlert } from "@/components/admin/AdminOperatorAlert";
import { AdminPayments } from "@/components/admin/AdminPayments";
import { AdminMarketing } from "@/components/admin/AdminMarketing";
import { AdminRevenueChart } from "@/components/admin/AdminRevenueChart";
import { AdminUserGrowth } from "@/components/admin/AdminUserGrowth";
import { AdminBotUsage } from "@/components/admin/AdminBotUsage";
import { AdminAiConfig } from "@/components/admin/AdminAiConfig";
import { AdminRateLimits } from "@/components/admin/AdminRateLimits";
import { AdminOpsConfig } from "@/components/admin/AdminOpsConfig";
import { AdminQueues } from "@/components/admin/AdminQueues";
import { AdminLogs } from "@/components/admin/AdminLogs";
import { AdminConsentLogs } from "@/components/admin/AdminConsentLogs";
import { AdminAnalytics } from "@/components/admin/AdminAnalytics";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/api";
import {
  Shield,
  Users,
  Crown,
  AlertTriangle,
  XCircle,
  DollarSign,
  TrendingDown,
  Activity,
  Clock,
  MessageCircle,
  LogOut,
  Loader2,
} from "lucide-react";

const Admin = () => {
  const { user } = useAuth();
  const { isAdmin, loading } = useIsAdmin();
  const { data: stats, isLoading: statsLoading, isError: statsError, refetch: refetchStats } = useAdminStats();
  const { data: wa, isLoading: waLoading, refetch: refetchWa } = useWhatsAppStatus();
  const { toast } = useToast();
  const [loggingOut, setLoggingOut] = useState(false);

  const handleLogout = async () => {
    // Desconectar derruba o bot para todos os clientes até parear de novo —
    // confirma antes.
    if (!window.confirm("Desconectar o número atual? O bot para de responder até você parear outro número com o novo QR.")) {
      return;
    }
    setLoggingOut(true);
    try {
      await api.whatsappLogout();
      toast({ title: "Sessão encerrada", description: "Um novo QR aparece aqui em instantes." });
      await refetchWa();
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Não consegui desconectar",
        description: err instanceof Error ? err.message : "Tente de novo.",
      });
    } finally {
      setLoggingOut(false);
    }
  };

  if (!user) return <Navigate to="/login" replace />;
  if (loading) return null;
  if (!isAdmin) return <Navigate to="/dashboard" replace />;

  const sub = stats?.subscription_stats;
  const churn = stats?.churn_stats;
  const health = stats?.system_health || [];

  const churnRate =
    sub && sub.total_users > 0
      ? (((churn?.churned_30d || 0) + (churn?.past_due_30d || 0)) /
          sub.total_users) *
        100
      : 0;

  const statusCards = [
    { label: "Ativos", count: sub?.active_count, icon: Crown, color: "text-green-500", bg: "bg-green-500/10" },
    { label: "Não pago", count: sub?.trial_count, icon: Clock, color: "text-blue-500", bg: "bg-blue-500/10" },
    { label: "Pagamento Pendente", count: sub?.past_due_count, icon: AlertTriangle, color: "text-amber-500", bg: "bg-amber-500/10" },
    { label: "Inativos", count: sub?.inactive_count, icon: XCircle, color: "text-muted-foreground", bg: "bg-muted" },
  ];

  return (
    <AppShell
      icon={Shield}
      eyebrow="Administração"
      breadcrumbLabel="Administração"
      title="Painel Administrativo"
      subtitle="Métricas do negócio, gestão de usuários e configurações do sistema."
    >
            {/* MRR + Churn Row */}
            {statsLoading ? (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 3 }).map((_, i) => (
                  <Skeleton key={i} className="h-32 rounded-lg" />
                ))}
              </div>
            ) : statsError ? (
              <Card>
                <CardContent className="flex flex-col items-center gap-3 py-10 text-center text-muted-foreground">
                  <AlertTriangle className="h-8 w-8 opacity-50" />
                  <p className="text-sm">Não consegui carregar os dados do painel.</p>
                  <Button variant="outline" size="sm" onClick={() => refetchStats()}>Tentar de novo</Button>
                </CardContent>
              </Card>
            ) : (
              <Tabs defaultValue="overview" className="space-y-6">
                <TabsList className="flex h-auto flex-wrap justify-start">
                  <TabsTrigger value="overview">Visão geral</TabsTrigger>
                  <TabsTrigger value="users">Usuários</TabsTrigger>
                  <TabsTrigger value="finance">Financeiro</TabsTrigger>
                  <TabsTrigger value="marketing">Marketing</TabsTrigger>
                  <TabsTrigger value="system">Sistema</TabsTrigger>
                </TabsList>

                {/* ---------------- Visão geral ---------------- */}
                <TabsContent value="overview" className="mt-0 space-y-6">
                <div className="grid gap-4 sm:grid-cols-2">
                  {/* Churn Rate */}
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                        <TrendingDown className="h-4 w-4 text-red-500" />
                        Churn Rate (30 dias)
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <p className="text-3xl font-bold text-foreground">
                        {churnRate.toFixed(1)}%
                      </p>
                      <p className="text-xs text-muted-foreground mt-1">
                        {(churn?.churned_30d || 0) + (churn?.past_due_30d || 0)} usuários perdidos / {sub?.total_users || 0} total
                      </p>
                    </CardContent>
                  </Card>

                  {/* Total Users */}
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                        <Users className="h-4 w-4 text-primary" />
                        Total de Usuários
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <p className="text-3xl font-bold text-foreground">
                        {sub?.total_users || 0}
                      </p>
                    </CardContent>
                  </Card>
                </div>

                {/* Status Cards Grid */}
                <div>
                  <h2 className="font-display text-lg font-bold text-foreground mb-3">
                    Status das Assinaturas
                  </h2>
                  <div className="stagger grid gap-3 grid-cols-2 sm:grid-cols-4">
                    {statusCards.map((card) => (
                      <Card key={card.label} className="surface-hover text-center">
                        <CardContent className="pt-4 pb-3">
                          <div className={`mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-full ${card.bg}`}>
                            <card.icon className={`h-5 w-5 ${card.color}`} />
                          </div>
                          <p className="font-display text-2xl font-bold tabular-nums text-foreground">
                            {card.count ?? 0}
                          </p>
                          <p className="text-xs text-muted-foreground mt-1">
                            {card.label}
                          </p>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                </div>

                <AdminUserGrowth />
                <AdminAnalytics />

                {/* Segurança da própria conta admin (o admin não acessa /profile) */}
                <ChangePasswordCard />
                </TabsContent>

                {/* ---------------- Usuários ---------------- */}
                <TabsContent value="users" className="mt-0">
                  <AdminUsers />
                </TabsContent>

                {/* ---------------- Financeiro ---------------- */}
                <TabsContent value="finance" className="mt-0 space-y-6">
                  <AdminPricing activeCount={sub?.paying_count ?? sub?.active_count ?? 0} />
                  <AdminRevenueChart />
                  <AdminPayments />
                </TabsContent>

                {/* ---------------- Marketing ---------------- */}
                <TabsContent value="marketing" className="mt-0 space-y-6">
                  <AdminMarketing />
                </TabsContent>

                {/* ---------------- Sistema ---------------- */}
                <TabsContent value="system" className="mt-0 space-y-6">

                {/* WhatsApp — status da ponte Baileys + QR de pareamento */}
                <div>
                  <h2 className="font-display text-lg font-bold text-foreground mb-3">
                    WhatsApp
                  </h2>
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="flex items-center justify-between text-sm font-medium text-muted-foreground">
                        <span className="flex items-center gap-2">
                          <MessageCircle className="h-4 w-4 text-green-500" />
                          Bot do WhatsApp
                        </span>
                        {waLoading ? null : (
                          <Badge
                            variant={
                              wa?.connected ? "default" : wa?.enabled ? "secondary" : "destructive"
                            }
                          >
                            {wa?.connected
                              ? "Conectado"
                              : wa?.enabled
                                ? "Aguardando pareamento"
                                : "Desabilitado"}
                          </Badge>
                        )}
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {waLoading ? (
                        <Skeleton className="h-24 rounded-lg" />
                      ) : !wa?.enabled ? (
                        <p className="text-sm text-muted-foreground">
                          O bot está desligado. Defina <code>WHATSAPP_ENABLED=true</code> em{" "}
                          <code>/etc/csa-infra/server.env</code> e reinicie o serviço com{" "}
                          <code>sudo systemctl restart csa-infra-api</code>.
                        </p>
                      ) : wa.connected ? (
                        <div className="space-y-3">
                          <div className="rounded-lg border bg-card p-3">
                            <p className="text-xs text-muted-foreground">Número do bot (o que os clientes acionam)</p>
                            <p className="font-mono text-lg font-bold text-foreground">
                              {wa.bot_number ?? "—"}
                            </p>
                          </div>
                          <p className="text-sm text-muted-foreground">
                            Bot pareado e recebendo mensagens. O cliente fala com o bot pelo botão
                            "Abrir conversa no WhatsApp" no painel dele — para ser reconhecido,
                            precisa ter telefone cadastrado em Meu Perfil e assinatura ativa.
                          </p>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={handleLogout}
                            disabled={loggingOut}
                          >
                            {loggingOut ? (
                              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            ) : (
                              <LogOut className="mr-2 h-4 w-4" />
                            )}
                            Desconectar e parear outro número
                          </Button>
                        </div>
                      ) : wa.qr ? (
                        <div className="flex flex-col items-center gap-3 py-2">
                          <div className="w-full rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                            <p className="text-sm text-foreground">
                              <strong>Escaneie com o chip do CSA-Infra+ Money</strong>, não com seu
                              WhatsApp pessoal. O número que parear aqui vira o bot e passa a
                              responder automaticamente a quem mandar mensagem para ele.
                            </p>
                          </div>
                          <img
                            src={wa.qr}
                            alt="QR Code para parear o WhatsApp"
                            className="h-56 w-56 rounded-lg border bg-white p-2"
                          />
                          <p className="text-center text-sm text-muted-foreground">
                            No celular do bot: <strong>WhatsApp → Aparelhos conectados → Conectar um
                            aparelho</strong> e aponte para este QR.
                          </p>
                          <p className="text-xs text-muted-foreground">
                            O código expira em poucos segundos e se renova sozinho.
                          </p>
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          Gerando o QR de pareamento... aguarde alguns segundos.
                        </p>
                      )}
                    </CardContent>
                  </Card>

                  <div className="mt-4">
                    <AdminOperatorAlert />
                  </div>
                </div>

                <AdminBotUsage />
                <AdminAiConfig />

                {/* System Health */}
                <div>
                  <h2 className="font-display text-lg font-bold text-foreground mb-3">
                    Saúde do Sistema
                  </h2>
                  {health.length === 0 ? (
                    <Card>
                      <CardContent className="py-6 text-center text-muted-foreground">
                        <Activity className="h-8 w-8 mx-auto mb-2 opacity-50" />
                        Nenhum serviço registrado. O bot enviará heartbeats quando estiver online.
                      </CardContent>
                    </Card>
                  ) : (
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {health.map((service) => {
                        const lastPing = new Date(service.last_ping);
                        const minutesAgo = Math.floor((Date.now() - lastPing.getTime()) / 60000);
                        const isOnline = minutesAgo <= 15;

                        return (
                          <Card key={service.service_name}>
                            <CardContent className="pt-4 pb-3">
                              <div className="flex items-center justify-between mb-2">
                                <span className="font-medium text-foreground text-sm">
                                  {service.service_name}
                                </span>
                                <Badge variant={isOnline ? "default" : "destructive"}>
                                  {isOnline ? "Online" : "Offline"}
                                </Badge>
                              </div>
                              <p className="text-xs text-muted-foreground">
                                Último ping: {minutesAgo < 1 ? "agora" : `${minutesAgo} min atrás`}
                              </p>
                            </CardContent>
                          </Card>
                        );
                      })}
                    </div>
                  )}
                </div>

                <AdminQueues />
                <AdminOpsConfig />
                <AdminConsentLogs />
                <AdminLogs />

                {/* Segurança — tentativas de manipulação da IA (só ameaças reais) */}
                <div>
                  <h2 className="font-display text-lg font-bold text-foreground mb-3">
                    Segurança
                  </h2>
                  <AdminSecurity />
                </div>
                <AdminRateLimits />
                </TabsContent>
              </Tabs>
            )}
    </AppShell>
  );
};

export default Admin;
