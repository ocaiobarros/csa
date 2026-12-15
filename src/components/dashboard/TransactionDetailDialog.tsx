// Detalhe do lançamento com PROVENIÊNCIA (Fase 2): origem, documento (preview seguro),
// descrição original vs normalizada, datas (transação vs recebimento), regra/classe/
// confiança + motivo de revisão, e histórico de alterações. Read-first; edição de
// categoria/classe vem na UI de revisão (próxima fase).
import { useEffect, useState } from "react";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { api, getToken, type TransactionDetail } from "@/lib/api";
import { FileText, Image as ImageIcon, Mic, MessageCircle, Type, Pencil, HelpCircle, ExternalLink } from "lucide-react";

const ORIGIN_ICON: Record<string, typeof FileText> = {
  "file-text": FileText, image: ImageIcon, mic: Mic, "message-circle": MessageCircle, type: Type, pencil: Pencil, "help-circle": HelpCircle,
};
const CLASS_LABEL: Record<string, string> = { expense: "Gasto", income: "Receita", transfer: "Transferência", needs_review: "Em revisão", legacy: "—" };
const CLASS_TINT: Record<string, string> = { expense: "text-destructive", income: "text-success", transfer: "text-sky-600", needs_review: "text-amber-600" };

function fmtDateTime(s?: string | null): string {
  if (!s) return "—";
  const d = new Date(s);
  return isNaN(d.getTime()) ? String(s) : d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function TransactionDetailDialog({ id, open, onClose }: { id: string | null; open: boolean; onClose: () => void }) {
  const [detail, setDetail] = useState<TransactionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewErr, setPreviewErr] = useState(false);

  useEffect(() => {
    if (!id || !open) { setDetail(null); setPreviewUrl(null); setPreviewErr(false); return; }
    let alive = true;
    setLoading(true);
    api.transactionDetail(id).then((d) => { if (alive) setDetail(d); }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [id, open]);

  // Preview autenticado: busca o blob com o token e cria object URL (nunca URL pública).
  useEffect(() => {
    if (!id || !open || !detail?.provenance.has_document) return;
    let alive = true; let url: string | null = null;
    (async () => {
      try {
        const res = await fetch(api.transactionDocumentPath(id), { headers: { Authorization: `Bearer ${getToken()}` } });
        if (!res.ok) { if (alive) setPreviewErr(true); return; }
        const blob = await res.blob();
        url = URL.createObjectURL(blob);
        if (alive) setPreviewUrl(url); else URL.revokeObjectURL(url);
      } catch { if (alive) setPreviewErr(true); }
    })();
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [id, open, detail?.provenance.has_document]);

  const t = detail?.transaction;
  const OriginIcon = detail ? (ORIGIN_ICON[detail.provenance.origin.icon] ?? HelpCircle) : HelpCircle;
  const mime = t?.document_mime ?? "";
  const isImage = mime.startsWith("image/");
  const isPdf = mime === "application/pdf";

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto p-0 sm:max-w-md">
        <SheetHeader className="sticky top-0 z-10 border-b bg-card/95 px-5 py-4 backdrop-blur-lg">
          <SheetTitle>Detalhe do lançamento</SheetTitle>
        </SheetHeader>
        <div className="px-5 py-4">
        {loading || !detail || !t ? (
          <div className="space-y-3"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-20 w-full" /><Skeleton className="h-40 w-full" /></div>
        ) : (
          <div className="space-y-4 text-sm">
            {/* topo: valor + classe */}
            <div className="flex items-center justify-between">
              <span className={`font-display text-xl font-semibold ${t.type === "income" ? "text-success" : "text-destructive"}`}>
                {t.type === "income" ? "+" : "−"}{Number(t.amount).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}
              </span>
              <Badge variant="outline" className={CLASS_TINT[t.movement_class ?? ""] ?? ""}>{CLASS_LABEL[t.movement_class ?? "legacy"]}</Badge>
            </div>

            {/* origem */}
            <Field label="Origem">
              <span className="inline-flex items-center gap-1.5"><OriginIcon className="h-4 w-4 text-muted-foreground" />{detail.provenance.origin.label}</span>
            </Field>

            {/* motivo de revisão (§3) */}
            {detail.provenance.review_reason && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-amber-700 dark:text-amber-400">
                <p className="text-xs font-medium uppercase tracking-wide">Precisa de revisão</p>
                <p className="mt-0.5 text-sm">{detail.provenance.review_reason.label}</p>
              </div>
            )}

            {/* classificação */}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Categoria">{t.category}</Field>
              <Field label="Confiança">{t.category_confidence != null ? `${Math.round(Number(t.category_confidence) * 100)}%` : "—"}</Field>
              <Field label="Classificada por">{sourceLabel(t.category_source)}</Field>
              <Field label="Estado">{statusLabel(t.category_status)}</Field>
            </div>

            {/* descrições */}
            <Field label="Descrição original">{t.description || "—"}</Field>
            {t.normalized_description && t.normalized_description !== (t.description ?? "").toLowerCase() && (
              <Field label="Descrição normalizada"><span className="text-muted-foreground">{t.normalized_description}</span></Field>
            )}

            {/* datas */}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Data da transação">{t.source_datetime_raw || fmtDateTime(t.occurred_at)}</Field>
              <Field label="Recebido no CSA-Infra+">{fmtDateTime(t.imported_at)}</Field>
            </div>

            {/* documento + preview seguro */}
            {detail.provenance.has_document ? (
              <div className="space-y-2">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Comprovante</p>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <FileText className="h-4 w-4" /><span className="truncate">{t.document_filename}</span>
                  {t.document_size ? <span>· {(Number(t.document_size) / 1024).toFixed(0)} KB</span> : null}
                </div>
                <div className="overflow-hidden rounded-lg border bg-muted/30">
                  {previewErr ? (
                    <p className="p-4 text-center text-xs text-muted-foreground">Não foi possível carregar o preview.</p>
                  ) : !previewUrl ? (
                    <Skeleton className="h-48 w-full" />
                  ) : isImage ? (
                    <img src={previewUrl} alt="Comprovante" className="max-h-[50vh] w-full object-contain" />
                  ) : isPdf ? (
                    <object data={previewUrl} type="application/pdf" className="h-[50vh] w-full">
                      <a href={previewUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 p-4 text-primary underline">
                        <ExternalLink className="h-4 w-4" /> Abrir PDF
                      </a>
                    </object>
                  ) : (
                    <a href={previewUrl} download={t.document_filename ?? "documento"} className="flex items-center gap-1 p-4 text-primary underline">
                      <ExternalLink className="h-4 w-4" /> Baixar documento
                    </a>
                  )}
                </div>
              </div>
            ) : (
              <Field label="Comprovante"><span className="text-muted-foreground">Sem documento vinculado (lançamento manual ou por texto).</span></Field>
            )}

            {/* histórico de alterações */}
            {detail.audit.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Histórico</p>
                {detail.audit.map((a, i) => (
                  <p key={i} className="text-xs text-muted-foreground">
                    {fmtDateTime(a.created_at)} — {a.field}: <span className="line-through">{a.old_value || "—"}</span> → <span className="text-foreground">{a.new_value || "—"}</span> ({a.changed_by})
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-0.5 break-words text-foreground">{children}</p>
    </div>
  );
}
function sourceLabel(s?: string | null): string {
  return { auto_rule: "Regra automática", user_rule: "Regra sua", manual: "Você (manual)", legacy_import: "Importação" }[s ?? ""] ?? "—";
}
function statusLabel(s?: string | null): string {
  return { auto: "Classificado", needs_review: "Em revisão", confirmed: "Confirmado", legacy: "Legado" }[s ?? ""] ?? "—";
}
