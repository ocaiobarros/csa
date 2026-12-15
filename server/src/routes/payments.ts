import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { one, query } from "../db";
import { authenticate } from "../auth/middleware";
import { checkRateLimit } from "../lib/ratelimit";
import { getPricing } from "../lib/settings";
import { logSystem } from "../lib/syslog";
import { sendWelcomeMessage } from "../lib/welcome";
import { config } from "../config";

interface OrderRow {
  id: string;
  user_id: string;
  status: string;
  amount: string;
  qr_code: string | null;
  qr_code_base64: string | null;
  expires_at: string | null;
  metadata: Record<string, unknown>;
}

const pixSchema = z.object({
  // amount é ignorado por segurança: o valor cobrado vem SEMPRE do preço
  // configurado no servidor, não do cliente. Mantido opcional por compat.
  amount: z.number().positive().max(100000).optional(),
  description: z.string().trim().min(1).max(200).optional(),
});

export async function paymentRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);

  // Preço atual da assinatura (para as telas exibirem o valor configurado).
  app.get("/api/payments/pricing", async (_req, reply) => {
    const { price } = await getPricing();
    return reply.send({ price });
  });

  // Cria (ou reutiliza) um Pix. Porta create-pix-payment para o backend nativo.
  app.post("/api/payments/pix", async (req, reply) => {
    const parsed = pixSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Dados inválidos", details: parsed.error.flatten() });
    }
    const userId = req.authUser!.id;
    // Valor SEMPRE do servidor (preço configurado no admin), nunca do cliente.
    const { price } = await getPricing();
    const amount = Number(price.toFixed(2));
    const description = parsed.data.description?.slice(0, 200) || "Assinatura CSA-Infra+ Money";

    if (!(await checkRateLimit("create-pix-payment", userId, 3, 60))) {
      return reply.code(429).send({ error: "Muitas solicitações. Aguarde um instante." });
    }

    if (!config.mp.accessToken) {
      await logSystem("create-pix-payment", "error", "MERCADOPAGO_ACCESS_TOKEN ausente", {}, userId);
      return reply.code(500).send({ error: "Pagamento não configurado no servidor" });
    }

    // Reutiliza ordem Pix pendente ainda válida (mesmo valor).
    const reusable = await one<OrderRow>(
      `SELECT * FROM public.payment_orders
       WHERE user_id = $1 AND payment_method = 'pix' AND status = 'pending'
         AND amount = $2 AND qr_code IS NOT NULL AND expires_at > now()
       ORDER BY created_at DESC LIMIT 1`,
      [userId, amount],
    );
    if (reusable?.qr_code && reusable.qr_code_base64) {
      return reply.send({
        payment_order_id: reusable.id,
        status: reusable.status,
        qr_code: reusable.qr_code,
        qr_code_base64: reusable.qr_code_base64,
        expires_at: reusable.expires_at,
      });
    }

    const idempotencyKey = randomUUID();
    const order = await one<OrderRow>(
      `INSERT INTO public.payment_orders
         (user_id, amount, payment_method, status, idempotency_key, metadata)
       VALUES ($1, $2, 'pix', 'pending', $3, $4::jsonb)
       RETURNING id, user_id, status, amount, qr_code, qr_code_base64, expires_at, metadata`,
      [userId, amount, idempotencyKey, JSON.stringify({ description })],
    );
    if (!order) {
      return reply.code(500).send({ error: "Falha ao criar ordem" });
    }

    const expiration = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const notificationUrl = config.publicUrl
      ? `${config.publicUrl.replace(/\/$/, "")}/api/webhooks/mercadopago`
      : undefined;

    let mpJson: Record<string, unknown> = {};
    let mpOk = false;
    let mpStatus = 0;
    try {
      const mpRes = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.mp.accessToken}`,
          "Content-Type": "application/json",
          "X-Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          transaction_amount: Number(amount.toFixed(2)),
          description,
          payment_method_id: "pix",
          external_reference: order.id,
          notification_url: notificationUrl,
          date_of_expiration: expiration,
          payer: { email: req.authUser!.email || `user-${userId}@csa-infra.local` },
        }),
      });
      mpStatus = mpRes.status;
      mpJson = (await mpRes.json().catch(() => ({}))) as Record<string, unknown>;
      mpOk = mpRes.ok;
    } catch (err) {
      await logSystem("create-pix-payment", "error", "Falha de rede ao chamar Mercado Pago",
        { error: (err as Error).message, order_id: order.id }, userId);
    }

    const mpPaymentId = mpJson?.id ? String(mpJson.id) : null;
    const poi = mpJson?.point_of_interaction as { transaction_data?: Record<string, string> } | undefined;
    const txData = poi?.transaction_data ?? {};
    const qrCode = txData.qr_code;
    const qrBase64 = txData.qr_code_base64;
    const expiresAt = (mpJson?.date_of_expiration as string) ?? expiration;

    if (!mpOk || !mpPaymentId || !qrCode || !qrBase64) {
      await logSystem("create-pix-payment", "error", `Resposta MP inválida (${mpStatus})`,
        { order_id: order.id, mp_payment_id: mpPaymentId }, userId);
      await query(
        `UPDATE public.payment_orders
         SET status = 'cancelled', mp_payment_id = $2,
             metadata = metadata || $3::jsonb, updated_at = now()
         WHERE id = $1`,
        [order.id, mpPaymentId, JSON.stringify({ failure_reason: "provider_error" })],
      );
      return reply.code(502).send({ error: "Erro no provedor de pagamento" });
    }

    const updated = await one<OrderRow>(
      `UPDATE public.payment_orders
       SET mp_payment_id = $2, qr_code = $3, qr_code_base64 = $4,
           expires_at = $5, metadata = metadata || $6::jsonb, updated_at = now()
       WHERE id = $1
       RETURNING id, user_id, status, amount, qr_code, qr_code_base64, expires_at, metadata`,
      [order.id, mpPaymentId, qrCode, qrBase64, expiresAt, JSON.stringify({ mp_status: mpJson?.status })],
    );

    await logSystem("create-pix-payment", "info", "Ordem Pix criada",
      { order_id: order.id, mp_payment_id: mpPaymentId }, userId);

    return reply.send({
      payment_order_id: order.id,
      status: updated?.status ?? "pending",
      qr_code: qrCode,
      qr_code_base64: qrBase64,
      expires_at: expiresAt,
    });
  });

  // Poll do status da ordem (usado pela tela de pagamento). REDE DE SEGURANÇA:
  // se a ordem ainda está pendente, pergunta DIRETO ao Mercado Pago se o
  // pagamento caiu — assim o cliente é ativado mesmo se o webhook atrasar/falhar.
  app.get("/api/payments/orders/:id", async (req, reply) => {
    const id = z.string().uuid().safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(400).send({ error: "id inválido" });
    const row = await one<{
      id: string; user_id: string; status: string; mp_payment_id: string | null;
      amount: string; qr_code: string | null; qr_code_base64: string | null;
      expires_at: string | null; approved_at: string | null; created_at: string;
    }>(
      `SELECT id, user_id, status, mp_payment_id, amount, qr_code, qr_code_base64,
              expires_at, approved_at, created_at
       FROM public.payment_orders WHERE id = $1 AND user_id = $2`,
      [id.data, req.authUser!.id],
    );
    if (!row) return reply.code(404).send({ error: "Ordem não encontrada" });

    let status = row.status;
    let approvedAt = row.approved_at;
    if (status === "pending" && row.mp_payment_id && config.mp.accessToken) {
      const confirmed = await confirmPaymentWithMp(row.mp_payment_id, row.id, row.user_id);
      if (confirmed) { status = "approved"; approvedAt = new Date().toISOString(); }
    }

    return reply.send({
      order: {
        id: row.id, status, amount: row.amount,
        qr_code: row.qr_code, qr_code_base64: row.qr_code_base64,
        expires_at: row.expires_at, approved_at: approvedAt, created_at: row.created_at,
      },
    });
  });
}

// Consulta o pagamento no Mercado Pago e, se aprovado, ativa a assinatura (30
// dias) e marca a ordem — idempotente (WHERE status='pending'). É o mesmo efeito
// do webhook, servindo de rede de segurança quando ele atrasa ou falha.
async function confirmPaymentWithMp(mpPaymentId: string, orderId: string, userId: string): Promise<boolean> {
  try {
    const res = await fetch(`https://api.mercadopago.com/v1/payments/${mpPaymentId}`, {
      headers: { Authorization: `Bearer ${config.mp.accessToken}` },
    });
    if (!res.ok) return false;
    const pay = (await res.json()) as { status?: string };
    if (String(pay.status) !== "approved") return false;

    const upd = await query(
      "UPDATE public.payment_orders SET status='approved', approved_at=now(), updated_at=now() WHERE id=$1 AND status='pending'",
      [orderId],
    );
    if (upd.rowCount > 0) {
      // Renovação justa: estende do maior entre o vencimento atual e hoje, +30d.
      await query(
        `UPDATE public.profiles
         SET subscription_status='active',
             next_billing_date = (GREATEST(COALESCE(next_billing_date, CURRENT_DATE), CURRENT_DATE) + interval '30 days')::date,
             last_alert_key = NULL
         WHERE id=$1`,
        [userId],
      );
      await logSystem("payments-poll", "info", "Pagamento confirmado via consulta ao MP (fallback do webhook)", { order_id: orderId, mp_payment_id: mpPaymentId }, userId);
      // Boas-vindas no WhatsApp (uma única vez — trava atômica no helper).
      sendWelcomeMessage(userId).catch(() => {});
    }
    return true;
  } catch (err) {
    logSystem("payments-poll", "warn", "Falha ao consultar pagamento no MP", { error: (err as Error).message }, userId).catch(() => {});
    return false;
  }
}
