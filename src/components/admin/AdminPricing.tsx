import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DollarSign, Loader2, Wallet } from "lucide-react";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Preço e taxa configuráveis + prévia automática do líquido e do MRR.
 * `activeCount` vem das estatísticas para calcular o MRR bruto/líquido.
 */
export function AdminPricing({ activeCount }: { activeCount: number }) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["admin-settings"], queryFn: () => api.adminSettings() });

  // Estado editável local (sincroniza quando os dados chegam).
  const [price, setPrice] = useState("");
  const [feePercent, setFeePercent] = useState("");
  const [feeFixed, setFeeFixed] = useState("");
  useEffect(() => {
    if (data) {
      setPrice(String(data.price));
      setFeePercent(String(data.feePercent));
      setFeeFixed(String(data.feeFixed));
    }
  }, [data]);

  const num = (s: string) => {
    const n = Number(s.replace(",", "."));
    return Number.isFinite(n) && n >= 0 ? n : 0;
  };
  const p = num(price), fp = num(feePercent), ff = num(feeFixed);
  const feePerSale = (p * fp) / 100 + ff;
  const netPerSale = Math.max(0, p - feePerSale);
  const mrrBruto = activeCount * p;
  const mrrLiquido = activeCount * netPerSale;

  const save = useMutation({
    mutationFn: () => api.updateAdminSettings({ price: p, feePercent: fp, feeFixed: ff }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["admin-settings"] });
      toast({ title: "Preço e taxa salvos", description: `Líquido por assinante: ${brl(netPerSale)}` });
    },
    onError: (err: unknown) =>
      toast({ variant: "destructive", title: "Não consegui salvar", description: err instanceof Error ? err.message : "Tente de novo." }),
  });

  if (isLoading) return <Skeleton className="h-56 rounded-xl" />;

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {/* Configuração */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <DollarSign className="h-4 w-4 text-primary" />
            Preço &amp; taxa do Mercado Pago
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="price" className="text-xs">Preço (R$)</Label>
              <Input id="price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fp" className="text-xs">Taxa MP (%)</Label>
              <Input id="fp" inputMode="decimal" value={feePercent} onChange={(e) => setFeePercent(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ff" className="text-xs">Taxa fixa (R$)</Label>
              <Input id="ff" inputMode="decimal" value={feeFixed} onChange={(e) => setFeeFixed(e.target.value)} />
            </div>
          </div>
          <Button onClick={() => save.mutate()} disabled={save.isPending} className="w-full sm:w-auto">
            {save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Salvar
          </Button>
          <p className="text-xs text-muted-foreground">
            A taxa você confere uma vez no seu painel do Mercado Pago (Custos). O PIX costuma ficar em ~0,99%.
          </p>
        </CardContent>
      </Card>

      {/* Prévia do líquido */}
      <Card className="border-primary/20 bg-gradient-to-br from-primary/5 to-transparent">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Wallet className="h-4 w-4 text-primary" />
            Prévia do líquido
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="rounded-lg border bg-card p-3">
            <p className="text-xs text-muted-foreground">Por assinante</p>
            <div className="mt-1 flex items-end justify-between gap-2">
              <span className="text-2xl font-bold text-foreground">{brl(netPerSale)}</span>
              <span className="text-xs text-muted-foreground">líquido</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {brl(p)} − {brl(feePerSale)} de taxa ({fp.toLocaleString("pt-BR")}%{ff > 0 ? ` + ${brl(ff)}` : ""})
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border bg-card p-3">
              <p className="text-xs text-muted-foreground">MRR contratado (bruto)</p>
              <p className="text-lg font-bold text-foreground">{brl(mrrBruto)}</p>
            </div>
            <div className="rounded-lg border bg-card p-3">
              <p className="text-xs text-muted-foreground">MRR contratado (líquido)</p>
              <p className="text-lg font-bold text-primary">{brl(mrrLiquido)}</p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {activeCount} assinante(s) pagante(s). MRR <b>contratado</b> (pagantes × preço) —
            não é receita recebida; concilie com o Mercado Pago.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
