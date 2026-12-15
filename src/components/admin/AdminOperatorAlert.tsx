import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { isValidPhoneNumber } from "react-phone-number-input";
import { api } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { PhoneField } from "@/components/PhoneField";
import { BellRing, Loader2, Send } from "lucide-react";

/**
 * Telefone (WhatsApp) que recebe os alertas de saúde do sistema: queda/retorno
 * do bot (watchdog) e o resumo diário de falhas. Deve ser um número do operador,
 * NÃO de um usuário comum. Vazio = alertas ficam só no log do painel.
 */
export function AdminOperatorAlert() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["admin-operator-phone"], queryFn: () => api.operatorPhone() });

  // Estado editável local (sincroniza quando os dados chegam). E.164 ou "".
  const [phone, setPhone] = useState<string>("");
  useEffect(() => {
    if (data) setPhone(data.phone ?? "");
  }, [data]);

  const saved = data?.phone ?? "";
  const invalid = phone !== "" && !isValidPhoneNumber(phone);
  const dirty = phone !== saved;

  const save = useMutation({
    mutationFn: () => api.updateOperatorPhone({ phone }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ["admin-operator-phone"] });
      toast({
        title: "Telefone de alertas salvo",
        description: res.phone ? `Alertas irão para ${res.phone}.` : "Alertas desativados (ficarão só no log).",
      });
    },
    onError: (err: unknown) =>
      toast({ variant: "destructive", title: "Não consegui salvar", description: err instanceof Error ? err.message : "Tente de novo." }),
  });

  const test = useMutation({
    mutationFn: () => api.whatsappTestSend({ phone: saved, text: "🧉 Teste de alerta do CSA-Infra+ Money. Se você recebeu isto de forma legível, os alertas de operador estão funcionando." }),
    onSuccess: (res) =>
      res.ok
        ? toast({ title: "Mensagem de teste enviada", description: `Confira o WhatsApp ${res.sent_to}.` })
        : toast({ variant: "destructive", title: "O bot não conseguiu enviar", description: "Verifique se o bot está conectado." }),
    onError: (err: unknown) =>
      toast({ variant: "destructive", title: "Falha no envio de teste", description: err instanceof Error ? err.message : "Tente de novo." }),
  });

  if (isLoading) return <Skeleton className="h-56 rounded-xl" />;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2">
            <BellRing className="h-4 w-4 text-primary" />
            Alertas de operador
          </span>
          {saved
            ? <Badge variant="default" className="font-normal">Ativo</Badge>
            : <Badge variant="secondary" className="font-normal">Desligado</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="operator-phone" className="text-xs">Telefone (WhatsApp) que recebe os alertas</Label>
          <PhoneField id="operator-phone" value={phone} onChange={(v) => setPhone(v ?? "")} invalid={invalid} disabled={save.isPending} />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => save.mutate()} disabled={save.isPending || invalid || !dirty} className="w-full sm:w-auto">
            {save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Salvar
          </Button>
          <Button
            variant="outline"
            onClick={() => test.mutate()}
            disabled={test.isPending || !saved}
            title={!saved ? "Salve um número primeiro" : "Envia uma mensagem de teste ao número salvo"}
            className="w-full sm:w-auto"
          >
            {test.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
            Enviar teste
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {saved
            ? <>Os alertas de saúde do sistema (queda/retorno do bot e resumo diário de falhas) vão para <strong>{saved}</strong>.</>
            : <>Nenhum número configurado: os alertas ficam <strong>só no log</strong> abaixo.</>}{" "}
          Use o número do operador, não de um usuário comum. Deixe vazio para não enviar.
        </p>
      </CardContent>
    </Card>
  );
}
