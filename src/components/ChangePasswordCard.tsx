import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { api, ApiError } from "@/lib/api";
import { KeyRound, Eye, EyeOff, Loader2 } from "lucide-react";

/**
 * Card de troca de senha do próprio usuário (senha atual → nova → confirmar).
 * Usado no Perfil (usuário) e no painel Admin — o admin não acessa /profile
 * (rota userOnly redireciona admin para /admin), então precisa desta versão aqui.
 */
export function ChangePasswordCard() {
  const { toast } = useToast();
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (newPw.length < 8) { toast({ variant: "destructive", title: "Senha muito curta", description: "A nova senha precisa de ao menos 8 caracteres." }); return; }
    if (newPw !== confirmPw) { toast({ variant: "destructive", title: "As senhas não conferem", description: "A confirmação está diferente da nova senha." }); return; }
    if (newPw === curPw) { toast({ variant: "destructive", title: "Escolha uma senha diferente", description: "A nova senha deve ser diferente da atual." }); return; }
    setSaving(true);
    try {
      await api.changePassword(curPw, newPw);
      setCurPw(""); setNewPw(""); setConfirmPw("");
      toast({ title: "Senha alterada", description: "Sua nova senha já está valendo. 🧉" });
    } catch (err) {
      toast({ variant: "destructive", title: "Não foi possível trocar a senha", description: err instanceof ApiError ? err.message : "Tente de novo." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-primary" />
          Segurança — Trocar senha
        </CardTitle>
        <Button variant="ghost" size="sm" onClick={() => setShowPw((v) => !v)} title={showPw ? "Ocultar senhas" : "Mostrar senhas"}>
          {showPw ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          <span className="sr-only">{showPw ? "Ocultar" : "Mostrar"} senhas</span>
        </Button>
      </CardHeader>
      <CardContent>
        <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="grid gap-3 sm:max-w-md">
          <div className="space-y-1.5">
            <Label htmlFor="cur-pw">Senha atual</Label>
            <Input id="cur-pw" type={showPw ? "text" : "password"} autoComplete="current-password" value={curPw} onChange={(e) => setCurPw(e.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-pw">Nova senha (mín. 8)</Label>
            <Input id="new-pw" type={showPw ? "text" : "password"} autoComplete="new-password" minLength={8} value={newPw} onChange={(e) => setNewPw(e.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="confirm-pw">Confirmar nova senha</Label>
            <Input id="confirm-pw" type={showPw ? "text" : "password"} autoComplete="new-password" minLength={8} value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} required
              aria-invalid={confirmPw.length > 0 && confirmPw !== newPw} />
            {confirmPw.length > 0 && confirmPw !== newPw && <p className="text-xs text-destructive">A confirmação não confere com a nova senha.</p>}
          </div>
          <div>
            <Button type="submit" disabled={saving || !curPw || !newPw || !confirmPw}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Trocar senha"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
