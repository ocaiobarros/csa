// Seed de DEMONSTRAÇÃO isolado (para screenshots). Cria um usuário removível com dados
// realistas. Imprime o user_id + um JWT válido. Não toca nenhum usuário real.
import { randomUUID, createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import { query, one, pool } from "../src/db";
import { config } from "../src/config";

const EMAIL = "demo+screenshots@example.invalid";

(async () => {
  // limpa demo anterior (idempotente)
  const prev = await one<{ id: string }>(`SELECT id FROM users WHERE email=$1`, [EMAIL]);
  if (prev) {
    for (const t of ["recurring_transactions", "transactions", "charges", "credit_cards", "card_invoices", "tasks", "projects", "documents", "profiles"]) {
      const col = t === "profiles" ? "id" : "user_id";
      await query(`DELETE FROM public.${t} WHERE ${col}=$1`, [prev.id]).catch(() => {});
    }
    await query(`DELETE FROM users WHERE id=$1`, [prev.id]);
  }
  const u = await one<{ id: string }>(`INSERT INTO users (email,password_hash) VALUES ($1,'x') RETURNING id`, [EMAIL]);
  const uid = u!.id;
  await query(`INSERT INTO profiles (id, full_name, cpf, phone_number, opening_balance, subscription_status, next_billing_date, created_at)
    VALUES ($1,'Ana Beatriz Souza','12345678909','+5567988887777',1500,'active', (now()+interval '20 days')::date, now()-interval '3 months')`, [uid]);

  // transações variadas (categorias, classes, uma pendente, uma transferência)
  const tx: [string, string, number, string, string, string][] = [
    // type, category, amount, desc, movement_class, status
    ["expense", "Alimentação", 89.9, "iFood", "expense", "confirmed"],
    ["expense", "Transporte", 42.0, "Uber", "expense", "confirmed"],
    ["expense", "Moradia", 1200.0, "Aluguel", "expense", "confirmed"],
    ["expense", "Saúde", 65.0, "Farmácia Pague Menos", "expense", "confirmed"],
    ["expense", "Assinaturas", 39.9, "Netflix", "expense", "confirmed"],
    ["expense", "Compras", 173.45, "Amazon", "expense", "confirmed"],
    ["income", "Salário", 4200.0, "Salário", "income", "confirmed"],
    ["income", "Freelance", 800.0, "Projeto site", "income", "confirmed"],
    ["expense", "Alimentação", 54.2, "Hortifruti", "expense", "confirmed"],
    ["expense", "Transporte", 200.0, "Posto Shell", "expense", "confirmed"],
    ["expense", "PIX / Transferência", 150.0, "PIX ENVIADO Maria Jesuita", "needs_review", "needs_review"],
    ["expense", "PIX / Transferência", 300.0, "PIX ENVIADO Robson Allan", "needs_review", "needs_review"],
    ["expense", "Transferência", 500.0, "PIX ENVIADO Ana Beatriz Souza", "transfer", "confirmed"],
    ["income", "Transferência", 500.0, "PIX RECEBIDO Ana Beatriz Souza", "transfer", "confirmed"],
    ["expense", "Beleza", 80.0, "Barbearia", "expense", "confirmed"],
  ];
  let i = 0;
  for (const [type, cat, amt, desc, mc, st] of tx) {
    const d = new Date(); d.setDate(Math.max(1, 28 - i));
    const iso = d.toISOString().slice(0, 10);
    const idem = createHash("sha256").update(`demo:${uid}:${i}`).digest("hex");
    await query(
      `INSERT INTO transactions (user_id,type,category,description,amount,transaction_date,source,idempotency_key,occurred_at,occurred_time_precision,imported_at,movement_class,category_status,category_source,category_confidence)
       VALUES ($1,$2::public.transaction_type,$3,$4,$5,$6::date,'whatsapp-foto',$7,$6::timestamptz,'date',now(),$8::text,$9,'auto_rule',$10)`,
      [uid, type, cat, desc, amt, iso, idem, mc, st, st === "needs_review" ? 0.5 : 0.9]);
    i++;
  }

  // recorrências
  await query(`INSERT INTO recurring_transactions (user_id,type,amount,category,description,recurrence_rule,day_of_month,next_run_at,active)
    VALUES ($1,'expense',39.9,'Assinaturas','Netflix','monthly',10,(now()+interval '5 days'),true),
           ($1,'expense',1200,'Moradia','Aluguel','monthly',5,(now()+interval '15 days'),true),
           ($1,'income',4200,'Salário','Salário','monthly',30,(now()+interval '20 days'),false)`, [uid]);

  // cobranças
  await query(`INSERT INTO charges (user_id,direction,counterparty_name,amount,due_date,status)
    VALUES ($1,'receivable','João (empréstimo)',250,(now()+interval '7 days')::date,'open'),
           ($1,'payable','Dentista',180,(now()+interval '3 days')::date,'open')`, [uid]).catch(() => {});

  // tarefas
  await query(`INSERT INTO tasks (user_id,title,status,due_at) VALUES
    ($1,'Pagar boleto do cartão','pending',(now()+interval '2 days')),
    ($1,'Revisar orçamento do mês','doing',null),
    ($1,'Enviar nota do freela','done',null)`, [uid]).catch(() => {});

  const token = jwt.sign({ sub: uid, email: EMAIL }, config.jwtSecret, { expiresIn: "2h" });
  console.log(JSON.stringify({ uid, token, email: EMAIL }));
  await pool.end();
})().catch((e) => { console.error("SEED_ERR", e.message); process.exit(1); });
