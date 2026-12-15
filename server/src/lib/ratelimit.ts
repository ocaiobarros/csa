import { one } from "../db";
import { logger } from "../logger";

// Rate limit atômico via função SQL check_and_log_rate_limit.
// Decisão de design: FAIL-CLOSED. Se a checagem falhar (ex.: banco sob
// pressão), BLOQUEamos por padrão — o comportamento antigo era fail-open,
// o que desligava silenciosamente o rate limit justamente sob estresse.
export async function checkRateLimit(
  endpoint: string,
  identifier: string,
  max = 30,
  windowSec = 60,
): Promise<boolean> {
  try {
    const row = await one<{ check_and_log_rate_limit: boolean }>(
      "SELECT public.check_and_log_rate_limit($1, $2, $3, $4) AS check_and_log_rate_limit",
      [identifier, endpoint, max, windowSec],
    );
    return Boolean(row?.check_and_log_rate_limit);
  } catch (err) {
    logger.error({ err, endpoint }, "Rate limit RPC falhou — bloqueando (fail-closed)");
    return false;
  }
}
