import { useAuth } from "@/contexts/AuthContext";
import { Navigate, Link, useLocation } from "react-router-dom";
import { CheckCircle, Loader2 } from "lucide-react";
import { OpenWhatsAppButton } from "@/components/OpenWhatsAppButton";
import { trackEventOncePerSession } from "@/lib/analytics";
import { useEffect, useState } from "react";

// Exemplos curtos que ensinam o produto na hora (não sobrecarregar — 3 no máximo).
const EXAMPLES = [
  { emoji: "💸", text: '"Gastei 32 no almoço"' },
  { emoji: "💰", text: '"Recebi 2.500 de salário"' },
  { emoji: "📊", text: '"Quanto gastei com alimentação este mês?"' },
];

const PaymentSuccess = () => {
  const { user, profile, refreshProfile } = useAuth();
  const [checking, setChecking] = useState(true);
  // Benefício real (quando a ativação veio por cupom). Vem do state da navegação —
  // rótulo já pluralizado pelo backend; NUNCA hardcoded.
  const benefit = (useLocation().state as { benefit?: string; until?: string } | null) ?? null;

  useEffect(() => {
    // Poll profile to check if webhook already activated the subscription
    let attempts = 0;
    const interval = setInterval(async () => {
      await refreshProfile();
      attempts++;
      if (attempts >= 10) {
        clearInterval(interval);
        setChecking(false);
      }
    }, 3000);

    // Stop after profile shows active or timeout
    const timeout = setTimeout(() => {
      clearInterval(interval);
      setChecking(false);
    }, 30000);

    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [refreshProfile]);

  useEffect(() => {
    if (profile?.subscription_status === "active") {
      setChecking(false);
    }
  }, [profile]);

  const isActive = profile?.subscription_status === "active";

  // Re-checagem manual: se a ativação (webhook) chegar depois do polling automático
  // parar, o usuário pode forçar a atualização e ver o CTA sem precisar sair da tela.
  const [rechecking, setRechecking] = useState(false);
  const recheck = async () => {
    setRechecking(true);
    try {
      await refreshProfile();
    } finally {
      setRechecking(false);
    }
  };

  // Dispara "whatsapp_onboarding_shown" no máximo uma vez por sessão, quando a conta
  // fica utilizável e o CTA aparece. Sem PII.
  useEffect(() => {
    if (isActive) {
      trackEventOncePerSession(
        "whatsapp_onboarding_shown",
        { source: "payment_success" },
        "onb_shown_payment_success",
      );
    }
  }, [isActive]);

  if (!user) return <Navigate to="/login" replace />;

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-primary/5 via-background to-secondary/5 p-4">
      <div className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-brand-turquoise/20 blur-3xl" aria-hidden />
      <div className="pointer-events-none absolute -bottom-24 -right-24 h-80 w-80 rounded-full bg-secondary/20 blur-3xl" aria-hidden />
      <div className="surface relative z-10 w-full max-w-md animate-fade-in-up space-y-6 p-8 text-center">
        {isActive ? (
          <>
            <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-green-500/10">
              <CheckCircle className="h-10 w-10 text-green-500" />
            </div>
            <h1 className="font-display text-3xl font-bold text-foreground">
              {benefit?.benefit ? "Benefício ativado! 🧉" : "Sua conta está pronta! 🧉"}
            </h1>
            <p className="text-muted-foreground">
              {benefit?.benefit ? (
                <>
                  Você ganhou <b>{benefit.benefit}</b>
                  {benefit.until ? <> · acesso até <b>{new Date(benefit.until).toLocaleDateString("pt-BR")}</b></> : null}.
                  {" "}Agora é só chamar o CSA-Infra+ Money no WhatsApp.
                </>
              ) : (
                "Agora falta só uma coisa: comece a usar o CSA-Infra+ Money direto pelo WhatsApp. Registre gastos, receitas e consulte suas finanças conversando."
              )}
            </p>

            {/* CTA PRINCIPAL — na cara do usuário (§2). */}
            <OpenWhatsAppButton source="payment_success" />

            {/* Ensina o produto na hora, sem sobrecarregar (§9). */}
            <div className="space-y-1.5 text-left">
              <p className="text-center text-xs font-medium text-muted-foreground">Envie mensagens como:</p>
              <ul className="space-y-1">
                {EXAMPLES.map((ex) => (
                  <li key={ex.text} className="flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-sm text-foreground">
                    <span aria-hidden>{ex.emoji}</span>
                    <span>{ex.text}</span>
                  </li>
                ))}
              </ul>
            </div>

            <p className="text-xs text-muted-foreground">Leva menos de 10 segundos.</p>

            <Link to="/dashboard" className="inline-block text-sm font-medium text-primary hover:underline">
              Prefiro ir para o painel primeiro
            </Link>
          </>
        ) : (
          <>
            <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-[hsl(45,100%,58%)]/10">
              {checking ? (
                <Loader2 className="h-10 w-10 text-[hsl(45,100%,58%)] animate-spin" />
              ) : (
                <CheckCircle className="h-10 w-10 text-[hsl(45,100%,58%)]" />
              )}
            </div>
            <h1 className="font-display text-3xl font-bold text-foreground">
              {checking
                ? benefit?.benefit ? "Ativando seu benefício..." : "Processando pagamento..."
                : benefit?.benefit ? "Quase lá!" : "Pagamento recebido!"}
            </h1>
            <p className="text-muted-foreground">
              {benefit?.benefit
                ? "Estamos liberando seu acesso. Isso leva alguns segundos."
                : checking
                  ? "Estamos confirmando seu pagamento com o Mercado Pago. Isso pode levar alguns segundos."
                  : "Seu pagamento foi recebido. A ativação pode levar alguns minutos. Você receberá acesso completo em breve."}
            </p>
            <div className="flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={recheck}
                disabled={rechecking}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-primary px-8 text-sm font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {rechecking ? <><Loader2 className="h-4 w-4 animate-spin" /> Verificando...</> : "Já ativei — verificar novamente"}
              </button>
              <Link
                to="/dashboard"
                className="inline-block text-sm font-medium text-primary hover:underline"
              >
                Voltar ao Dashboard
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default PaymentSuccess;
