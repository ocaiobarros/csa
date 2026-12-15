import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Logo } from "@/components/Logo";
import { AuthShell } from "@/components/layout/AuthShell";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { KeyRound, MessageCircle } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

// Recuperação de senha em 2 passos, pelo WhatsApp (o produto não usa e-mail):
// 1) informa e-mail/WhatsApp → recebe um código no WhatsApp;
// 2) digita o código + a nova senha.
const ForgotPassword = () => {
  const [step, setStep] = useState<1 | 2>(1);
  const [identifier, setIdentifier] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const { toast } = useToast();

  const requestCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim()) return;
    setLoading(true);
    try {
      const r = await api.forgotPassword(identifier.trim());
      setHint(r.hint ?? null);
      setStep(2);
      toast({
        title: "Se a conta existir, o código foi enviado",
        description: r.hint ? `Enviei no WhatsApp final ${r.hint}.` : "Confira seu WhatsApp.",
      });
    } catch (err) {
      toast({ variant: "destructive", title: "Não consegui enviar", description: err instanceof ApiError ? err.message : "Tente de novo." });
    } finally {
      setLoading(false);
    }
  };

  const doReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      await api.resetPassword(identifier.trim(), code.trim(), newPassword);
      toast({ title: "Senha alterada!", description: "Já pode entrar com a nova senha." });
      navigate("/login");
    } catch (err) {
      toast({ variant: "destructive", title: "Não deu certo", description: err instanceof ApiError ? err.message : "Código inválido ou expirado." });
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell>
      <Card className="w-full border-border/70 shadow-xl">
        <CardHeader className="text-center space-y-4">
          <div className="flex justify-center">
            <Link to="/"><Logo variant="full" size="xl" withMark /></Link>
          </div>
          <div>
            <CardTitle className="font-display text-xl">Recuperar senha 🔐</CardTitle>
            <CardDescription>
              {step === 1
                ? "Informe seu e-mail ou WhatsApp — enviamos um código pelo WhatsApp."
                : "Digite o código que chegou no seu WhatsApp e a nova senha."}
            </CardDescription>
          </div>
        </CardHeader>

        {step === 1 ? (
          <form onSubmit={requestCode}>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="identifier">E-mail ou WhatsApp</Label>
                <Input
                  id="identifier"
                  placeholder="seu@email.com ou (67) 99999-8888"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div className="flex items-start gap-2 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
                <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                O código chega no WhatsApp cadastrado na sua conta. Sem WhatsApp cadastrado? Fale com o suporte.
              </div>
            </CardContent>
            <CardFooter className="flex-col gap-4">
              <Button type="submit" className="w-full" disabled={loading}>
                {loading ? "Enviando..." : "Enviar código"}
              </Button>
              <Link to="/login" className="text-sm text-muted-foreground hover:text-foreground">Voltar para entrar</Link>
            </CardFooter>
          </form>
        ) : (
          <form onSubmit={doReset}>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="code">Código {hint && <span className="text-muted-foreground">(enviado ao final {hint})</span>}</Label>
                <Input
                  id="code"
                  inputMode="numeric"
                  placeholder="000000"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  required
                  autoFocus
                  className="tracking-[0.4em] text-center text-lg"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="np">Nova senha (mín. 8)</Label>
                <Input id="np" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} minLength={8} required />
              </div>
            </CardContent>
            <CardFooter className="flex-col gap-3">
              <Button type="submit" className="w-full" disabled={loading || code.length < 6 || newPassword.length < 8}>
                <KeyRound className="mr-2 h-4 w-4" />
                {loading ? "Salvando..." : "Redefinir senha"}
              </Button>
              <button type="button" onClick={() => setStep(1)} className="text-sm text-muted-foreground hover:text-foreground">
                Não recebi — reenviar
              </button>
            </CardFooter>
          </form>
        )}
      </Card>
    </AuthShell>
  );
};

export default ForgotPassword;
