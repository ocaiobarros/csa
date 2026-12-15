import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { Navigate, useNavigate } from "react-router-dom";
import { AppShell } from "@/components/layout/AppShell";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { api, ApiError } from "@/lib/api";
import { isValidCpf, maskCpf, onlyDigits, formatCpf } from "@/lib/cpf";
import { User, Mail, Crown, Calendar, Loader2, IdCard, Cake, Phone, Pencil, Trash2, Wallet, Eye, EyeOff, Sparkles } from "lucide-react";
import { ChangePasswordCard } from "@/components/ChangePasswordCard";

// Mascara dados sensíveis (CPF/telefone) preservando o formato — revela só os 2
// últimos dígitos. Puramente visual (o dado real não muda).
function maskSensitive(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length <= 2) return value;
  let shown = 0;
  let out = "";
  for (let i = value.length - 1; i >= 0; i--) {
    const ch = value[i];
    if (/\d/.test(ch)) { out = (shown < 2 ? ch : "•") + out; shown++; }
    else out = ch + out;
  }
  return out;
}

function toE164(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  if (!digits) return null;
  const withCountry = digits.startsWith("55") ? digits : `55${digits}`;
  if (withCountry.length < 12 || withCountry.length > 13) return null;
  return `+${withCountry}`;
}

function fmtBirth(iso: string | null | undefined): string {
  if (!iso) return "Não informado";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

// Vencimento da assinatura com contagem regressiva (o cliente precisa saber
// quando renovar — antes só o admin via isso).
function fmtVencimento(iso: string | null | undefined): string {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  const target = new Date(y, (m ?? 1) - 1, d);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((target.getTime() - today.getTime()) / 86_400_000);
  const data = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
  const quando = days < 0 ? "vencido" : days === 0 ? "vence hoje" : days === 1 ? "vence amanhã" : `vence em ${days} dias`;
  return `${data} · ${quando}`;
}

const statusConfig: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
  active: { label: "Ativo", variant: "default" },
  trial: { label: "Não pago", variant: "secondary" },
  past_due: { label: "Pagamento Pendente", variant: "destructive" },
  inactive: { label: "Inativo", variant: "outline" },
};

const Profile = () => {
  const { user, profile, refreshProfile, signOut } = useAuth();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [editing, setEditing] = useState(false);
  const [fullName, setFullName] = useState("");
  const [assistantName, setAssistantName] = useState("");
  const [cpf, setCpf] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [phone, setPhone] = useState("");
  const [openingBalance, setOpeningBalance] = useState("");
  const [saving, setSaving] = useState(false);

  const [delOpen, setDelOpen] = useState(false);
  const [delPassword, setDelPassword] = useState("");
  const [reveal, setReveal] = useState(false); // revelar dados sensíveis (dispositivo compartilhado)
  const [deleting, setDeleting] = useState(false);

  // Sincroniza o formulário quando o profile chega/atualiza.
  useEffect(() => {
    if (!profile) return;
    setFullName(profile.full_name ?? "");
    setAssistantName(profile.assistant_name ?? "");
    setCpf(profile.cpf ? maskCpf(profile.cpf) : "");
    setBirthDate(profile.birth_date ?? "");
    setPhone(profile.phone_number ?? "");
    setOpeningBalance(profile.opening_balance != null ? String(profile.opening_balance).replace(".", ",") : "");
  }, [profile]);

  // Aceita "1.500,50" / "1500,50" / "1500.50" / "-200" → número.
  const parseMoney = (s: string): number | null => {
    let t = s.trim().replace(/[^\d.,-]/g, "");
    if (!t) return null;
    if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  };

  if (!user) return <Navigate to="/login" replace />;

  const status = statusConfig[profile?.subscription_status || "trial"] || statusConfig.trial;
  const cpfDigits = onlyDigits(cpf);
  const cpfInvalid = editing && cpf.length > 0 && !isValidCpf(cpfDigits);

  const save = async () => {
    const patch: Record<string, string | number | null> = {};
    if (fullName.trim() && fullName.trim() !== (profile?.full_name ?? "")) patch.full_name = fullName.trim();
    // Nome do assistente: envia se mudou; vazio limpa (null).
    if (assistantName.trim() !== (profile?.assistant_name ?? "")) patch.assistant_name = assistantName.trim() || null;
    // Saldo inicial: compara com o atual (2 casas) e envia se mudou.
    const ob = parseMoney(openingBalance);
    if (ob != null && Math.round(ob * 100) !== Math.round((profile?.opening_balance ?? 0) * 100)) {
      patch.opening_balance = Math.round(ob * 100) / 100;
    }
    if (cpfDigits && cpfDigits !== (profile?.cpf ?? "")) {
      if (!isValidCpf(cpfDigits)) { toast({ variant: "destructive", title: "CPF inválido" }); return; }
      patch.cpf = cpfDigits;
    }
    if (birthDate && birthDate !== (profile?.birth_date ?? "")) patch.birth_date = birthDate;
    if (phone.trim() && phone.trim() !== (profile?.phone_number ?? "")) {
      const e164 = toE164(phone);
      if (!e164) { toast({ variant: "destructive", title: "Telefone inválido", description: "Use DDD + número." }); return; }
      patch.phone_number = e164;
    }
    if (Object.keys(patch).length === 0) { setEditing(false); return; }

    setSaving(true);
    try {
      await api.updateProfile(patch);
      await refreshProfile();
      if ("opening_balance" in patch) queryClient.invalidateQueries({ queryKey: ["transactions-summary"] });
      setEditing(false);
      toast({ title: "Dados atualizados", description: "Suas informações foram salvas." });
    } catch (err) {
      toast({ variant: "destructive", title: "Não consegui salvar", description: err instanceof ApiError ? err.message : "Tente de novo." });
    } finally {
      setSaving(false);
    }
  };

  const deleteAccount = async () => {
    setDeleting(true);
    try {
      await api.deleteAccount(delPassword);
      toast({ title: "Conta excluída", description: "Seus dados foram removidos. Até logo! 🧉" });
      await signOut();
      navigate("/");
    } catch (err) {
      toast({ variant: "destructive", title: "Não foi possível excluir", description: err instanceof ApiError ? err.message : "Tente de novo." });
    } finally {
      setDeleting(false);
    }
  };

  const Field = ({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) => (
    <div className="flex items-center gap-3">
      <span className="shrink-0">{icon}</span>
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="font-medium text-foreground tabular-nums [overflow-wrap:anywhere]">{value}</p>
      </div>
    </div>
  );

  return (
    <AppShell
      icon={User}
      eyebrow="Conta"
      title="Meu Perfil"
      subtitle="Gerencie seus dados, telefone e assinatura do CSA-Infra+ Money."
    >
            <div className="grid gap-6 md:grid-cols-2">
              {/* Dados da conta */}
              <Card>
                <CardHeader className="flex-row items-center justify-between space-y-0">
                  <CardTitle className="flex items-center gap-2">
                    <User className="h-5 w-5 text-primary" />
                    Dados da Conta
                  </CardTitle>
                  {!editing && (
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="sm" onClick={() => setReveal((r) => !r)}
                        title={reveal ? "Ocultar dados sensíveis" : "Revelar dados sensíveis"}>
                        {reveal ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        <span className="sr-only">{reveal ? "Ocultar" : "Revelar"} dados sensíveis</span>
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                        <Pencil className="mr-1 h-3.5 w-3.5" /> Editar
                      </Button>
                    </div>
                  )}
                </CardHeader>
                <CardContent className="space-y-4">
                  <Field icon={<Mail className="h-4 w-4 text-muted-foreground" />} label="Email" value={user.email} />

                  {!editing ? (
                    <>
                      <Field icon={<User className="h-4 w-4 text-muted-foreground" />} label="Nome" value={profile?.full_name || "Não informado"} />
                      <Field icon={<Sparkles className="h-4 w-4 text-muted-foreground" />} label="Assistente" value={profile?.assistant_name || "Sem nome (usa o padrão)"} />
                      <Field icon={<IdCard className="h-4 w-4 text-muted-foreground" />} label="CPF" value={profile?.cpf ? (reveal ? formatCpf(profile.cpf) : maskSensitive(formatCpf(profile.cpf))) : "Não informado"} />
                      <Field icon={<Cake className="h-4 w-4 text-muted-foreground" />} label="Data de nascimento" value={fmtBirth(profile?.birth_date)} />
                      <Field icon={<Phone className="h-4 w-4 text-muted-foreground" />} label="WhatsApp" value={profile?.phone_number ? (reveal ? profile.phone_number : maskSensitive(profile.phone_number)) : "Não informado"} />
                      <Field icon={<Wallet className="h-4 w-4 text-muted-foreground" />} label="Saldo inicial" value={(profile?.opening_balance ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} />
                    </>
                  ) : (
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="p-name">Nome completo</Label>
                        <Input id="p-name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="p-assistant">Nome do assistente (opcional)</Label>
                        <Input id="p-assistant" value={assistantName} maxLength={30} placeholder="Ex.: Valquíria" onChange={(e) => setAssistantName(e.target.value)} />
                        <p className="text-xs text-muted-foreground">Dê um nome ao seu assistente e chame por ele no WhatsApp: “Valquíria, gastei 10 no mercado”. Também dá pra definir pela conversa: “seu nome é Valquíria”. Funciona com ou sem o nome.</p>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="p-cpf">CPF</Label>
                        <Input id="p-cpf" value={cpf} onChange={(e) => setCpf(maskCpf(e.target.value))} inputMode="numeric" aria-invalid={cpfInvalid} />
                        {cpfInvalid && <p className="text-xs text-destructive">CPF inválido.</p>}
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="p-birth">Data de nascimento</Label>
                        <Input id="p-birth" type="date" value={birthDate} onChange={(e) => setBirthDate(e.target.value)} />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="p-phone">WhatsApp</Label>
                        <Input id="p-phone" type="tel" placeholder="(67) 99999-8888" value={phone} onChange={(e) => setPhone(e.target.value)} />
                        <p className="text-xs text-muted-foreground">É por este número que o bot te reconhece no WhatsApp.</p>
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="p-opening">Saldo inicial da conta (R$)</Label>
                        <Input id="p-opening" inputMode="decimal" placeholder="Ex.: 1500,00" value={openingBalance} onChange={(e) => setOpeningBalance(e.target.value)} />
                        <p className="text-xs text-muted-foreground">Quanto você já tinha na conta antes do primeiro lançamento. O saldo passa a ser este valor + entradas − saídas.</p>
                      </div>
                      <div className="flex gap-2 pt-1">
                        <Button onClick={save} disabled={saving || cpfInvalid}>
                          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Salvar"}
                        </Button>
                        <Button variant="outline" onClick={() => { setEditing(false); if (profile) { setFullName(profile.full_name ?? ""); setCpf(profile.cpf ? maskCpf(profile.cpf) : ""); setBirthDate(profile.birth_date ?? ""); setPhone(profile.phone_number ?? ""); setOpeningBalance(profile.opening_balance != null ? String(profile.opening_balance).replace(".", ",") : ""); } }}>
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {/* Assinatura */}
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Crown className="h-5 w-5 text-[hsl(45,90%,40%)]" />
                    Assinatura
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-muted-foreground">Status</span>
                    <Badge variant={status.variant}>{status.label}</Badge>
                  </div>
                  <Field
                    icon={<Calendar className="h-4 w-4 text-muted-foreground" />}
                    label="Membro desde"
                    value={profile?.created_at ? new Date(profile.created_at).toLocaleDateString("pt-BR") : "—"}
                  />
                  {profile?.subscription_status === "active" && profile?.next_billing_date && (
                    <Field
                      icon={<Crown className="h-4 w-4 text-[hsl(45,90%,40%)]" />}
                      label="Assinatura válida até"
                      value={fmtVencimento(profile.next_billing_date)}
                    />
                  )}
                  {profile?.subscription_status !== "active" && (
                    <div className="rounded-lg border border-amber-500/25 bg-amber-500/[0.06] p-3 text-center">
                      <p className="text-sm text-muted-foreground">
                        Assine o <span className="font-bold text-foreground">Plano Ouro</span> para acesso completo ao bot WhatsApp e relatórios avançados.
                      </p>
                    </div>
                  )}
                </CardContent>
              </Card>
            </div>

            {/* Segurança — trocar senha */}
            <ChangePasswordCard />

            {/* Zona de perigo */}
            <Card className="border-destructive/30">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-destructive">
                  <Trash2 className="h-5 w-5" />
                  Excluir minha conta
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm text-muted-foreground">
                  Remove permanentemente seu login e todos os seus dados (transações, tarefas, cobranças, documentos). Não dá pra desfazer.
                </p>
                <Button variant="destructive" className="shrink-0" onClick={() => { setDelPassword(""); setDelOpen(true); }}>
                  Excluir conta
                </Button>
              </CardContent>
            </Card>

      {/* Diálogo de exclusão */}
      <Dialog open={delOpen} onOpenChange={setDelOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Excluir sua conta</DialogTitle>
            <DialogDescription>
              Isso apaga tudo e é irreversível. Confirme com sua senha para continuar.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => { e.preventDefault(); deleteAccount(); }} className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="del-pw">Sua senha</Label>
              <Input id="del-pw" type="password" value={delPassword} onChange={(e) => setDelPassword(e.target.value)} required autoFocus />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDelOpen(false)}>Cancelar</Button>
              <Button type="submit" variant="destructive" disabled={deleting || !delPassword}>
                {deleting ? "Excluindo..." : "Excluir definitivamente"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
};

export default Profile;
