// Intents de tarefas no WhatsApp: criar, listar e concluir.
// Regex primeiro (como o parser de transação/compromisso); a IA fica como
// fallback opcional e o sistema funciona inteiro sem ela.

import { query, one } from "../db";
import { logSystem } from "../lib/syslog";
import { syncTaskReminder } from "../lib/reminders";
import { normalize, TIME_WORDS } from "./normalize";
import { parseDate, parseTime } from "./parser";

export type TaskIntent = "task_create" | "task_list" | "task_done" | "task_cancel" | "task_reschedule";

interface TaskRow {
  id: string;
  title: string;
  status: string;
  due_at: Date | null;
}

export function classifyTaskIntent(raw: string): TaskIntent | null {
  const t = normalize(raw);
  if (!t) return null;
  // "apaga/cancela a tarefa X" — precisa do "tarefa" pra não colidir com a
  // exclusão de transação ("apaga o último").
  if (/\btarefa\b/.test(t) && /^(apaga|apague|apagar|cancela|cancele|cancelar|exclui|exclua|excluir|remove|remover)\b/.test(t)) {
    return "task_cancel";
  }
  // "adia/remarca a tarefa X pra sexta" — precisa do "tarefa" pra não colidir
  // com o reschedule de compromisso.
  if (/\btarefa\b/.test(t) && /^(adia|adie|adiar|remarca|remarque|remarcar|reagenda|reagende|reagendar|passa|passar)\b/.test(t)) {
    return "task_reschedule";
  }
  if (/^(minhas\s+)?tarefas\b|^lista de tarefas\b|^o que (eu )?tenho (pra|para) fazer\b/.test(t)) {
    return "task_list";
  }
  // "fiz"/"acabei" ficam de fora de propósito: "fiz uma compra de 50" viraria
  // conclusão de tarefa em vez de transação.
  if (/^(conclui|concluir|terminei|finalizei)\b/.test(t)) return "task_done";
  if (/^tarefa\s*:/.test(t) || /^(lembrar de|me lembra de|lembre-me de|anota[r]?|preciso)\b/.test(t)) {
    return "task_create";
  }
  return null;
}

export function parseTaskCreate(raw: string): { title: string; due_at: string | null } | null {
  // Tira o gatilho ("tarefa:", "lembrar de", ...) e fica só com o conteúdo.
  let title = raw
    .trim()
    .replace(/^\s*tarefa\s*:\s*/i, "")
    .replace(/^\s*(me lembra de|lembre-me de|lembrar de|anotar|anota|preciso de|preciso)\s+/i, "")
    .trim();
  if (!title) return null;

  const norm = normalize(raw);
  const date = parseDate(norm);
  let due: Date | null = null;
  if (date) {
    const time = parseTime(norm);
    due = new Date(date);
    if (time) due.setHours(time.h, time.m, 0, 0);
    else due.setHours(9, 0, 0, 0);
    title = title.replace(TIME_WORDS, " ").replace(/\s+/g, " ").trim();
  }
  if (!title) return null;
  return { title: title.slice(0, 200), due_at: due ? due.toISOString() : null };
}

export async function handleTaskMessage(
  source: string,
  userId: string,
  raw: string,
  intent: TaskIntent,
): Promise<{ reply: string; ok: boolean }> {
  if (intent === "task_list") return listTasks(userId);
  if (intent === "task_done") return completeTask(source, userId, raw);
  if (intent === "task_cancel") return cancelTask(source, userId, raw);
  if (intent === "task_reschedule") return rescheduleTask(source, userId, raw);
  return createTask(source, userId, raw);
}

async function createTask(source: string, userId: string, raw: string) {
  const parsed = parseTaskCreate(raw);
  if (!parsed) {
    return {
      reply: "Não entendi a tarefa. Tenta assim:\n• Tarefa: ligar pro contador\n• Lembrar de pagar o IPVA amanhã às 9h",
      ok: false,
    };
  }
  const row = await one<TaskRow>(
    `INSERT INTO public.tasks (user_id, title, due_at, status)
     VALUES ($1, $2, $3, 'pending')
     RETURNING id, title, status, due_at`,
    [userId, parsed.title, parsed.due_at],
  );
  await syncTaskReminder(row!.id, userId, row!.title, row!.due_at, row!.status);
  await logSystem(source, "info", "Tarefa criada", { has_due: !!parsed.due_at }, userId);

  const quando = row!.due_at ? ` — te lembro ${fmtWhen(row!.due_at)}` : "";
  return { reply: `Tarefa anotada: ${row!.title}${quando} ✅`, ok: true };
}

async function listTasks(userId: string) {
  const { rows } = await query<{ title: string; status: string; due_at: Date | null }>(
    `SELECT title, status, due_at FROM public.tasks
     WHERE user_id = $1 AND status <> 'done'
     ORDER BY due_at ASC NULLS LAST, created_at DESC
     LIMIT 15`,
    [userId],
  );
  if (rows.length === 0) {
    return { reply: "Você não tem tarefas abertas. Tudo em dia! 🧉", ok: true };
  }
  const linhas = rows.map((r) => {
    const marca = r.status === "doing" ? "🔸" : "•";
    const quando = r.due_at ? ` (${fmtWhen(r.due_at)})` : "";
    return `${marca} ${r.title}${quando}`;
  });
  return { reply: [`Suas tarefas abertas (${rows.length}):`, ...linhas].join("\n"), ok: true };
}

async function completeTask(source: string, userId: string, raw: string) {
  const alvo = raw
    .trim()
    .replace(/^\s*(conclui|concluir|concluí|terminei|finalizei)\s*/i, "")
    .replace(/^(a\s+tarefa\s+|de\s+|o\s+|a\s+)/i, "")
    .trim();
  if (!alvo) {
    return { reply: 'Qual tarefa você concluiu? Ex.: "concluí ligar pro contador"', ok: false };
  }

  // Busca por semelhança no título, só entre as abertas do próprio usuário.
  const row = await one<TaskRow>(
    `SELECT id, title, status, due_at FROM public.tasks
     WHERE user_id = $1 AND status <> 'done' AND unaccent_lower(title) LIKE '%' || unaccent_lower($2) || '%'
     ORDER BY created_at DESC LIMIT 1`,
    [userId, alvo],
  );
  if (!row) {
    return { reply: `Não achei nenhuma tarefa aberta parecida com "${alvo}". Manda "minhas tarefas" para ver a lista.`, ok: false };
  }
  await query("UPDATE public.tasks SET status='done', updated_at=now() WHERE id=$1 AND user_id=$2", [row.id, userId]);
  await syncTaskReminder(row.id, userId, row.title, row.due_at, "done");
  await logSystem(source, "info", "Tarefa concluída", {}, userId);
  return { reply: `Boa! Tarefa concluída: ${row.title} ✅`, ok: true };
}

async function cancelTask(source: string, userId: string, raw: string) {
  const alvo = raw
    .trim()
    .replace(/^\s*(apaga|apague|apagar|cancela|cancele|cancelar|exclui|exclua|excluir|remove|remover)\s*/i, "")
    .replace(/^(a\s+tarefa\s+|de\s+|o\s+|a\s+)/i, "")
    .trim();
  if (!alvo) return { reply: 'Qual tarefa você quer apagar? Ex.: "apaga a tarefa ligar pro contador"', ok: false };

  const row = await one<TaskRow>(
    `SELECT id, title, status, due_at FROM public.tasks
     WHERE user_id = $1 AND status <> 'done' AND unaccent_lower(title) LIKE '%' || unaccent_lower($2) || '%'
     ORDER BY created_at DESC LIMIT 1`,
    [userId, alvo],
  );
  if (!row) {
    return { reply: `Não achei tarefa aberta parecida com "${alvo}". Manda "minhas tarefas" para ver a lista.`, ok: false };
  }
  await syncTaskReminder(row.id, userId, row.title, row.due_at, "done"); // limpa lembrete pendente
  await query("DELETE FROM public.tasks WHERE id=$1 AND user_id=$2", [row.id, userId]);
  await logSystem(source, "info", "Tarefa apagada", {}, userId);
  return { reply: `Apaguei a tarefa: ${row.title} ✅`, ok: true };
}

async function rescheduleTask(source: string, userId: string, raw: string) {
  const norm = normalize(raw);
  const date = parseDate(norm);
  if (!date) {
    return { reply: 'Pra quando? Ex.: "adia a tarefa ligar pro contador pra sexta às 9h"', ok: false };
  }
  const time = parseTime(norm);
  const due = new Date(date);
  if (time) due.setHours(time.h, time.m, 0, 0);
  else due.setHours(9, 0, 0, 0);

  // Extrai o alvo (título): tira o verbo, "a tarefa", as palavras de tempo e o
  // conector "pra/para" que sobra no fim. O "pro/pra" interno (ex.: "ligar pro
  // contador") é preservado — só o conector final some.
  const alvo = raw
    .trim()
    .replace(/^\s*(adia|adie|adiar|remarca|remarque|remarcar|reagenda|reagende|reagendar|passa|passar)\s*/i, "")
    .replace(/^(a\s+tarefa\s+|de\s+|o\s+|a\s+)/i, "")
    .replace(TIME_WORDS, " ")
    .replace(/\s+(pra|para|pro|at[ée])\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!alvo) {
    return { reply: 'Qual tarefa você quer remarcar? Ex.: "adia a tarefa ligar pro contador pra sexta"', ok: false };
  }

  const row = await one<TaskRow>(
    `SELECT id, title, status, due_at FROM public.tasks
     WHERE user_id = $1 AND status <> 'done' AND unaccent_lower(title) LIKE '%' || unaccent_lower($2) || '%'
     ORDER BY created_at DESC LIMIT 1`,
    [userId, alvo],
  );
  if (!row) {
    return { reply: `Não achei tarefa aberta parecida com "${alvo}". Manda "minhas tarefas" para ver a lista.`, ok: false };
  }
  await query("UPDATE public.tasks SET due_at=$3, updated_at=now() WHERE id=$1 AND user_id=$2",
    [row.id, userId, due.toISOString()]);
  await syncTaskReminder(row.id, userId, row.title, due, row.status);
  await logSystem(source, "info", "Tarefa remarcada", { due_at: due.toISOString() }, userId);
  return { reply: `Remarquei a tarefa "${row.title}" para ${fmtWhen(due)} ✅`, ok: true };
}

function fmtWhen(d: Date): string {
  const data = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const hora = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return `${data} às ${hora}`;
}
