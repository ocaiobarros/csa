// Domínio de RECORRÊNCIAS (contas fixas). Fecha o ciclo: cada recorrência ativa gera
// UM lançamento no dia do mês, avança next_run_at para o próximo mês e marca a
// competência (last_generated_ym) — idempotente: nunca gera duas vezes o mesmo mês.
import type { PoolClient } from "pg";
import { query, one, withTransaction } from "../db";
import { logSystem } from "./syslog";
import { metrics } from "./metrics";
import { classify } from "../ai/categorize";

export interface Recurring {
  id: string;
  type: "income" | "expense";
  amount: number;
  category: string | null;
  day_of_month: number;
  description: string | null;
  recurrence_rule: string;
  next_run_at: string;
  active: boolean;
  last_generated_ym: string | null;
  created_at: string;
}

/** Próxima data de execução no dia `day` do mês, a partir de `from` (>= from). Ajusta
 *  para o último dia do mês quando o dia não existe (ex.: 31 em fevereiro). */
export function nextRunFrom(from: Date, day: number): Date {
  const d = new Date(from.getFullYear(), from.getMonth(), 1, 9, 0, 0, 0);
  const clamp = (y: number, m: number) => Math.min(day, new Date(y, m + 1, 0).getDate());
  let target = new Date(d.getFullYear(), d.getMonth(), clamp(d.getFullYear(), d.getMonth()), 9, 0, 0);
  if (target < from) { // já passou este mês → próximo mês
    const nm = new Date(d.getFullYear(), d.getMonth() + 1, 1);
    target = new Date(nm.getFullYear(), nm.getMonth(), clamp(nm.getFullYear(), nm.getMonth()), 9, 0, 0);
  }
  return target;
}

function ym(d: Date): string { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; }

/**
 * Gera os lançamentos das recorrências vencidas (next_run_at <= now). Idempotente e
 * seguro sob concorrência: um UPDATE condicional "reivindica" a recorrência (avança
 * next_run_at e grava a competência) ANTES de inserir o lançamento; se outro worker já
 * reivindicou, o rowCount é 0 e nada é gerado em duplicidade. Retorna nº gerado.
 */
export async function runRecurring(nowIso?: string): Promise<{ generated: number; scanned: number }> {
  const now = nowIso ? new Date(nowIso) : new Date();
  const due = (await query<Recurring>(
    `SELECT id, user_id, type, amount::float amount, category, day_of_month, description,
            recurrence_rule, next_run_at, active, last_generated_ym
       FROM public.recurring_transactions
      WHERE active AND next_run_at <= $1`, [now.toISOString()])).rows as (Recurring & { user_id: string })[];

  let generated = 0;
  for (const r of due) {
    const competencia = ym(new Date(r.next_run_at));
    const next = nextRunFrom(new Date(new Date(r.next_run_at).getTime() + 86_400_000), r.day_of_month);
    try {
      await withTransaction(async (client: PoolClient) => {
        // reivindica: só avança se a competência ainda não foi gerada (trava dupla geração).
        const claim = await client.query(
          `UPDATE public.recurring_transactions
              SET next_run_at = $2, last_generated_at = now(), last_generated_ym = $3, updated_at = now()
            WHERE id = $1 AND active AND next_run_at <= $4
              AND (last_generated_ym IS DISTINCT FROM $3)
            RETURNING id`,
          [r.id, next.toISOString(), competencia, now.toISOString()]);
        if (claim.rowCount === 0) return; // já gerado por outro worker

        const owner = (await one<{ full_name: string | null }>("SELECT full_name FROM public.profiles WHERE id=$1", [r.user_id]))?.full_name ?? null;
        const cls = classify(r.description ?? "", r.type, { ownerName: owner });
        const category = r.category || cls.category;
        const day = Math.min(r.day_of_month, new Date(Number(competencia.slice(0, 4)), Number(competencia.slice(5, 7)), 0).getDate());
        const txDate = `${competencia}-${String(day).padStart(2, "0")}`;
        // idempotência do ledger: chave estável por (recorrência, competência).
        const idem = `recurring:${r.id}:${competencia}`;
        await client.query(
          `INSERT INTO public.transactions
             (user_id, type, category, description, amount, transaction_date, source, idempotency_key,
              occurred_at, occurred_time_precision, imported_at,
              movement_class, category_status, category_source, category_confidence)
           VALUES ($1,$2::public.transaction_type,$3,$4,$5,$6::date,'recurring',$7, $6::timestamptz,'date',now(),
                   $2::text, 'confirmed', 'recurring', 1.0)
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
          [r.user_id, r.type, category, r.description ?? "Conta recorrente", r.amount, txDate, idem]);
        generated++;
      });
    } catch (e) {
      await logSystem("recurring", "error", "Falha ao gerar recorrência", { id: r.id, error: (e as Error).message }, r.user_id);
    }
  }
  metrics.counter("recurring_generated", generated);
  return { generated, scanned: due.length };
}
