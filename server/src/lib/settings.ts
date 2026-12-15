// Configurações de preço/taxa, guardadas em app_settings (editáveis no admin).

import { query } from "../db";

export interface Pricing {
  price: number; // preço da assinatura (R$)
  feePercent: number; // taxa do Mercado Pago (%)
  feeFixed: number; // taxa fixa por transação (R$)
}

const DEFAULTS: Pricing = { price: 9.99, feePercent: 0.99, feeFixed: 0 };

const KEYS = {
  price: "subscription_price",
  feePercent: "mp_fee_percent",
  feeFixed: "mp_fee_fixed",
} as const;

function toNum(v: unknown, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export async function getPricing(): Promise<Pricing> {
  const { rows } = await query<{ key: string; value: unknown }>(
    "SELECT key, value FROM public.app_settings WHERE key = ANY($1)",
    [[KEYS.price, KEYS.feePercent, KEYS.feeFixed]],
  );
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    price: toNum(map.get(KEYS.price), DEFAULTS.price),
    feePercent: toNum(map.get(KEYS.feePercent), DEFAULTS.feePercent),
    feeFixed: toNum(map.get(KEYS.feeFixed), DEFAULTS.feeFixed),
  };
}

export async function setPricing(patch: Partial<Pricing>): Promise<Pricing> {
  const entries: Array<[string, number]> = [];
  if (patch.price !== undefined) entries.push([KEYS.price, patch.price]);
  if (patch.feePercent !== undefined) entries.push([KEYS.feePercent, patch.feePercent]);
  if (patch.feeFixed !== undefined) entries.push([KEYS.feeFixed, patch.feeFixed]);
  for (const [key, val] of entries) {
    await query(
      `INSERT INTO public.app_settings (key, value, updated_at)
       VALUES ($1, to_jsonb($2::numeric), now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [key, val],
    );
  }
  return getPricing();
}

/** Líquido por venda depois da taxa do MP: preço − (preço×%) − fixa. */
export function netPerSale(p: Pricing): number {
  const net = p.price - (p.price * p.feePercent) / 100 - p.feeFixed;
  return Math.max(0, Math.round(net * 100) / 100);
}

// Get/set genéricos de estado em app_settings (JSON arbitrário). Usados por
// monitoramentos que precisam lembrar estado entre execuções.
export async function getSetting<T = unknown>(key: string): Promise<T | null> {
  const { rows } = await query<{ value: unknown }>(
    "SELECT value FROM public.app_settings WHERE key = $1",
    [key],
  );
  return (rows[0]?.value ?? null) as T | null;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  await query(
    `INSERT INTO public.app_settings (key, value, updated_at)
     VALUES ($1, $2::jsonb, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, JSON.stringify(value)],
  );
}

// Telefone (E.164) que recebe os alertas de saúde do sistema. Configurável no
// /admin — antes era só a env OPERATOR_PHONE. Vazio ("") = alertas só no log.
export async function getOperatorPhone(): Promise<string> {
  return (await getSetting<string>("operator_phone")) ?? "";
}

export async function setOperatorPhone(phone: string): Promise<void> {
  await setSetting("operator_phone", phone);
}

// Config operacional editável no /admin: duração do trial e da carência (dias).
// Antes eram fixos no código (GRACE_DAYS=30 e o default de plan_days=30).
export interface OpsConfig { trial_days: number; grace_days: number }
const OPS_DEFAULTS: OpsConfig = { trial_days: 30, grace_days: 30 };

export async function getOpsConfig(): Promise<OpsConfig> {
  const [t, g] = await Promise.all([getSetting<number>("trial_days"), getSetting<number>("grace_days")]);
  return {
    trial_days: typeof t === "number" && t > 0 ? t : OPS_DEFAULTS.trial_days,
    grace_days: typeof g === "number" && g > 0 ? g : OPS_DEFAULTS.grace_days,
  };
}

export async function setOpsConfig(patch: Partial<OpsConfig>): Promise<OpsConfig> {
  if (patch.trial_days !== undefined) await setSetting("trial_days", patch.trial_days);
  if (patch.grace_days !== undefined) await setSetting("grace_days", patch.grace_days);
  return getOpsConfig();
}
