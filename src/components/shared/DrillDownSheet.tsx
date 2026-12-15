// DrillDownSheet — o "abrir os lançamentos reais por trás de um número".
// Recebe um conjunto de filtros REAIS (TransactionFilters) e busca server-side via
// searchTransactions — nada de mock. Mostra total do recorte + a lista dos lançamentos
// que o formaram, cada linha abrindo a proveniência (TransactionDetailDialog).
// Reutilizado por Dashboard (blocos + barras do gráfico), Transações e Relatórios.
import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { TransactionDetailDialog } from "@/components/dashboard/TransactionDetailDialog";
import { categoryMeta } from "@/lib/categories";
import { api, type TransactionFilters } from "@/lib/api";
import { ArrowRight, Inbox, ArrowDownLeft, ArrowUpRight, ExternalLink } from "lucide-react";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dmy = (iso: string) => { const [y, m, d] = iso.split("-"); return `${d}/${m}`; };

export interface DrillContext {
  title: string;
  subtitle?: string;
  filters: TransactionFilters;
  /** rótulo do total (ex.: "Entradas brutas"); se ausente, usa soma assinada. */
  totalLabel?: string;
}

export function DrillDownSheet({ ctx, open, onClose }: { ctx: DrillContext | null; open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [detailId, setDetailId] = useState<string | null>(null);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["drilldown", ctx?.filters],
    queryFn: () => api.searchTransactions({ ...ctx!.filters, limit: 200 }),
    enabled: open && !!ctx,
    placeholderData: keepPreviousData,
  });
  const rows = data?.transactions ?? [];
  // amount vem do backend como string numérica — coage p/ Number (senão reduce concatena).
  const amt = (t: { amount: number | string }) => Number(t.amount);
  const total = rows.reduce((s, t) => s + (t.type === "income" ? amt(t) : -amt(t)), 0);
  const brutoIn = rows.filter((t) => t.type === "income").reduce((s, t) => s + amt(t), 0);
  const brutoOut = rows.filter((t) => t.type === "expense").reduce((s, t) => s + amt(t), 0);

  return (
    <>
      <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
          <SheetHeader className="border-b border-border/70 px-5 py-4 text-left">
            <SheetTitle className="text-base font-bold text-foreground">{ctx?.title}</SheetTitle>
            {ctx?.subtitle && <p className="text-xs text-muted-foreground">{ctx.subtitle}</p>}
            {!isLoading && !isError && (
              <div className="mt-2 flex items-center gap-4 text-sm">
                <span className="inline-flex items-center gap-1 text-success"><ArrowDownLeft className="h-3.5 w-3.5" />{brl(brutoIn)}</span>
                <span className="inline-flex items-center gap-1 text-destructive"><ArrowUpRight className="h-3.5 w-3.5" />{brl(brutoOut)}</span>
                <span className="ml-auto tabular-nums text-muted-foreground">{rows.length} lançamento(s)</span>
              </div>
            )}
          </SheetHeader>

          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            {isLoading ? (
              <div className="space-y-2">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
            ) : isError ? (
              <EmptyState icon={Inbox} title="Não consegui carregar" description="Houve um erro ao buscar os lançamentos."
                action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
            ) : rows.length === 0 ? (
              <EmptyState icon={Inbox} title="Nenhum lançamento" description="Nada compõe este número no período/filtro atual." />
            ) : (
              <ul className="space-y-1.5">
                {rows.map((t) => {
                  const meta = categoryMeta(t.category);
                  const Icon = meta.icon;
                  return (
                    <li key={t.id}>
                      <button type="button" onClick={() => setDetailId(t.id)}
                        className="group flex w-full items-center gap-3 rounded-xl border border-transparent px-2.5 py-2 text-left transition-colors hover:border-border/70 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: `${meta.color}1a`, color: meta.color }}>
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">{t.description || t.category}</span>
                          <span className="block truncate text-xs text-muted-foreground">{t.category} · {dmy(t.transaction_date)}</span>
                        </span>
                        <span className={`shrink-0 text-sm font-semibold tabular-nums ${t.type === "income" ? "text-success" : "text-foreground"}`}>
                          {t.type === "income" ? "+" : "−"}{brl(amt(t))}
                        </span>
                      </button>
                    </li>
                  );
                })}
                {data && data.total > rows.length && (
                  <li className="px-2.5 pt-1 text-center text-xs text-muted-foreground">
                    mostrando {rows.length} de {data.total} — refine na página de Transações
                  </li>
                )}
              </ul>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-border/70 px-5 py-3">
            <span className="text-sm text-muted-foreground">Resultado do recorte</span>
            <span className={`text-base font-bold tabular-nums ${total >= 0 ? "text-success" : "text-destructive"}`}>{total >= 0 ? "+" : ""}{brl(total)}</span>
          </div>
          <div className="border-t border-border/70 px-5 py-3">
            <Button variant="outline" size="sm" className="w-full" onClick={() => { onClose(); navigate("/transacoes"); }}>
              Abrir em Transações <ExternalLink className="ml-1.5 h-3.5 w-3.5" />
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <TransactionDetailDialog id={detailId} open={!!detailId} onClose={() => setDetailId(null)} />
    </>
  );
}
