import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SlidersHorizontal, Loader2 } from "lucide-react";

/** Config operacional editável: duração do trial e da carência (dias). */
export function AdminOpsConfig() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["admin-ops-config"], queryFn: () => api.adminOpsConfig() });

  const [trial, setTrial] = useState("");
  const [grace, setGrace] = useState("");
  useEffect(() => {
    if (data) { setTrial(String(data.trial_days)); setGrace(String(data.grace_days)); }
  }, [data]);

  const save = useMutation({
    mutationFn: () => api.adminUpdateOpsConfig({ trial_days: Number(trial) || 1, grace_days: Number(grace) || 0 }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin-ops-config"] });
      toast({ title: "Configuração salva", description: `Trial ${trial} dias · carência ${grace} dias.` });
    },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Não consegui salvar", description: e instanceof Error ? e.message : "Tente de novo." }),
  });

  if (isLoading) return <Skeleton className="h-48 rounded-xl" />;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><SlidersHorizontal className="h-4 w-4 text-primary" /> Regras da assinatura</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="trial-days" className="text-xs">Dias como "Não pago" antes de inativar</Label>
            <Input id="trial-days" type="number" min={1} inputMode="numeric" value={trial} onChange={(e) => setTrial(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="grace-days" className="text-xs">Carência após vencer (dias)</Label>
            <Input id="grace-days" type="number" min={0} inputMode="numeric" value={grace} onChange={(e) => setGrace(e.target.value)} />
          </div>
        </div>
        <Button onClick={() => save.mutate()} disabled={save.isPending} className="w-full sm:w-auto">
          {save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Salvar
        </Button>
        <p className="text-xs text-muted-foreground">
          Trial: dias que um cadastro criado como "trial" dura. Carência: dias que os dados ficam guardados
          após o vencimento antes de serem apagados (aviso e exclusão no ciclo de vida diário).
        </p>
      </CardContent>
    </Card>
  );
}
