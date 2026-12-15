import { query } from "../db";
import { logger } from "../logger";

export type LogLevel = "info" | "warn" | "error";

// Grava um log estruturado em system_logs (paridade com o comportamento antigo).
// Nunca lança: falha de log não pode derrubar o fluxo de negócio.
export async function logSystem(
  source: string,
  level: LogLevel,
  message: string,
  metadata: Record<string, unknown> = {},
  userId: string | null = null,
): Promise<void> {
  try {
    await query(
      `INSERT INTO public.system_logs (source, level, message, metadata, user_id)
       VALUES ($1, $2, $3, $4::jsonb, $5)`,
      [source, level, message, JSON.stringify(metadata), userId],
    );
  } catch (err) {
    logger.error({ err, source, message }, "Falha ao gravar system_logs");
  }
}
