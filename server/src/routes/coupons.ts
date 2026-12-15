import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticate } from "../auth/middleware";
import { validateCoupon, redeemCoupon, type CouponReason } from "../lib/coupons";

const schema = z.object({ code: z.string().trim().min(1).max(64) });

// Mensagens ao usuário — sem revelar detalhes internos/antifraude.
const REASON_MSG: Record<CouponReason, string> = {
  invalid: "Cupom inválido.",
  not_started: "Este cupom ainda não está disponível.",
  expired: "Este cupom não está mais disponível para novas ativações.",
  not_eligible: "Este cupom é exclusivo para novos usuários e não está disponível para esta conta.",
  already_used: "Este benefício já foi utilizado nesta conta.",
  already_active: "Você já tem um período grátis ativo nesta conta.",
  limit_reached: "Este cupom atingiu o limite de ativações.",
};

export async function couponRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", authenticate);

  // VALIDA/PREVIEW — não concede benefício (o "Aplicar cupom" só mostra prévia).
  app.post("/api/coupons/validate", async (req, reply) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ valid: false, message: "Cupom inválido." });
    const r = await validateCoupon(req.authUser!.id, parsed.data.code);
    if (!r.valid) return reply.send({ valid: false, message: REASON_MSG[r.reason ?? "invalid"] });
    return reply.send({
      valid: true, code: r.code, description: r.description, benefit_months: r.benefit_months,
      benefit_unit: r.benefit_unit, benefit_amount: r.benefit_amount,
      preview_starts_at: r.preview_starts_at, preview_ends_at: r.preview_ends_at,
    });
  });

  // RESGATE — concede o benefício (transacional, idempotente, sem PIX/pagamento).
  app.post("/api/coupons/redeem", async (req, reply) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, message: "Cupom inválido." });
    const r = await redeemCoupon(req.authUser!.id, parsed.data.code);
    if (!r.ok) return reply.code(409).send({ ok: false, message: REASON_MSG[r.reason ?? "invalid"] });
    return reply.send({
      ok: true, benefit_starts_at: r.benefit_starts_at, benefit_ends_at: r.benefit_ends_at,
      benefit_months: r.benefit_months, benefit_unit: r.benefit_unit, benefit_amount: r.benefit_amount,
    });
  });
}
