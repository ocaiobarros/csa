import { useAuth } from "@/contexts/AuthContext";
import { useNavigate } from "react-router-dom";
import { Crown } from "lucide-react";
import { Button } from "@/components/ui/button";

export const SubscriptionBanner = () => {
  const { profile } = useAuth();
  const navigate = useNavigate();

  if (profile?.subscription_status === "active") return null;

  const statusLabels: Record<string, string> = {
    trial: "Sua conta está criada — falta só o pagamento para liberar o bot.",
    past_due: "⚠️ Seu pagamento está pendente.",
    inactive: "Sua assinatura está inativa.",
  };

  const statusMessage = statusLabels[profile?.subscription_status || "trial"] || "Assine para ter acesso completo.";

  const handleSubscribe = () => {
    // Fluxo nativo: gera um PIX na nossa própria tela (sem recorrência do MP).
    navigate("/pay-pix");
  };

  return (
    <div className="relative overflow-hidden rounded-xl border border-[hsl(45,100%,58%)]/30 bg-gradient-to-r from-[hsl(45,100%,58%)]/10 via-[hsl(45,100%,62%)]/5 to-transparent p-4 md:p-5">
      <div className="absolute -right-6 -top-6 h-24 w-24 rounded-full bg-[hsl(45,100%,58%)]/10 blur-2xl" />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[hsl(45,100%,58%)]/20">
            <Crown className="h-5 w-5 text-[hsl(45,90%,40%)]" />
          </div>
          <div>
            <p className="font-display font-bold text-foreground">
              Desbloqueie o Plano Ouro 🧉
            </p>
            <p className="text-sm text-muted-foreground">
              {statusMessage} Acesse o bot WhatsApp, relatórios avançados e muito mais.
            </p>
          </div>
        </div>
        <Button
          onClick={handleSubscribe}
          className="shrink-0 bg-[hsl(45,100%,58%)] font-bold text-[hsl(40,65%,12%)] hover:bg-[hsl(45,95%,50%)] shadow-md"
        >
          Assinar Agora
        </Button>
      </div>
    </div>
  );
};
