// Drawer do DOCUMENTO: linha do tempo de processamento (import_job real), RESULTADO da
// importação (quantidade/entradas/saídas/período/reconciliação, da evidência gravada),
// lançamentos VINCULADOS e o preview seguro do arquivo (blob autenticado). Tudo real.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { api, getToken, type Document } from "@/lib/api";
import { categoryMeta } from "@/lib/categories";
import { Download, ExternalLink, CheckCircle2, AlertTriangle, XCircle, Loader2, Inbox, ArrowDownLeft, ArrowUpRight, FileText } from "lucide-react";

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dmy = (iso?: string | null) => (iso ? iso.split("-").reverse().slice(0, 3).join("/") : "—");

type Step = { label: string; state: "done" | "current" | "error" | "pending"; detail?: string };

function stepsFor(status: string | null | undefined): Step[] {
  const base = ["Recebido", "Lido (texto nativo)", "Validado", "Reconciliado", "Importado"];
  if (!status) return [{ label: "Recebido e guardado", state: "done" }, { label: "Sem processamento de extrato", state: "pending", detail: "Arquivo avulso — não é um extrato/comprovante lido automaticamente." }];
  if (status === "COMPLETED") return base.map((l) => ({ label: l, state: "done" as const }));
  if (status === "REVIEW_REQUIRED") return [
    { label: "Recebido", state: "done" }, { label: "Lido (texto nativo)", state: "done" }, { label: "Validado", state: "done" },
    { label: "Reconciliação não fechou", state: "error" }, { label: "Aguardando revisão", state: "current" },
  ];
  if (status === "FAILED") return [
    { label: "Recebido", state: "done" }, { label: "Leitura/processamento", state: "error" }, { label: "Falhou — arquivo preservado", state: "current" },
  ];
  return [{ label: "Recebido", state: "done" }, { label: "Processando…", state: "current" }];
}

const StepIcon = ({ s }: { s: Step["state"] }) =>
  s === "done" ? <CheckCircle2 className="h-4 w-4 text-success" /> :
  s === "error" ? <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" /> :
  s === "current" ? <Loader2 className="h-4 w-4 animate-spin text-primary" /> :
  <span className="h-2 w-2 rounded-full bg-muted-foreground/40" />;

export function DocumentPreviewSheet({ doc, open, onClose, onDownload }: {
  doc: Document | null; open: boolean; onClose: () => void; onDownload: (id: string, filename: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  const navigate = useNavigate();
  const detail = useQuery({ queryKey: ["document-detail", doc?.id], queryFn: () => api.documentDetail(doc!.id), enabled: open && !!doc });

  useEffect(() => {
    if (!doc || !open) { setUrl(null); setErr(false); return; }
    let alive = true; let objectUrl: string | null = null;
    (async () => {
      try {
        const res = await fetch(api.documentPreviewPath(doc.id), { headers: { Authorization: `Bearer ${getToken()}` } });
        if (!res.ok) { if (alive) setErr(true); return; }
        const blob = await res.blob();
        objectUrl = URL.createObjectURL(blob);
        if (alive) setUrl(objectUrl); else URL.revokeObjectURL(objectUrl);
      } catch { if (alive) setErr(true); }
    })();
    return () => { alive = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [doc, open]);

  const isImage = doc?.mime.startsWith("image/");
  const isPdf = doc?.mime === "application/pdf";
  const d = detail.data;
  const job = d?.job;
  const sum = d?.summary;
  const ev = d?.document.extract_evidence;
  const steps = stepsFor(job?.status ?? null);
  const reconciliado = ev?.recon_conflict === 0 && (ev?.items_written ?? 0) > 0;

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="border-b px-5 py-4 text-left">
          <SheetTitle className="truncate pr-6">{doc?.filename}</SheetTitle>
          <p className="text-xs text-muted-foreground">{doc && new Date(doc.created_at).toLocaleString("pt-BR")} {doc?.source === "whatsapp" && "· via WhatsApp"}</p>
        </SheetHeader>

        <div className="min-h-0 flex-1 space-y-5 overflow-auto p-5">
          {/* LINHA DO TEMPO */}
          <section>
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">Processamento</h4>
            {detail.isLoading ? <Skeleton className="h-24 w-full rounded-lg" /> : detail.isError ? <p className="text-sm text-muted-foreground">Não foi possível carregar o processamento.</p> : (
              <ol className="space-y-2">
                {steps.map((s, i) => (
                  <li key={i} className="flex items-start gap-2.5">
                    <span className="mt-0.5 flex h-4 w-4 items-center justify-center">{<StepIcon s={s.state} />}</span>
                    <span className="min-w-0">
                      <span className={`block text-sm ${s.state === "pending" ? "text-muted-foreground" : "text-foreground"}`}>{s.label}</span>
                      {s.detail && <span className="block text-xs text-muted-foreground">{s.detail}</span>}
                    </span>
                  </li>
                ))}
                {(job?.status === "REVIEW_REQUIRED" || job?.status === "FAILED") && job?.error_detail && (
                  <li className="ml-6 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                    <span className="font-medium">Motivo técnico:</span> {job.error_detail}
                  </li>
                )}
              </ol>
            )}
          </section>

          {/* RESULTADO */}
          {sum && sum.count > 0 && (
            <section>
              <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">Resultado da importação</h4>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-border/70 p-3"><p className="text-xs text-muted-foreground">Lançamentos</p><p className="font-display text-lg font-bold tabular-nums text-foreground">{sum.count}</p></div>
                <div className="rounded-lg border border-border/70 p-3"><p className="text-xs text-muted-foreground">Período</p><p className="text-sm font-medium text-foreground">{dmy(sum.from)} – {dmy(sum.to)}</p></div>
                <div className="rounded-lg border border-border/70 p-3"><p className="flex items-center gap-1 text-xs text-muted-foreground"><ArrowDownLeft className="h-3 w-3 text-success" />Entradas</p><p className="font-display text-base font-bold tabular-nums text-success">{brl(sum.income)}</p></div>
                <div className="rounded-lg border border-border/70 p-3"><p className="flex items-center gap-1 text-xs text-muted-foreground"><ArrowUpRight className="h-3 w-3 text-destructive" />Saídas</p><p className="font-display text-base font-bold tabular-nums text-destructive">{brl(sum.expense)}</p></div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {reconciliado && <Badge variant="outline" className="gap-1 text-success"><CheckCircle2 className="h-3 w-3" />Reconciliado</Badge>}
                {d?.document.extract_parser && <Badge variant="outline" className="gap-1"><FileText className="h-3 w-3" />{d.document.extract_parser} v{d.document.extract_parser_version}</Badge>}
                {typeof ev?.opening_balance === "number" && <Badge variant="outline">saldo anterior {brl(ev.opening_balance)}</Badge>}
              </div>
            </section>
          )}

          {/* LANÇAMENTOS VINCULADOS */}
          {d && d.txns.length > 0 && (
            <section>
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Lançamentos deste documento</h4>
                <button onClick={() => { onClose(); navigate("/transacoes"); }} className="text-xs font-medium text-primary hover:underline">ver em Transações</button>
              </div>
              <ul className="space-y-1">
                {d.txns.slice(0, 20).map((t) => {
                  const meta = categoryMeta(t.category); const Icon = meta.icon;
                  return (
                    <li key={t.id} className="flex items-center gap-2.5 rounded-lg border border-border/60 px-2.5 py-1.5">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md" style={{ backgroundColor: `${meta.color}1a`, color: meta.color }}><Icon className="h-3.5 w-3.5" /></span>
                      <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium text-foreground">{t.description || t.category}</span><span className="block text-[11px] text-muted-foreground">{t.category} · {dmy(t.transaction_date)}</span></span>
                      <span className={`shrink-0 text-xs font-semibold tabular-nums ${t.type === "income" ? "text-success" : "text-foreground"}`}>{t.type === "income" ? "+" : "−"}{brl(Number(t.amount))}</span>
                    </li>
                  );
                })}
                {d.txns.length > 20 && <li className="text-center text-xs text-muted-foreground">+{d.txns.length - 20} lançamento(s)</li>}
              </ul>
            </section>
          )}
          {d && sum?.count === 0 && !detail.isLoading && (
            <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground"><Inbox className="h-4 w-4" />Nenhum lançamento vinculado a este documento.</div>
          )}

          {/* PREVIEW DO ARQUIVO */}
          <section>
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">Arquivo</h4>
            <div className="overflow-hidden rounded-lg bg-muted/30">
              {err ? <p className="py-12 text-center text-sm text-muted-foreground">Não foi possível carregar o preview.</p>
                : !url ? <Skeleton className="h-[40vh] w-full" />
                : isImage ? <img src={url} alt={doc?.filename} className="mx-auto max-h-[60vh] w-auto object-contain" />
                : isPdf ? <object data={url} type="application/pdf" className="h-[60vh] w-full"><a href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 p-4 text-primary underline"><ExternalLink className="h-4 w-4" />Abrir PDF</a></object>
                : <div className="py-12 text-center text-sm text-muted-foreground">Sem preview para este tipo. Baixe para abrir.</div>}
            </div>
          </section>
        </div>

        <div className="flex items-center gap-2 border-t px-5 py-3">
          <Button variant="outline" size="sm" className="ml-auto" onClick={() => doc && onDownload(doc.id, doc.filename)}><Download className="mr-1.5 h-3.5 w-3.5" />Baixar</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
