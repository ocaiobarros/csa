import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Cookie, ShieldCheck, BarChart3, Megaphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import {
  getConsent, saveConsent, getAnonId, ALL_ACCEPTED, ONLY_NECESSARY, CONSENT_VERSION,
  type ConsentCategory, type ConsentChoices,
} from "@/lib/consent";
import { api } from "@/lib/api";

const CATEGORIES: Array<{
  key: ConsentCategory; label: string; icon: typeof ShieldCheck; locked?: boolean; desc: string;
}> = [
  {
    key: "necessary", label: "Necessários", icon: ShieldCheck, locked: true,
    desc: "Essenciais para o site funcionar: login, segurança e suas preferências. Sempre ativos e não exigem consentimento (LGPD).",
  },
  {
    key: "analytics", label: "Analytics", icon: BarChart3,
    desc: "Medem, de forma agregada, como o site é usado para melhorarmos a experiência. Só com sua autorização.",
  },
  {
    key: "marketing", label: "Marketing", icon: Megaphone,
    desc: "Permitem anúncios mais relevantes e medir campanhas. Só com sua autorização.",
  },
];

/**
 * Banner de consentimento de cookies (LGPD). Mostra na primeira visita (ou quando
 * a política muda de versão). Aceitar e recusar têm o MESMO destaque, e o usuário
 * pode reabrir e revogar a qualquer momento (evento "cookie-consent-open").
 */
export function CookieConsent() {
  const [visible, setVisible] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [choices, setChoices] = useState<ConsentChoices>(ONLY_NECESSARY);

  useEffect(() => {
    // Sem registro válido → mostra o banner.
    if (!getConsent()) setVisible(true);
    // Reabrir preferências a partir de qualquer lugar (ex.: rodapé).
    const reopen = () => {
      const cur = getConsent();
      if (cur) setChoices(cur.choices);
      setCustomizing(true);
      setVisible(true);
    };
    window.addEventListener("cookie-consent-open", reopen);
    return () => window.removeEventListener("cookie-consent-open", reopen);
  }, []);

  const commit = (c: ConsentChoices) => {
    saveConsent(c);
    // Trilha de auditoria no servidor (LGPD) — best-effort, não bloqueia a UI.
    api
      .recordConsent({ policy_version: CONSENT_VERSION, anon_id: getAnonId(), choices: c })
      .catch(() => {});
    setVisible(false);
    setCustomizing(false);
  };

  if (!visible) return null;

  return (
    <>
      {/* Banner inferior — não bloqueia o uso do site */}
      <div className="fixed inset-x-0 bottom-0 z-50 animate-fade-in-up p-3 sm:p-4">
        <div className="surface mx-auto flex max-w-4xl flex-col gap-4 p-4 shadow-xl sm:flex-row sm:items-center sm:gap-5 sm:p-5">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/15">
              <Cookie className="h-5 w-5" />
            </span>
            <p className="text-sm text-muted-foreground">
              Usamos cookies essenciais para o site funcionar e, com sua autorização, cookies de
              analytics e marketing. Você escolhe.{" "}
              <Link to="/privacidade" className="font-medium text-primary underline underline-offset-2">
                Saiba mais
              </Link>
              .
            </p>
          </div>
          {/* Recusar e aceitar com o mesmo peso (LGPD) */}
          <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
            <Button variant="ghost" size="sm" onClick={() => { setChoices(getConsent()?.choices ?? ONLY_NECESSARY); setCustomizing(true); }}>
              Personalizar
            </Button>
            <Button variant="outline" size="sm" onClick={() => commit(ONLY_NECESSARY)}>
              Rejeitar não essenciais
            </Button>
            <Button size="sm" onClick={() => commit(ALL_ACCEPTED)}>
              Aceitar todos
            </Button>
          </div>
        </div>
      </div>

      {/* Modal de personalização granular */}
      <Dialog open={customizing} onOpenChange={setCustomizing}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Cookie className="h-5 w-5 text-primary" />
              Preferências de cookies
            </DialogTitle>
            <DialogDescription>
              Ative as categorias que você autoriza. Sua escolha fica registrada e pode ser alterada
              quando quiser.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            {CATEGORIES.map((cat) => (
              <div key={cat.key} className="flex items-start justify-between gap-4 rounded-lg border border-border/70 p-3">
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <cat.icon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground">
                      {cat.label}
                      {cat.locked && <span className="ml-2 text-xs font-normal text-muted-foreground">(sempre ativo)</span>}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{cat.desc}</p>
                  </div>
                </div>
                <Switch
                  checked={cat.locked ? true : choices[cat.key]}
                  disabled={cat.locked}
                  onCheckedChange={(v) => setChoices((c) => ({ ...c, [cat.key]: v }))}
                  aria-label={`Ativar ${cat.label}`}
                />
              </div>
            ))}
          </div>

          <DialogFooter className="gap-2 sm:justify-between">
            <Button variant="outline" onClick={() => commit(ONLY_NECESSARY)}>
              Rejeitar não essenciais
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => commit(choices)}>
                Salvar escolhas
              </Button>
              <Button onClick={() => commit(ALL_ACCEPTED)}>Aceitar todos</Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
