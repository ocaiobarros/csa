import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Logo } from "@/components/Logo";
import { toast } from "sonner";
import { Copy, Loader2, CheckCircle2, RefreshCw, Gift } from "lucide-react";
import { benefitLabel } from "@/lib/benefit";

const fmtDate = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("pt-BR") : "");
type CouponPreview = { benefit_unit?: "day" | "month"; benefit_amount?: number; preview_starts_at?: string; preview_ends_at?: string };

// Preço vem do servidor (configurável no admin); 9,99 é só o fallback visual.
const PLAN_DESCRIPTION = "Assinatura Ouro — CSA-Infra+ Money (30 dias)";

type Order = {
  payment_order_id: string;
  status: "pending" | "approved" | "rejected" | "expired" | "cancelled";
  qr_code?: string | null;
  qr_code_base64?: string | null;
  expires_at?: string | null;
};

export default function PayPix() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [order, setOrder] = useState<Order | null>(null);
  const [generating, setGenerating] = useState(false);
  const [checking, setChecking] = useState(false);
  const [amount, setAmount] = useState(9.99);
  // Cupom promocional
  const [couponCode, setCouponCode] = useState("");
  const [applying, setApplying] = useState(false);
  const [couponPreview, setCouponPreview] = useState<CouponPreview | null>(null);
  const [couponMsg, setCouponMsg] = useState<string | null>(null);
  const [redeeming, setRedeeming] = useState(false);
  // Código EFETIVAMENTE validado (a prévia/ativação usam este, não o texto vivo do
  // input) — evita resgatar um cupom diferente do que foi validado/exibido.
  const [appliedCode, setAppliedCode] = useState("");

  useEffect(() => {
    if (!authLoading && !user) navigate("/login");
  }, [authLoading, user, navigate]);

  // "Aplicar cupom" — só valida e mostra prévia; NÃO concede o benefício.
  async function applyCoupon() {
    const code = couponCode.trim();          // captura o código validado neste clique
    if (!code) return;
    setApplying(true); setCouponMsg(null); setCouponPreview(null);
    try {
      const r = await api.validateCoupon(code);
      if (r.valid) {
        setAppliedCode(code);                 // prévia/ativação ficam atreladas a ESTE código
        setCouponPreview({ benefit_unit: r.benefit_unit, benefit_amount: r.benefit_amount, preview_starts_at: r.preview_starts_at, preview_ends_at: r.preview_ends_at });
      } else {
        setCouponMsg(r.message ?? "Cupom inválido.");
      }
    } catch (e) {
      setCouponMsg(((e as { data?: { message?: string } })?.data?.message) ?? "Não consegui validar o cupom agora.");
    } finally {
      setApplying(false);
    }
  }

  // Ativa o benefício do cupom (o servidor recalcula tudo). Sem PIX. O rótulo do
  // benefício vem SEMPRE dos dados retornados pelo backend — nunca hardcoded.
  async function activateFree() {
    setRedeeming(true);
    try {
      const r = await api.redeemCoupon(appliedCode || couponCode);
      if (r.ok) {
        const label = benefitLabel(r.benefit_unit ?? couponPreview?.benefit_unit, r.benefit_amount ?? couponPreview?.benefit_amount);
        toast.success(`Seu benefício de ${label} foi ativado! Bem-vindo ao CSA-Infra+ Money. 🧉`);
        setTimeout(() => navigate("/payment-success", { state: { benefit: label, until: r.benefit_ends_at } }), 1200);
      } else {
        setCouponMsg(r.message ?? "Não foi possível ativar o cupom.");
        setCouponPreview(null);
      }
    } catch (e) {
      setCouponMsg(((e as { data?: { message?: string } })?.data?.message) ?? "Não foi possível ativar o cupom.");
      setCouponPreview(null);
    } finally {
      setRedeeming(false);
    }
  }

  // Busca o preço configurado no admin para exibir o valor certo.
  useEffect(() => {
    api.paymentsPricing().then((p) => setAmount(p.price)).catch(() => {});
  }, []);

  async function generate() {
    setGenerating(true);
    try {
      // O backend usa o preço do servidor; o amount aqui é só informativo.
      const data = await api.createPix(amount, PLAN_DESCRIPTION);
      setOrder(data as Order);
      toast.success("QR Code Pix gerado!");
    } catch (e) {
      console.error(e);
      toast.error("Erro ao gerar Pix. Tente novamente.");
    } finally {
      setGenerating(false);
    }
  }

  async function checkStatus() {
    if (!order) return;
    setChecking(true);
    try {
      const { order: data } = await api.getOrder(order.payment_order_id);
      const updated: Order = {
        payment_order_id: data.id,
        status: data.status as Order["status"],
        qr_code: data.qr_code,
        qr_code_base64: data.qr_code_base64,
        expires_at: data.expires_at,
      };
      setOrder(updated);
      if (updated.status === "approved") {
        toast.success("Pagamento aprovado! Bem-vindo ao Plano Ouro.");
        setTimeout(() => navigate("/payment-success"), 1500);
      } else if (updated.status === "pending") {
        toast.info("Ainda aguardando confirmação do banco.");
      } else {
        toast.error(`Status: ${updated.status}`);
      }
    } catch (e) {
      console.error(e);
      toast.error("Erro ao verificar status.");
    } finally {
      setChecking(false);
    }
  }

  // Auto-poll a cada 8s enquanto pending — para em status final OU se expirou
  useEffect(() => {
    if (!order || order.status !== "pending") return;

    // Se expires_at já passou, marca expired localmente e para o polling
    if (order.expires_at && new Date(order.expires_at).getTime() <= Date.now()) {
      setOrder({ ...order, status: "expired" });
      return;
    }

    const id = setInterval(() => {
      // Para se expirou durante o ciclo
      if (order.expires_at && new Date(order.expires_at).getTime() <= Date.now()) {
        clearInterval(id);
        setOrder((o) => (o ? { ...o, status: "expired" } : o));
        return;
      }
      checkStatus();
    }, 8000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.payment_order_id, order?.status, order?.expires_at]);

  function copyCode() {
    if (!order?.qr_code) return;
    navigator.clipboard.writeText(order.qr_code);
    toast.success("Código Pix copiado!");
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-primary/5 via-background to-secondary/5 p-4">
      <div className="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-brand-turquoise/20 blur-3xl" aria-hidden />
      <div className="pointer-events-none absolute -bottom-24 -right-24 h-80 w-80 rounded-full bg-secondary/20 blur-3xl" aria-hidden />
      <Card className="relative z-10 w-full max-w-md animate-fade-in-up shadow-xl">
        <CardHeader className="items-center gap-2 text-center">
          <div className="flex justify-center"><Logo variant="full" size="md" withMark /></div>
          <CardTitle className="font-display">Pagar com Pix</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="rounded-xl border border-border/70 bg-muted/40 p-4 text-center">
            <p className="text-sm text-muted-foreground">{PLAN_DESCRIPTION}</p>
            <p className="mt-1 font-display text-3xl font-bold tabular-nums text-primary">
              R$ {amount.toFixed(2).replace(".", ",")}
            </p>
          </div>

          {!order && (
            <div className="space-y-4">
              {/* Cupom promocional — ANTES do PIX (aplicar só mostra prévia) */}
              <div className="rounded-xl border border-border/70 p-3 space-y-2">
                <label className="text-xs font-medium text-muted-foreground">Cupom promocional (opcional)</label>
                <div className="flex gap-2">
                  <Input value={couponCode} onChange={(e) => { setCouponCode(e.target.value); setCouponMsg(null); }}
                    placeholder="Digite seu cupom" className="uppercase" disabled={applying || !!couponPreview} />
                  {!couponPreview && (
                    <Button variant="outline" onClick={applyCoupon} disabled={applying || !couponCode.trim()}>
                      {applying ? <Loader2 className="h-4 w-4 animate-spin" /> : "Aplicar cupom"}
                    </Button>
                  )}
                </div>
                {couponMsg && <p className="text-xs text-destructive">{couponMsg}</p>}
                {couponPreview && (
                  <div className="rounded-lg bg-primary/10 p-3 text-sm">
                    <p className="flex items-center gap-1.5 font-semibold text-primary"><Gift className="h-4 w-4" /> 🎉 Cupom aplicado!</p>
                    <p className="mt-1">Você ganhou {benefitLabel(couponPreview.benefit_unit, couponPreview.benefit_amount)} de CSA-Infra+ Money.</p>
                    <p className="mt-1 text-muted-foreground">Ativação hoje: <b>{fmtDate(couponPreview.preview_starts_at)}</b></p>
                    <p className="text-muted-foreground">Acesso gratuito até: <b>{fmtDate(couponPreview.preview_ends_at)}</b></p>
                    <p className="text-muted-foreground">Valor hoje: <b>R$ 0,00</b></p>
                    <button type="button" disabled={redeeming}
                      className="mt-1 text-xs underline text-muted-foreground disabled:opacity-50"
                      onClick={() => { setCouponPreview(null); setCouponCode(""); setAppliedCode(""); }}>trocar cupom</button>
                  </div>
                )}
              </div>

              {couponPreview ? (
                <Button onClick={activateFree} disabled={redeeming} className="w-full">
                  {redeeming ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Ativando...</> : `Ativar ${benefitLabel(couponPreview?.benefit_unit, couponPreview?.benefit_amount)}`}
                </Button>
              ) : (
                <Button onClick={generate} disabled={generating} className="w-full">
                  {generating ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Gerando...</> : "Gerar QR Code Pix"}
                </Button>
              )}
            </div>
          )}

          {order?.status === "approved" && (
            <div className="text-center space-y-2 py-6">
              <CheckCircle2 className="h-16 w-16 text-primary mx-auto" />
              <p className="text-lg font-semibold">Pagamento aprovado!</p>
              <Button onClick={() => navigate("/payment-success")} className="w-full">
                Continuar
              </Button>
            </div>
          )}

          {order && order.status === "pending" && (
            <>
              {order.qr_code_base64 && (
                <div className="flex justify-center bg-white p-4 rounded-md">
                  <img
                    src={`data:image/png;base64,${order.qr_code_base64}`}
                    alt="QR Code Pix"
                    className="w-56 h-56"
                  />
                </div>
              )}
              {order.qr_code && (
                <div className="space-y-2">
                  <label className="text-xs text-muted-foreground">Código copia-e-cola:</label>
                  <div className="flex gap-2">
                    <input
                      readOnly
                      value={order.qr_code}
                      className="flex-1 text-xs p-2 border rounded bg-muted truncate"
                    />
                    <Button size="icon" variant="outline" onClick={copyCode}>
                      <Copy className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              )}
              <Button
                onClick={checkStatus}
                disabled={checking}
                variant="secondary"
                className="w-full"
              >
                {checking ? (
                  <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Verificando...</>
                ) : (
                  <><RefreshCw className="mr-2 h-4 w-4" /> Já paguei, verificar status</>
                )}
              </Button>
              {order.expires_at && (
                <p className="text-xs text-center text-muted-foreground">
                  Expira em: {new Date(order.expires_at).toLocaleString("pt-BR")}
                </p>
              )}
            </>
          )}

          {order && ["rejected", "expired", "cancelled"].includes(order.status) && (
            <div className="text-center space-y-2">
              <p className="text-destructive">Pagamento {order.status}.</p>
              <Button onClick={() => setOrder(null)} className="w-full">Tentar novamente</Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}