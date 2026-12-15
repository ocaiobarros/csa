import { Wallet, CreditCard } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Transaction } from "@/hooks/useTransactions";
import { api } from "@/lib/api";

interface BalanceWidgetsProps {
  transactions: Transaction[];
}

// Saldo em conta (caixa) e fatura em aberto (passivo). O saldo em conta NÃO conta
// compras de cartão enquanto a fatura não é paga — é o que conserta a dupla
// contagem (compra + pagamento da fatura eram duas saídas).
export function BalanceWidgets({ transactions }: BalanceWidgetsProps) {
  // Saldo agregado no SERVIDOR, sobre TODO o histórico. A lista da tela traz só as
  // 200 mais recentes, então calcular aqui daria saldo errado com muitos
  // lançamentos. Enquanto carrega, usa o cálculo local (as 200) como aproximação.
  const { data: summary } = useQuery({
    queryKey: ["transactions-summary"],
    queryFn: () => api.transactionsSummary(),
    staleTime: 30_000,
  });

  const realized = transactions.filter((t) => t.status !== "planned");
  const countsCash = (t: Transaction) => t.cash_counted !== false;

  const saldoLocal = realized.reduce((sum, t) => {
    const amt = Number(t.amount);
    if (t.type === "income") return sum + amt;
    return countsCash(t) ? sum - amt : sum;
  }, 0);
  const faturaLocal = realized.reduce(
    (sum, t) => (t.type === "expense" && t.card_id && t.cash_counted === false ? sum + Number(t.amount) : sum),
    0
  );

  const saldoConta = summary?.saldo_conta ?? saldoLocal;
  const faturaAberta = summary?.fatura_aberta ?? faturaLocal;
  const hasCard = summary?.has_card ?? transactions.some((t) => t.card_id);

  const fmt = (v: number) =>
    v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  const widgets = [
    { title: "Saldo em conta", value: fmt(saldoConta), icon: Wallet, color: "text-primary", bg: "bg-primary/10", accent: "218 100% 33%" },
    ...(hasCard
      ? [{ title: "Fatura em aberto", value: fmt(faturaAberta), icon: CreditCard, color: "text-destructive", bg: "bg-destructive/10", accent: "0 84% 60%" }]
      : []),
  ];

  return (
    <div className="stagger grid gap-4 sm:grid-cols-2">
      {widgets.map((w) => (
        <div
          key={w.title}
          className="group relative overflow-hidden rounded-xl border border-border/70 bg-card p-5 shadow-sm transition-all duration-250 ease-smooth hover:shadow-lg hover:-translate-y-0.5"
        >
          {/* barra de acento no topo + brilho radial sutil no canto */}
          <div className="absolute inset-x-0 top-0 h-1" style={{ backgroundColor: `hsl(${w.accent})` }} />
          <div
            className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full opacity-10 blur-2xl transition-opacity group-hover:opacity-20"
            style={{ backgroundColor: `hsl(${w.accent})` }}
          />
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-muted-foreground">{w.title}</p>
            <div className={`rounded-lg p-2 ${w.bg}`}>
              <w.icon className={`h-4 w-4 ${w.color}`} />
            </div>
          </div>
          <p className="mt-3 font-display text-2xl font-bold tabular-nums tracking-tight text-foreground">
            {w.value}
          </p>
        </div>
      ))}
    </div>
  );
}
