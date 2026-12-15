import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useQuery } from "@tanstack/react-query";
import { NewTransaction } from "@/hooks/useTransactions";
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, categoryMeta, withAlpha } from "@/lib/categories";
import { api } from "@/lib/api";

interface Props {
  onAdd: (tx: NewTransaction) => void;
  isPending: boolean;
}

export function AddTransactionDialog({ onAdd, isPending }: Props) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<"income" | "expense">("expense");
  const [status, setStatus] = useState<"realized" | "planned">("realized");
  const [category, setCategory] = useState("");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState<number | null>(null);
  const [date, setDate] = useState(new Date().toLocaleDateString("en-CA"));
  const [cardId, setCardId] = useState<string>("");

  const categories = type === "income" ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
  // Cartões só fazem sentido em despesa realizada (compra no cartão).
  const showCard = type === "expense" && status === "realized";
  const { data: cardsData } = useQuery({ queryKey: ["cards"], queryFn: () => api.listCards(), enabled: open });
  const cards = cardsData?.cards ?? [];

  const reset = () => {
    setType("expense");
    setStatus("realized");
    setCategory("");
    setDescription("");
    setAmount(null);
    setDate(new Date().toLocaleDateString("en-CA"));
    setCardId("");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!category || !amount || amount <= 0) return;
    onAdd({
      type,
      category,
      description: description || undefined,
      amount,
      transaction_date: date,
      status,
      due_date: status === "planned" ? date : null,
      card_id: showCard && cardId ? cardId : null,
    });
    reset();
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button className="bg-primary hover:bg-primary/90">
          <Plus className="mr-2 h-4 w-4" />
          Nova Transação
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display">Nova Transação</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex gap-2">
            <Button
              type="button"
              variant={type === "income" ? "default" : "outline"}
              className={type === "income" ? "bg-success hover:bg-success/90 flex-1" : "flex-1"}
              onClick={() => { setType("income"); setCategory(""); }}
            >
              Receita
            </Button>
            <Button
              type="button"
              variant={type === "expense" ? "default" : "outline"}
              className={type === "expense" ? "bg-destructive hover:bg-destructive/90 flex-1" : "flex-1"}
              onClick={() => { setType("expense"); setCategory(""); }}
            >
              Despesa
            </Button>
          </div>

          <div className="flex gap-2">
            <Button
              type="button"
              variant={status === "realized" ? "default" : "outline"}
              className="flex-1"
              onClick={() => setStatus("realized")}
              size="sm"
            >
              Realizado
            </Button>
            <Button
              type="button"
              variant={status === "planned" ? "default" : "outline"}
              className="flex-1"
              onClick={() => setStatus("planned")}
              size="sm"
            >
              Previsto ({type === "income" ? "A Receber" : "A Pagar"})
            </Button>
          </div>

          <div className="space-y-2">
            <Label>Categoria</Label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger>
                <SelectValue placeholder="Selecione..." />
              </SelectTrigger>
              <SelectContent>
                {categories.map((c) => {
                  const { icon: Icon, color } = categoryMeta(c);
                  return (
                    <SelectItem key={c} value={c}>
                      <span className="flex items-center gap-2">
                        <span
                          className="flex h-6 w-6 items-center justify-center rounded-md"
                          style={{ backgroundColor: withAlpha(color, 0.15), color }}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </span>
                        {c}
                      </span>
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label>Valor (R$)</Label>
            <MoneyInput placeholder="0,00" value={amount} onChange={setAmount} required />
          </div>

          <div className="space-y-2">
            <Label>Descrição (opcional)</Label>
            <Input
              placeholder="Ex: Almoço no restaurante"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={200}
            />
          </div>

          <div className="space-y-2">
            <Label>Data</Label>
            <Input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              required
            />
          </div>

          {showCard && cards.length > 0 && (
            <div className="space-y-2">
              <Label>Pagamento</Label>
              <Select value={cardId || "cash"} onValueChange={(v) => setCardId(v === "cash" ? "" : v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">Conta / débito / pix</SelectItem>
                  {cards.map((c) => (
                    <SelectItem key={c.id} value={c.id}>Cartão {c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {cardId && (
                <p className="text-xs text-muted-foreground">
                  Vai pra fatura do cartão — não sai do saldo até você pagar a fatura.
                </p>
              )}
            </div>
          )}

          <Button type="submit" className="w-full bg-primary hover:bg-primary/90" disabled={isPending}>
            {isPending ? "Salvando..." : "Salvar Transação"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
