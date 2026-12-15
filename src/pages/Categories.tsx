// Gestão de CATEGORIAS (paridade MF-008). As palavras-chave das categorias personalizadas
// alimentam a classificação automática dos lançamentos. CRUD real ligado a /api/categories.
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { useConfirm } from "@/hooks/useConfirm";
import { SubscriptionBanner } from "@/components/dashboard/SubscriptionBanner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { api, type UserCategory } from "@/lib/api";
import { Tag, Plus, Trash2, Loader2, Sparkles, Lock } from "lucide-react";

const Categories = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [type, setType] = useState<"income" | "expense">("expense");
  const [keywords, setKeywords] = useState("");

  const { data, isLoading, isError, refetch } = useQuery({ queryKey: ["categories"], queryFn: () => api.listCategories(), enabled: !!user });
  const invalidate = () => void qc.invalidateQueries({ queryKey: ["categories"] });
  const fail = (e: unknown) => toast({ variant: "destructive", title: "Deu ruim", description: e instanceof Error ? e.message : "Tente de novo." });

  const create = useMutation({
    mutationFn: () => api.createCategory({ name: name.trim(), type, keywords: keywords.split(",").map((k) => k.trim()).filter(Boolean) }),
    onSuccess: () => { setName(""); setKeywords(""); invalidate(); toast({ title: "Categoria criada", description: "As palavras-chave já valem para os próximos lançamentos." }); },
    onError: fail,
  });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteCategory(id), onSuccess: () => { invalidate(); toast({ title: "Categoria removida" }); }, onError: fail });
  const { confirm, dialog } = useConfirm();
  const askRemove = (id: string) => confirm({ title: "Excluir esta categoria?", description: "Lançamentos existentes não são apagados, mas perdem a associação.", onConfirm: () => remove.mutate(id) });

  if (!user) return <Navigate to="/login" replace />;
  const cats = data?.categories ?? [];
  const expense = cats.filter((c) => c.type === "expense");
  const income = cats.filter((c) => c.type === "income");

  return (
    <AppShell icon={Tag} eyebrow="Financeiro" title="Categorias"
      subtitle="Personalize suas categorias — as palavras-chave ensinam o CSA-Infra+ a classificar sozinho."
      banner={<SubscriptionBanner />}>

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Nova categoria</CardTitle></CardHeader>
        <CardContent>
          <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[auto_1fr_2fr_auto]"
            onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate(); }}>
            <Select value={type} onValueChange={(v) => setType(v as "income" | "expense")}>
              <SelectTrigger className="lg:w-32"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="expense">Despesa</SelectItem><SelectItem value="income">Receita</SelectItem></SelectContent>
            </Select>
            <Input placeholder="Nome (ex.: Cripto)" value={name} onChange={(e) => setName(e.target.value)} />
            <Input placeholder="Palavras-chave separadas por vírgula (ex.: binance, foxbit)" value={keywords} onChange={(e) => setKeywords(e.target.value)} />
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="mr-1.5 h-4 w-4" />Criar</>}
            </Button>
          </form>
          <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Sparkles className="h-3.5 w-3.5" /> As palavras-chave classificam automaticamente os próximos lançamentos que as contiverem.
          </p>
        </CardContent>
      </Card>

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-64 rounded-xl" />)}</div>
      ) : isError ? (
        <EmptyState icon={Tag} title="Não consegui carregar" description="Houve um erro ao buscar suas categorias."
          action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <Group title="Despesas" cats={expense} onRemove={(id) => askRemove(id)} />
          <Group title="Receitas" cats={income} onRemove={(id) => askRemove(id)} />
        </div>
      )}
      {dialog}
    </AppShell>
  );
};

function Group({ title, cats, onRemove }: { title: string; cats: UserCategory[]; onRemove: (id: string) => void }) {
  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle className="flex items-center justify-between text-sm"><span>{title}</span><Badge variant="secondary" className="tabular-nums">{cats.length}</Badge></CardTitle></CardHeader>
      <CardContent className="space-y-2">
        {cats.length === 0 ? <p className="py-4 text-center text-sm text-muted-foreground">Nenhuma.</p> : cats.map((c) => (
          <div key={c.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 p-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: c.color || "hsl(var(--muted-foreground))" }} />
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 truncate text-sm font-medium text-foreground">
                  {c.name}
                  {c.is_default && <Lock className="h-3 w-3 text-muted-foreground" aria-label="padrão" />}
                </p>
                {c.keywords && c.keywords.length > 0 && (
                  <p className="truncate text-xs text-muted-foreground">{c.keywords.slice(0, 5).join(", ")}{c.keywords.length > 5 ? "…" : ""}</p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {!!c.usage_count && c.usage_count > 0 && <Badge variant="outline" className="h-4 px-1.5 text-[10px] tabular-nums">{c.usage_count}</Badge>}
              {!c.is_default && (
                <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive" title="Remover" onClick={() => onRemove(c.id)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

export default Categories;
