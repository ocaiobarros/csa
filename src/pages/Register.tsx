import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { isValidPhoneNumber } from "react-phone-number-input";
import { isValidCpf, maskCpf, onlyDigits } from "@/lib/cpf";
import { Logo } from "@/components/Logo";
import { AuthShell } from "@/components/layout/AuthShell";
import { PhoneField } from "@/components/PhoneField";
import { api, ApiError } from "@/lib/api";
import { trackEvent } from "@/lib/analytics";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { UserPlus, Eye, EyeOff } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

const Register = () => {
  const [fullName, setFullName] = useState("");
  const [cpf, setCpf] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [email, setEmail] = useState("");
  // O PhoneField devolve o número já em E.164 (ex.: +5567999999999) ou undefined.
  const [phone, setPhone] = useState<string | undefined>();
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const { toast } = useToast();

  const cpfInvalid = !!cpf && !isValidCpf(cpf);
  const phoneInvalid = !!phone && !isValidPhoneNumber(phone);
  // Nascimento: entre 1900 e hoje (bloqueia data futura).
  const today = new Date().toISOString().slice(0, 10);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || !email.trim() || !password.trim() || !cpf.trim() || !birthDate || !phone) {
      toast({ title: "Preencha todos os campos obrigatórios", variant: "destructive" });
      return;
    }
    if (!isValidCpf(cpf)) {
      toast({ title: "CPF inválido", description: "Confira os números digitados.", variant: "destructive" });
      return;
    }
    if (password.length < 8) {
      toast({ title: "A senha deve ter pelo menos 8 caracteres", variant: "destructive" });
      return;
    }
    if (phoneInvalid) {
      toast({ title: "Número de WhatsApp inválido", description: "Confira o país e o número digitado.", variant: "destructive" });
      return;
    }

    setLoading(true);
    try {
      await api.register({
        email: email.trim(),
        password,
        full_name: fullName.trim(),
        cpf: onlyDigits(cpf),
        birth_date: birthDate,
        phone_number: phone,
      });
      trackEvent("registration_completed");
      toast({ title: "Conta criada! 🧉", description: "Falta só o pagamento para liberar o bot no WhatsApp." });
      navigate("/pay-pix");
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Não foi possível criar a conta.";
      toast({ title: "Erro ao criar conta", description: message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthShell>
      <Card className="w-full border-border/70 shadow-xl">
        <CardHeader className="text-center space-y-4">
          <div className="flex justify-center">
            <Link to="/">
              <Logo variant="full" size="xl" withMark />
            </Link>
          </div>
          <div>
            <CardTitle className="font-display text-xl">Crie sua conta 🧉</CardTitle>
            <CardDescription>Último passo antes de assinar e liberar o bot no WhatsApp</CardDescription>
          </div>
        </CardHeader>
        <form onSubmit={handleRegister}>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="fullName">Nome completo *</Label>
              <Input
                id="fullName"
                placeholder="Seu nome"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
                maxLength={100}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="cpf">CPF *</Label>
                <Input
                  id="cpf"
                  inputMode="numeric"
                  placeholder="000.000.000-00"
                  value={cpf}
                  onChange={(e) => setCpf(maskCpf(e.target.value))}
                  className={cpfInvalid ? "border-destructive focus-visible:ring-destructive" : ""}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="birth">Nascimento *</Label>
                <Input
                  id="birth"
                  type="date"
                  value={birthDate}
                  max={today}
                  min="1900-01-01"
                  onChange={(e) => setBirthDate(e.target.value)}
                  required
                />
              </div>
            </div>
            {cpfInvalid && <p className="-mt-2 text-xs text-destructive">CPF inválido.</p>}
            <div className="space-y-2">
              <Label htmlFor="email">E-mail *</Label>
              <Input
                id="email"
                type="email"
                placeholder="seu@email.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                maxLength={255}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="phone">WhatsApp *</Label>
              <PhoneField id="phone" value={phone} onChange={setPhone} invalid={phoneInvalid} disabled={loading} />
              {phoneInvalid ? (
                <p className="text-xs text-destructive">
                  Número inválido para o país selecionado.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Escolha o país e digite o DDD + número. É por ele que o bot identifica suas transações.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">Senha *</Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="Mínimo 8 caracteres"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={8}
                  maxLength={128}
                />
                <button
                  type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </CardContent>
          <CardFooter className="flex-col gap-4">
            <label className="flex items-start gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={acceptedTerms}
                onChange={(e) => setAcceptedTerms(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
              />
              <span>
                Li e aceito os{" "}
                <Link to="/termos" target="_blank" className="text-primary hover:underline">Termos de Uso</Link>{" "}
                e a{" "}
                <Link to="/privacidade" target="_blank" className="text-primary hover:underline">Política de Privacidade</Link>.
              </span>
            </label>
            <Button type="submit" className="w-full bg-secondary hover:bg-secondary/90" disabled={loading || phoneInvalid || cpfInvalid || !acceptedTerms}>
              <UserPlus className="mr-2 h-4 w-4" />
              {loading ? "Criando conta..." : "Criar conta e ir para o pagamento"}
            </Button>
            <p className="text-sm text-muted-foreground text-center">
              Já tem conta?{" "}
              <Link to="/login" className="text-primary font-semibold hover:underline">
                Fazer login
              </Link>
            </p>
          </CardFooter>
        </form>
      </Card>
    </AuthShell>
  );
};

export default Register;
