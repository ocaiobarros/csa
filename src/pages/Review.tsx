// REVISÃO — central de DECISÕES. Fila de needs_review agrupada por favorecido, com
// contexto suficiente para decidir sem sair da tela. Ao confirmar: o item SAI da fila
// com animação curta, o total atualiza ao vivo e aparece confirmação REVERSÍVEL (Desfazer).
// Preview de origem/comprovante no mesmo contexto. Cada decisão vira regra opcional.
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToastAction } from "@/components/ui/toast";
import { TransactionDetailDialog } from "@/components/dashboard/TransactionDetailDialog";
import { api, type ReviewGroup, type MovementClass } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { CheckCircle2, Sparkles, FileText, AlertTriangle, ArrowUpRight, ArrowDownLeft } from "lucide-react";

const CATEGORIES = ["Alimentação", "Transporte", "Moradia", "Saúde", "Educação", "Lazer", "Compras", "Assinaturas", "Pet", "Beleza", "Contas", "Salário", "Freelance", "Investimentos", "Vendas", "Reembolso", "PIX", "Outros"];
const CLASSES: { value: MovementClass; label: string }[] = [{ value: "expense", label: "Gasto" }, { value: "income", label: "Receita" }, { value: "transfer", label: "Transferência" }];
const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const Review = () => {
  const { user, loading } = useAuth();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [detailId, setDetailId] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const { data, isLoading } = useQuery({ queryKey: ["review"], queryFn: () => api.reviewQueue(), enabled: !!user });

  const groups = (data?.groups ?? []).filter((g) => !dismissed.has(g.groupkey));
  const totalPending = groups.reduce((s, g) => s + g.n, 0);
  const totalValue = groups.reduce((s, g) => s + Number(g.total), 0);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["review"] }); void qc.invalidateQueries({ queryKey: ["transactions"] }); void qc.invalidateQueries({ queryKey: ["dashboard"] }); };

  // IA sugere categorias para a fila (sugere e confirma): pré-preenche cada grupo com
  // a categoria provável — o usuário só confere e confirma. Não decide sozinha.
  const aiSuggest = useMutation({
    mutationFn: () => api.aiCategorize(),
    onSuccess: (r) => { refresh(); if (r.suggested > 0) toast({ title: `✨ IA sugeriu ${r.suggested} categoria(s) — confira e confirme` }); },
    onError: () => { /* IA indisponível → silencioso; o usuário ainda categoriza manualmente */ },
  });

  // AUTOMÁTICO: ao abrir a Revisão, a IA já sugere as categorias que ainda não têm
  // sugestão — sem precisar clicar. Roda uma vez por visita; o endpoint só processa
  // o que falta (e nada, se não houver pendências), então é barato.
  const autoRan = useRef(false);
  useEffect(() => {
    if (autoRan.current || !data?.groups?.length) return;
    if (data.groups.some((g) => !g.ai_category)) { autoRan.current = true; aiSuggest.mutate(); }
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  // TM-017: guarda de rota DEPOIS de todos os hooks (rules-of-hooks) — antes o
  // early-return ficava acima de useMutation/useRef/useEffect e podia derrubar a tela.
  if (!loading && !user) return <Navigate to="/login" replace />;

  const undo = (g: ReviewGroup) => {
    api.reviewUndo(g.ids).then(() => { setDismissed((s) => { const n = new Set(s); n.delete(g.groupkey); return n; }); refresh(); toast({ title: "Decisão desfeita — voltou para a fila" }); });
  };
  const onApplied = (g: ReviewGroup, category: string, ruleMsg?: string) => {
    setLeaving((s) => new Set(s).add(g.groupkey));
    setTimeout(() => { setDismissed((s) => new Set(s).add(g.groupkey)); refresh(); }, 320);
    toast({
      title: `${g.n} lançamento(s) → ${category}`, description: ruleMsg,
      action: <ToastAction altText="Desfazer" onClick={() => undo(g)}>Desfazer</ToastAction>,
    });
  };

  return (
    <AppShell icon={CheckCircle2} eyebrow="Decisões" title="Revisão"
      subtitle="Lançamentos que a importação não teve certeza. Decida por grupo — e nunca mais reveja os iguais.">
      {isLoading ? (
        <div className="space-y-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}</div>
      ) : totalPending === 0 ? (
        <EmptyState icon={CheckCircle2} title="Fila zerada 🎉" description="Nada esperando decisão. Novos lançamentos duvidosos aparecem aqui." />
      ) : (
        <div className="space-y-4">
          {/* Resumo AO VIVO */}
          <div className="surface flex flex-wrap items-center gap-x-8 gap-y-3 p-4">
            <div><p className="font-display text-3xl font-bold tabular-nums text-foreground">{totalPending}</p><p className="text-xs text-muted-foreground">a decidir</p></div>
            <div className="h-9 w-px bg-border" />
            <div><p className="font-display text-3xl font-bold tabular-nums text-foreground">{groups.length}</p><p className="text-xs text-muted-foreground">grupos por favorecido</p></div>
            <div className="h-9 w-px bg-border" />
            <div><p className="font-display text-3xl font-bold tabular-nums text-amber-600 dark:text-amber-400">{brl(totalValue)}</p><p className="text-xs text-muted-foreground">movimentado em revisão</p></div>
            <div className="ml-auto flex items-center gap-3">
              <p className="hidden max-w-[15rem] text-xs text-muted-foreground sm:block">A IA já sugere sozinha ao abrir — você só confere e confirma (vira regra p/ os próximos).</p>
              <Button size="sm" variant="outline" className="h-9 shrink-0" disabled={aiSuggest.isPending} onClick={() => aiSuggest.mutate()}>
                <Sparkles className="h-4 w-4" />{aiSuggest.isPending ? "IA analisando…" : "Sugerir de novo"}
              </Button>
            </div>
          </div>
          {groups.map((g) => (
            <GroupCard key={g.groupkey + "|" + (g.ai_category ?? "")} group={g} leaving={leaving.has(g.groupkey)} onOpen={setDetailId} onApplied={onApplied}
              onError={(m) => toast({ title: "Erro ao aplicar", description: m, variant: "destructive" })} />
          ))}
        </div>
      )}
      <TransactionDetailDialog id={detailId} open={detailId !== null} onClose={() => setDetailId(null)} />
    </AppShell>
  );
};

function GroupCard({ group, leaving, onOpen, onApplied, onError }: {
  group: ReviewGroup; leaving: boolean; onOpen: (id: string) => void; onApplied: (g: ReviewGroup, category: string, ruleMsg?: string) => void; onError: (m: string) => void;
}) {
  const [category, setCategory] = useState(group.ai_category ?? ""); // pré-preenche com a sugestão da IA, se houver
  const [mclass, setMclass] = useState<MovementClass>(group.type === "income" ? "income" : "expense");
  const [createRule, setCreateRule] = useState(true);
  const label = useMemo(() => (group.groupkey || group.sample_desc || "—").trim().replace(/\s+/g, " "), [group]);
  const isIncome = group.type === "income";

  const apply = useMutation({
    mutationFn: () => api.reviewApply({ ids: group.ids, category, movement_class: mclass, create_rule: createRule && label.length >= 2 ? { pattern: label } : undefined }),
    onSuccess: () => onApplied(group, category, createRule ? `Regra criada: "${label}" → ${category}` : undefined),
    onError: (e: Error) => onError(e.message),
  });

  return (
    <div className={`surface overflow-hidden p-4 transition-all duration-300 ${leaving ? "max-h-0 -translate-x-4 border-transparent p-0 opacity-0" : "max-h-[400px] opacity-100"}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${isIncome ? "bg-success/10 text-success" : "bg-destructive/10 text-destructive"}`}>{isIncome ? <ArrowDownLeft className="h-5 w-5" /> : <ArrowUpRight className="h-5 w-5" />}</span>
          <div className="min-w-0">
            <div className="flex items-center gap-2"><p className="truncate font-medium text-foreground">{label || "Sem descrição"}</p>{group.has_doc && <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {group.ai_category
                ? <Badge variant="outline" className="h-4 gap-1 px-1.5 text-[10px] text-primary"><Sparkles className="h-2.5 w-2.5" />IA sugeriu: {group.ai_category} — confira e confirme</Badge>
                : <Badge variant="outline" className="h-4 gap-1 px-1.5 text-[10px] text-amber-600"><AlertTriangle className="h-2.5 w-2.5" />Sem categoria confirmada</Badge>}
              <span>{group.n} lançamento(s) · <span className="font-medium text-foreground tabular-nums">{brl(Number(group.total))}</span> · {isIncome ? "entradas" : "saídas"}</span>
              <button className="underline hover:text-foreground" onClick={() => onOpen(group.sample_id)}>ver origem e comprovante</button>
            </div>
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Select value={category} onValueChange={setCategory}><SelectTrigger className="h-9 w-44"><SelectValue placeholder="Escolher categoria" /></SelectTrigger><SelectContent>{[...new Set([...(group.ai_category ? [group.ai_category] : []), ...CATEGORIES])].map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent></Select>
        <Select value={mclass} onValueChange={(v) => setMclass(v as MovementClass)}><SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger><SelectContent>{CLASSES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent></Select>
        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground"><Checkbox checked={createRule} onCheckedChange={(v) => setCreateRule(!!v)} /><Sparkles className="h-3.5 w-3.5" />Criar regra p/ os próximos</label>
        <Button size="sm" className="ml-auto h-9" disabled={!category || apply.isPending} onClick={() => apply.mutate()}>{apply.isPending ? "Aplicando…" : `Confirmar ${group.n}`}</Button>
      </div>
    </div>
  );
}

export default Review;
