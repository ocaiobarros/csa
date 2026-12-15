import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type Transaction as ApiTransaction } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";

export interface Transaction {
  id: string;
  user_id?: string;
  type: "income" | "expense";
  category: string;
  description: string | null;
  amount: number;
  transaction_date: string;
  created_at: string;
  status?: "realized" | "planned";
  due_date?: string | null;
  card_id?: string | null;
  cash_counted?: boolean;
  occurred_at?: string | null;
  occurred_time_precision?: "second" | "date" | null;
  movement_class?: "expense" | "income" | "transfer" | "needs_review" | null;
  category_status?: "legacy" | "auto" | "needs_review" | "confirmed" | null;
}

export interface NewTransaction {
  type: "income" | "expense";
  category: string;
  description?: string;
  amount: number;
  transaction_date: string;
  status?: "realized" | "planned";
  due_date?: string | null;
  card_id?: string | null;
}

// Normaliza amount (a API devolve numeric como string) para número.
function normalize(t: ApiTransaction): Transaction {
  return { ...t, amount: Number(t.amount) };
}

export function useTransactions() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const transactionsQuery = useQuery({
    queryKey: ["transactions", user?.id],
    queryFn: async () => {
      const { transactions } = await api.listTransactions();
      return transactions.map(normalize);
    },
    enabled: !!user,
  });

  const addTransaction = useMutation({
    mutationFn: async (tx: NewTransaction) => {
      const { transaction, card_alert } = await api.createTransaction(tx);
      return { transaction: normalize(transaction), cardAlert: card_alert ?? null };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["transactions-summary"] });
      queryClient.invalidateQueries({ queryKey: ["cards"] });
    },
  });

  const deleteTransaction = useMutation({
    mutationFn: async (id: string) => {
      await api.deleteTransaction(id);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["transactions"] });
      queryClient.invalidateQueries({ queryKey: ["transactions-summary"] });
    },
  });

  return {
    transactions: transactionsQuery.data ?? [],
    isLoading: transactionsQuery.isLoading,
    addTransaction,
    deleteTransaction,
  };
}
