import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ShieldAlert, ShieldCheck } from "lucide-react";

const KIND_LABEL: Record<string, string> = {
  ignorar_instrucoes: "Tentou ignorar as instruções",
  esquecer_regras: "Tentou apagar as regras",
  extrair_prompt: "Tentou extrair o prompt",
  trocar_papel: "Tentou trocar o papel da IA",
  jailbreak: "Jailbreak",
  injecao_codigo: "Injeção de código/SQL",
};

function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    timeZone: "America/Campo_Grande",
  });
}

/**
 * Painel de segurança: só ameaças REAIS que o detector do bot sinalizou
 * (prompt-injection / jailbreak). Fica vazio no dia a dia — o que é bom sinal.
 */
export function AdminSecurity() {
  const { data, isLoading } = useQuery({
    queryKey: ["admin-security"],
    queryFn: () => api.adminSecurity(),
    refetchInterval: 60_000,
  });
  const events = data?.events ?? [];

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          {events.length ? (
            <ShieldAlert className="h-4 w-4 text-destructive" />
          ) : (
            <ShieldCheck className="h-4 w-4 text-primary" />
          )}
          Segurança da IA
          {!isLoading && events.length > 0 && (
            <Badge variant="destructive" className="ml-1">{events.length}</Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-16 rounded-lg" />
        ) : events.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            Nenhuma tentativa de manipulação detectada. Tudo tranquilo por aqui. 🧉
          </p>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              Mensagens que tentaram manipular a IA — foram bloqueadas (caminho determinístico, sem IA) e registradas.
            </p>
            {events.map((e) => (
              <div key={e.id} className="rounded-lg border border-destructive/20 bg-destructive/5 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-foreground">
                    {KIND_LABEL[e.metadata?.kind || ""] || "Tentativa suspeita"}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {e.metadata?.phone_number || "número desconhecido"} · {fmtWhen(e.created_at)}
                  </span>
                </div>
                {e.metadata?.snippet && (
                  <p className="mt-1 truncate font-mono text-xs text-muted-foreground">“{e.metadata.snippet}”</p>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
