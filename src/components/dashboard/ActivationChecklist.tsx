import { useEffect } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CheckCircle2, Circle, ArrowRight, Rocket } from "lucide-react";
import { OpenWhatsAppButton } from "@/components/OpenWhatsAppButton";
import { trackEventOncePerSession } from "@/lib/analytics";

/**
 * Guia de primeira vitória: enquanto o cliente novo não completou os passos
 * essenciais (telefone → assinatura → primeiro lançamento), mostra um checklist
 * no topo do dashboard. Some sozinho quando tudo está feito.
 *
 * Quando a conta já está ATIVA (o bot passa a responder) mas ainda não houve o
 * primeiro lançamento, destaca o CTA "Abrir no WhatsApp" — este é o momento certo
 * do onboarding pelo bot. `hasTransactions` é o sinal confiável de "já usou o bot"
 * (some o card sem tracking extra).
 */
export function ActivationChecklist({ hasTransactions }: { hasTransactions: boolean }) {
  const { profile } = useAuth();
  const hasPhone = !!profile?.phone_number;
  const isActive = profile?.subscription_status === "active";
  const showWhatsAppCta = isActive && !hasTransactions;

  // Dispara "whatsapp_onboarding_shown" no máximo uma vez por sessão quando o CTA do
  // bot aparece aqui.
  useEffect(() => {
    if (showWhatsAppCta) {
      trackEventOncePerSession(
        "whatsapp_onboarding_shown",
        { source: "dashboard" },
        "onb_shown_dashboard",
      );
    }
  }, [showWhatsAppCta]);

  if (hasPhone && isActive && hasTransactions) return null;

  const steps: Array<{ ok: boolean; label: string; hint: string; to?: string }> = [
    { ok: hasPhone, label: "Cadastre seu WhatsApp", hint: "É por ele que o bot te reconhece.", to: "/profile" },
    { ok: isActive, label: "Ative sua assinatura", hint: "Libera o bot no WhatsApp.", to: "/pay-pix" },
    { ok: hasTransactions, label: "Registre seu primeiro lançamento", hint: 'Manda "gastei 50 no mercado" pro bot — ou adicione aqui em cima.' },
  ];
  const nextIdx = steps.findIndex((s) => !s.ok);

  return (
    <Card className="border-primary/20 bg-gradient-to-br from-primary/5 to-transparent">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Rocket className="h-5 w-5 text-primary" />
          Comece por aqui 🧉
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {steps.map((s, i) => {
          const isNext = i === nextIdx;
          const inner = (
            <div className={`flex items-start gap-3 rounded-lg border p-3 ${isNext ? "border-primary/40 bg-primary/5" : "border-transparent"}`}>
              {s.ok ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-green-500" /> : <Circle className={`mt-0.5 h-5 w-5 shrink-0 ${isNext ? "text-primary" : "text-muted-foreground"}`} />}
              <div className="min-w-0 flex-1">
                <p className={`text-sm font-medium ${s.ok ? "text-muted-foreground line-through" : "text-foreground"}`}>{s.label}</p>
                {!s.ok && <p className="text-xs text-muted-foreground">{s.hint}</p>}
              </div>
              {!s.ok && s.to && isNext && <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-primary" />}
            </div>
          );
          return !s.ok && s.to ? (
            <Link key={s.label} to={s.to} className="block transition-opacity hover:opacity-80">{inner}</Link>
          ) : (
            <div key={s.label}>{inner}</div>
          );
        })}

        {/* Conta ativa + sem primeiro lançamento → conduz direto ao bot (§16). */}
        {showWhatsAppCta && (
          <div className="pt-1">
            <OpenWhatsAppButton source="dashboard" label="Começar pelo WhatsApp" size="md" />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
