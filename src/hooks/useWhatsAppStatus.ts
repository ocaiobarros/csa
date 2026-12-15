import { useQuery } from "@tanstack/react-query";
import { api, type WhatsAppStatus } from "@/lib/api";

export type { WhatsAppStatus };

export function useWhatsAppStatus() {
  return useQuery<WhatsAppStatus>({
    queryKey: ["whatsapp-status"],
    queryFn: () => api.whatsappStatus(),
    // O QR do Baileys expira em ~20s e é reemitido; enquanto não parear,
    // busca de 3 em 3s para a imagem na tela nunca ficar velha.
    refetchInterval: (query) => (query.state.data?.connected ? false : 3000),
  });
}
