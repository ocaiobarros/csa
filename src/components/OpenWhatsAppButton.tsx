// CTA reutilizável para abrir a conversa oficial do bot no WhatsApp.
//
// - Abre o deep link oficial wa.me (celular → app; desktop → WhatsApp Web/app).
// - NÃO redireciona sozinho: é um <a> que o usuário clica conscientemente (§10).
// - Verde oficial do WhatsApp (#25D366), ícone de marca, alvo de toque adequado (§11).
// - Registra o evento de analytics "whatsapp_cta_clicked" no clique (sem PII).

import { whatsappUrl, WHATSAPP_DEFAULT_MESSAGE } from "@/lib/whatsapp";
import { trackEvent } from "@/lib/analytics";
import { WhatsAppIcon } from "@/components/WhatsAppIcon";
import { cn } from "@/lib/utils";

export function OpenWhatsAppButton({
  message = WHATSAPP_DEFAULT_MESSAGE,
  source,
  label = "Abrir CSA-Infra+ Money no WhatsApp",
  size = "lg",
  className,
}: {
  /** Texto pré-preenchido (não enviado automaticamente). */
  message?: string;
  /** Rótulo de origem para analytics — SEM PII (ex.: "payment_success"). */
  source: string;
  label?: string;
  size?: "lg" | "md";
  className?: string;
}) {
  return (
    <a
      href={whatsappUrl(message)}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="open-whatsapp"
      onClick={() => trackEvent("whatsapp_cta_clicked", { source })}
      className={cn(
        "inline-flex w-full items-center justify-center gap-3 rounded-xl bg-[#25D366] font-bold text-white shadow-md ring-offset-background transition-all duration-200 hover:bg-[#1ebe5a] hover:shadow-lg active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25D366] focus-visible:ring-offset-2",
        size === "lg" ? "px-6 py-4 text-base sm:text-lg" : "px-4 py-3 text-sm",
        className,
      )}
    >
      <WhatsAppIcon className={size === "lg" ? "h-6 w-6 shrink-0" : "h-5 w-5 shrink-0"} />
      {label}
    </a>
  );
}
