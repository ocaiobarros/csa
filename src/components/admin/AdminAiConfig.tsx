import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type AiConfig, type AiProvider } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sparkles, Loader2, KeyRound, Eye, EyeOff } from "lucide-react";

const PROVIDER_LABEL: Record<AiProvider, string> = {
  gemini: "Google Gemini",
  alternativa: "IA alternativa",
};
const KEY_ENV: Record<AiProvider, string> = { gemini: "AI_API_KEY", alternativa: "AI_ALT_KEY" };
const ORDER: AiProvider[] = ["gemini", "alternativa"];

/**
 * Liga/desliga a IA, escolhe provedor/modelo e permite colar/salvar as API keys
 * de cada provedor direto pelo painel (têm prioridade sobre o env). A chave
 * nunca é exibida de volta — só o status (configurada via painel/env).
 * STT (áudio) é sempre via Gemini.
 */
export function AdminAiConfig() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["admin-ai-config"], queryFn: () => api.adminAiConfig() });

  const [enabled, setEnabled] = useState(false);
  const [provider, setProvider] = useState<AiProvider>("gemini");
  const [model, setModel] = useState("");
  // Campos de chave (nunca pré-preenchidos com o segredo). Vazio = não altera.
  const [geminiKey, setGeminiKey] = useState("");
  const [altKey, setAltKey] = useState("");
  const [showKeys, setShowKeys] = useState(false);
  useEffect(() => {
    if (data) { setEnabled(data.enabled); setProvider(data.provider); setModel(data.model); }
  }, [data]);

  const save = useMutation({
    mutationFn: () => {
      const patch: Partial<{ enabled: boolean; provider: AiProvider; model: string; gemini_key: string; alternativa_key: string }> = {
        enabled, provider, model: model.trim(),
      };
      // Só envia a chave quando o admin digitou algo — em branco mantém a atual.
      if (geminiKey.trim()) patch.gemini_key = geminiKey.trim();
      if (altKey.trim()) patch.alternativa_key = altKey.trim();
      return api.updateAiConfig(patch);
    },
    onSuccess: (res) => {
      setGeminiKey(""); setAltKey(""); // limpa os campos após salvar
      void qc.invalidateQueries({ queryKey: ["admin-ai-config"] });
      void qc.invalidateQueries({ queryKey: ["admin-bot-usage"] });
      toast({ title: "Configuração de IA salva", description: res.enabled ? `${PROVIDER_LABEL[res.provider]} · ${res.model}` : "IA desligada." });
    },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Não consegui salvar", description: e instanceof Error ? e.message : "Tente de novo." }),
  });

  // Limpa a chave salva no painel (volta a usar o env), sem depender do botão Salvar.
  const clearKey = useMutation({
    mutationFn: (p: AiProvider) => api.updateAiConfig(p === "gemini" ? { gemini_key: "" } : { alternativa_key: "" }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["admin-ai-config"] }); toast({ title: "Chave do painel removida" }); },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Não consegui remover", description: e instanceof Error ? e.message : "Tente de novo." }),
  });

  // Testa a chave no provedor (a colada no campo, ou a ativa se o campo estiver vazio).
  const test = useMutation({
    mutationFn: (p: AiProvider) => api.testAiKey({ provider: p, key: (p === "gemini" ? geminiKey : altKey).trim() || undefined }),
    onSuccess: (res, p) => {
      if (res.ok) toast({ title: `${PROVIDER_LABEL[p]}: chave válida ✅`, description: res.models ? `${res.models} modelos disponíveis` : "Conexão OK." });
      else toast({ variant: "destructive", title: `${PROVIDER_LABEL[p]}: falhou`, description: res.error });
    },
    onError: (e: unknown) => toast({ variant: "destructive", title: "Não consegui testar", description: e instanceof Error ? e.message : "Tente de novo." }),
  });

  if (isLoading || !data) return <Skeleton className="h-72 rounded-xl" />;

  const cfg: AiConfig = data;
  const selectedConfigured = cfg.providers[provider]?.configured;
  const placeholder = cfg.providers[provider]?.default_model ?? "";
  const blockEnable = enabled && !selectedConfigured;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Sparkles className="h-4 w-4 text-primary" />
          Inteligência artificial
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Liga/desliga */}
        <div className="flex items-center justify-between rounded-lg border p-3">
          <div>
            <p className="text-sm font-medium text-foreground">IA ligada</p>
            <p className="text-xs text-muted-foreground">Normaliza mensagens, humaniza respostas, classifica intenções e transcreve áudios.</p>
          </div>
          <Switch checked={enabled} onCheckedChange={setEnabled} />
        </div>

        {/* Provedor + modelo */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label className="text-xs">Provedor</Label>
            <Select value={provider} onValueChange={(v) => { setProvider(v as AiProvider); setModel(cfg.providers[v as AiProvider]?.default_model ?? ""); }}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {ORDER.map((p) => (
                  <SelectItem key={p} value={p} disabled={!cfg.providers[p].configured}>
                    {PROVIDER_LABEL[p]}{cfg.providers[p].configured ? "" : " (sem chave)"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ai-model" className="text-xs">Modelo</Label>
            <Input id="ai-model" value={model} onChange={(e) => setModel(e.target.value)} placeholder={placeholder} />
          </div>
        </div>

        {/* Chaves de API por provedor — coladas e salvas pelo painel */}
        <div className="space-y-3 rounded-lg border p-3">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-2 text-sm font-medium text-foreground">
              <KeyRound className="h-4 w-4 text-primary" /> Chaves de API
            </p>
            <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 px-2 text-xs" onClick={() => setShowKeys((v) => !v)}>
              {showKeys ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {showKeys ? "Ocultar" : "Mostrar"}
            </Button>
          </div>
          {ORDER.map((p) => {
            const info = cfg.providers[p];
            const value = p === "gemini" ? geminiKey : altKey;
            const setValue = p === "gemini" ? setGeminiKey : setAltKey;
            const srcLabel = info.source === "painel" ? "salva no painel" : info.source === "env" ? `via ${KEY_ENV[p]} (env)` : "não configurada";
            return (
              <div key={p} className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor={`key-${p}`} className="text-xs">{PROVIDER_LABEL[p]}</Label>
                  <span className="flex items-center gap-2">
                    <Badge variant={info.configured ? "default" : "secondary"} className="font-normal">{srcLabel}</Badge>
                    {info.source === "painel" && (
                      <button type="button" className="text-xs text-muted-foreground underline hover:text-destructive"
                        onClick={() => clearKey.mutate(p)} disabled={clearKey.isPending}>
                        remover
                      </button>
                    )}
                  </span>
                </div>
                <div className="flex gap-2">
                  <Input
                    id={`key-${p}`}
                    type={showKeys ? "text" : "password"}
                    autoComplete="off"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    placeholder={info.configured ? "•••••••• (deixe em branco para manter)" : `Cole a API key do ${PROVIDER_LABEL[p]}`}
                    className="flex-1"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => test.mutate(p)}
                    disabled={test.isPending || (!value.trim() && !info.configured)}
                    title={value.trim() ? "Testar a chave digitada" : "Testar a chave ativa"}
                  >
                    {test.isPending && test.variables === p ? <Loader2 className="h-4 w-4 animate-spin" /> : "Testar"}
                  </Button>
                </div>
              </div>
            );
          })}
          <p className="text-xs text-muted-foreground">
            A chave colada aqui tem prioridade sobre a do servidor e nunca é exibida de volta. Em branco, mantém a atual.
            Ao <strong>Salvar</strong>, cada chave nova é testada no provedor — se for inválida, o salvamento é bloqueado.
          </p>
        </div>

        {blockEnable && (
          <p className="text-xs text-destructive">
            O provedor <strong>{PROVIDER_LABEL[provider]}</strong> não tem chave. Cole a API key dele acima e salve.
          </p>
        )}

        <Button onClick={() => save.mutate()} disabled={save.isPending} className="w-full sm:w-auto">
          {save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Salvar
        </Button>

        <p className="text-xs text-muted-foreground">
          Áudio (transcrição) usa sempre o <strong>Gemini nativo</strong> — {cfg.stt.configured ? "configurado" : "sem chave (áudios pedem texto)"} —
          independentemente do provedor de chat, porque nem todo provedor transcreve e o alternativo recusa o formato do WhatsApp.
        </p>
      </CardContent>
    </Card>
  );
}
