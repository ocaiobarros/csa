import type { FastifyInstance, FastifyRequest } from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { one, query, isUniqueViolation } from "../db";
import { logSystem } from "../lib/syslog";
import { sendWelcomeMessage } from "../lib/welcome";
import { config } from "../config";

const SOURCE = "handle-payment-webhook";

// Valida a assinatura x-signature do Mercado Pago (HMAC-SHA256).
// Só é ENFORCED quando MERCADOPAGO_WEBHOOK_SECRET está configurado.
// Manifesto conforme docs MP: id:<data.id>;request-id:<x-request-id>;ts:<ts>;
function validSignature(req: FastifyRequest, dataId: string): boolean {
  if (!config.mp.webhookSecret) return true; // não configurado → não bloqueia (test/local)

  const sig = req.headers["x-signature"];
  const reqId = req.headers["x-request-id"];
  const signature = Array.isArray(sig) ? sig[0] : sig;
  const requestId = Array.isArray(reqId) ? reqId[0] : reqId;
  if (!signature) return false;

  const parts = Object.fromEntries(
    signature.split(",").map((kv) => {
      const [k, v] = kv.split("=");
      return [k?.trim(), v?.trim()];
    }),
  ) as { ts?: string; v1?: string };
  if (!parts.ts || !parts.v1) return false;

  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId ?? ""};ts:${parts.ts};`;
  const expected = createHmac("sha256", config.mp.webhookSecret).update(manifest).digest("hex");
  try {
    const a = Buffer.from(expected);
    const b = Buffer.from(parts.v1);
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

async function mpFetch(path: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`https://api.mercadopago.com${path}`, {
      headers: { Authorization: `Bearer ${config.mp.accessToken}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function webhookRoutes(app: FastifyInstance): Promise<void> {
  app.post("/api/webhooks/mercadopago", async (req, reply) => {
    const body = (req.body ?? {}) as { type?: string; data?: { id?: string | number } };
    const eventType = body.type;
    const dataId = body.data?.id ? String(body.data.id) : null;

    if (!dataId) return reply.send({ status: "ignored" });
    if (!config.mp.accessToken) {
      await logSystem(SOURCE, "error", "MERCADOPAGO_ACCESS_TOKEN ausente", {});
      return reply.code(500).send({ error: "Config error" });
    }
    if (!validSignature(req, dataId)) {
      await logSystem(SOURCE, "warn", "Assinatura de webhook inválida", { dataId });
      return reply.code(401).send({ error: "Assinatura inválida" });
    }

    // ---------- Evento de pagamento ----------
    if (eventType === "payment") {
      const payment = await mpFetch(`/v1/payments/${dataId}`);
      if (!payment) {
        await logSystem(SOURCE, "error", "Falha ao verificar pagamento na API do MP", { dataId });
        return reply.code(400).send({ error: "Falha ao verificar pagamento" });
      }
      const userIdRef = payment.external_reference ? String(payment.external_reference) : null;
      const paymentStatus = String(payment.status ?? "");
      const amount = typeof payment.transaction_amount === "number" ? payment.transaction_amount : null;
      // Taxa REAL cobrada pelo MP neste pagamento (vem em fee_details). Guardamos
      // no histórico para, no futuro, mostrar o líquido exato — não estimado.
      const feeDetails = Array.isArray(payment.fee_details) ? payment.fee_details : [];
      const mpFee = feeDetails.reduce((s: number, f: { amount?: number }) => s + (Number(f?.amount) || 0), 0);
      const netReceived = amount != null ? Math.round((amount - mpFee) * 100) / 100 : null;

      // Idempotência: acha a ordem por mp_payment_id ou por id (external_reference).
      let order = await one<{ id: string; user_id: string; status: string }>(
        "SELECT id, user_id, status FROM public.payment_orders WHERE mp_payment_id = $1",
        [dataId],
      );
      if (!order && userIdRef) {
        order = await one<{ id: string; user_id: string; status: string }>(
          "SELECT id, user_id, status FROM public.payment_orders WHERE id = $1",
          [userIdRef],
        );
      }
      if (order && ["approved", "rejected", "expired", "cancelled"].includes(order.status)) {
        await logSystem(SOURCE, "info", "Webhook duplicado ignorado",
          { order_id: order.id, status: order.status }, order.user_id);
        return reply.send({ status: "duplicate_ignored" });
      }

      const targetUserId = order?.user_id ?? userIdRef;

      if (targetUserId) {
        try {
          await query(
            `INSERT INTO public.subscription_history (user_id, event_type, payment_id, amount, status, metadata)
             VALUES ($1, 'payment', $2, $3, $4, $5::jsonb)`,
            [targetUserId, dataId, amount, paymentStatus,
              JSON.stringify({
                payment_method: payment.payment_method_id,
                order_id: order?.id ?? null,
                mp_fee: mpFee || null,
                net_received: netReceived,
              })],
          );
        } catch (err) {
          if (!isUniqueViolation(err)) {
            await logSystem(SOURCE, "warn", "Falha ao inserir subscription_history",
              { error: (err as Error).message }, targetUserId);
          }
        }
      }

      if (paymentStatus === "approved" && targetUserId) {
        // Renovação justa: estende a partir do MAIOR entre o vencimento atual e
        // hoje, +30 dias (quem renova cedo não perde os dias restantes). Zera os
        // alertas para o novo ciclo.
        await query(
          `UPDATE public.profiles
           SET subscription_status = 'active',
               next_billing_date = (GREATEST(COALESCE(next_billing_date, CURRENT_DATE), CURRENT_DATE) + interval '30 days')::date,
               last_alert_key = NULL
           WHERE id = $1`,
          [targetUserId],
        );
        if (order) {
          await query(
            "UPDATE public.payment_orders SET status = 'approved', approved_at = now(), updated_at = now() WHERE id = $1",
            [order.id],
          );
        }
        await logSystem(SOURCE, "info", "Usuário ativado", { order_id: order?.id }, targetUserId);
        // Boas-vindas no WhatsApp (uma única vez — trava atômica no helper).
        sendWelcomeMessage(targetUserId).catch(() => {});
      } else if (["rejected", "cancelled"].includes(paymentStatus) && targetUserId) {
        if (order) {
          await query("UPDATE public.payment_orders SET status = $2, updated_at = now() WHERE id = $1",
            [order.id, paymentStatus === "cancelled" ? "cancelled" : "rejected"]);
        }
        await query(
          `UPDATE public.profiles SET subscription_status = 'past_due'
           WHERE id = $1 AND subscription_status = 'active'`,
          [targetUserId],
        );
        await logSystem(SOURCE, "warn", `Pagamento ${paymentStatus}`, { dataId }, targetUserId);
      } else if (paymentStatus === "expired" && order) {
        await query("UPDATE public.payment_orders SET status = 'expired', updated_at = now() WHERE id = $1", [order.id]);
      } else {
        await logSystem(SOURCE, "info", `Pagamento ${dataId} status: ${paymentStatus}`,
          { status: paymentStatus }, targetUserId ?? undefined);
      }
      return reply.send({ success: true });
    }

    // ---------- Eventos de ciclo de vida da assinatura ----------
    if (eventType === "subscription_preapproval") {
      const sub = await mpFetch(`/preapproval/${dataId}`);
      if (!sub) {
        await logSystem(SOURCE, "error", "Falha ao verificar assinatura no MP", { dataId });
        return reply.code(400).send({ error: "Falha ao verificar assinatura" });
      }
      const userId = sub.external_reference ? String(sub.external_reference) : null;
      if (!userId) return reply.send({ status: "no_user" });

      const mpStatus = String(sub.status ?? "");
      // Só 4 status no produto: qualquer coisa que não seja assinatura ativa
      // (cancelada, suspensa, pausada, etc.) cai em 'inactive'.
      const newStatus = mpStatus === "authorized" || mpStatus === "activated" ? "active" : "inactive";

      await query(
        "UPDATE public.profiles SET subscription_status = $2, mp_subscription_id = $3 WHERE id = $1",
        [userId, newStatus, dataId],
      );
      await query(
        `INSERT INTO public.subscription_history (user_id, event_type, payment_id, amount, status, metadata)
         VALUES ($1, $2, $3, NULL, $4, $5::jsonb)`,
        [userId, `subscription_${mpStatus}`, dataId, newStatus, JSON.stringify({ mp_status: mpStatus })],
      );
      await logSystem(SOURCE, "info", `Assinatura → ${newStatus}`, { mpStatus, dataId }, userId);
      return reply.send({ success: true, status: newStatus });
    }

    await logSystem(SOURCE, "info", `Evento ignorado: ${eventType}`, { dataId });
    return reply.send({ status: "ignored" });
  });
}
