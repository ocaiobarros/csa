import { Trash2, ArrowUpRight } from "lucide-react";
import { Transaction } from "@/hooks/useTransactions";
import { Button } from "@/components/ui/button";
import { categoryMeta, withAlpha } from "@/lib/categories";
import { fmtDayMonth, fmtTime } from "@/lib/utils";

interface Props {
  transactions: Transaction[];
  onDelete: (id: string) => void;
  isDeleting: boolean;
}

export function RecentTransactions({ transactions, onDelete, isDeleting }: Props) {
  // "Recentes" = adicionados por último (created_at), não por data. Sem isso, as
  // parcelas previstas de datas futuras (cartão) subiam ao topo e escondiam os
  // lançamentos reais recentes.
  const recent = [...transactions]
    .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))
    .slice(0, 10);

  const fmt = (v: number) =>
    v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  return (
    <div className="surface p-5">
      <div className="mb-4 flex items-center justify-between">
        <h3 className="font-display text-lg font-semibold text-foreground">
          Transações Recentes
        </h3>
        {recent.length > 0 && (
          <span className="text-xs text-muted-foreground">últimos {recent.length} lançamentos</span>
        )}
      </div>
      {recent.length === 0 ? (
        <p className="text-sm text-muted-foreground py-8 text-center">
          Nenhuma transação ainda. Adicione a primeira! 🧉
        </p>
      ) : (
        <div className="stagger space-y-2.5">
          {recent.map((t) => {
            // Receita usa sempre a seta de entrada (verde); despesa usa o ícone
            // da categoria com a cor dela — é o que dá a "cara" de cada gasto.
            const meta = categoryMeta(t.category);
            const isIncome = t.type === "income";
            const isPix = t.category === "PIX";
            // PIX mostra o ícone próprio (mesmo sendo receita); demais receitas
            // seguem com a seta verde de entrada.
            const Icon = isPix ? meta.icon : isIncome ? ArrowUpRight : meta.icon;
            const tint = isPix ? meta.color : isIncome ? "hsl(var(--secondary))" : meta.color;
            return (
            <div
              key={t.id}
              className="flex items-center justify-between rounded-xl border border-border/70 px-4 py-3 shadow-xs transition-all duration-200 ease-smooth hover:border-border hover:shadow-sm"
            >
              <div className="flex items-center gap-3">
                <div
                  className="flex h-9 w-9 items-center justify-center rounded-lg"
                  style={{ backgroundColor: withAlpha(isIncome ? "#16a34a" : meta.color, 0.12), color: tint }}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <div>
                  <p className="text-sm font-medium text-foreground">
                    {t.category}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t.description || "—"} · {fmtDayMonth(t.transaction_date)}
                    {/* Hora só quando é a hora REAL da transação (precisão 'second').
                        Nunca mostra a hora de importação (created_at). */}
                    {t.occurred_time_precision === "second" && fmtTime(t.occurred_at) && `, ${fmtTime(t.occurred_at)}`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span
                  className={`font-display text-sm font-semibold tabular-nums ${
                    t.type === "income" ? "text-success" : "text-destructive"
                  }`}
                >
                  {t.type === "income" ? "+" : "-"}
                  {fmt(Number(t.amount))}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-muted-foreground hover:text-destructive"
                  onClick={() => onDelete(t.id)}
                  disabled={isDeleting}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
