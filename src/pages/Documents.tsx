import { useRef, useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { Navigate, Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState } from "@/components/ui/empty-state";
import { DocumentPreviewSheet } from "@/components/documents/DocumentPreviewSheet";
import { useToast } from "@/hooks/use-toast";
import { api, type Document, type DocumentFilters } from "@/lib/api";
import { FileText, Upload, Download, Trash2, Loader2, Image as ImageIcon, FileSpreadsheet, MessageCircle, Lock, Search, CheckCircle2, AlertCircle, Clock, Link2, Eye } from "lucide-react";
import type { LucideIcon } from "lucide-react";

const MAX_MB = 15;
const PAGE = 20;

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
function iconFor(mime: string): LucideIcon {
  if (mime.startsWith("image/")) return ImageIcon;
  if (mime.includes("sheet") || mime.includes("excel") || mime === "text/csv") return FileSpreadsheet;
  return FileText;
}
// situação de processamento → rótulo + tom
function jobBadge(status?: string | null): { label: string; icon: LucideIcon; cls: string } | null {
  if (status === "COMPLETED") return { label: "Processado", icon: CheckCircle2, cls: "text-success" };
  if (status === "REVIEW_REQUIRED") return { label: "Em revisão", icon: AlertCircle, cls: "text-amber-600 dark:text-amber-400" };
  if (status === "FAILED") return { label: "Falhou", icon: AlertCircle, cls: "text-destructive" };
  if (status) return { label: "Processando", icon: Clock, cls: "text-muted-foreground" };
  return null;
}

const Documents = () => {
  const { user, profile } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Document | null>(null);
  const canUpload = profile?.subscription_status === "active";

  // filtros (server-side)
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [type, setType] = useState<string>("all");
  const [source, setSource] = useState<string>("all");
  const [status, setStatus] = useState<string>("all");
  const [sort, setSort] = useState<string>("recent");
  const [page, setPage] = useState(0);

  useEffect(() => { const t = setTimeout(() => { setDebounced(search); setPage(0); }, 300); return () => clearTimeout(t); }, [search]);
  useEffect(() => { setPage(0); }, [type, source, status, sort]);

  const filters: DocumentFilters = {
    q: debounced || undefined,
    type: type === "all" ? undefined : (type as DocumentFilters["type"]),
    source: source === "all" ? undefined : (source as DocumentFilters["source"]),
    status: status === "all" ? undefined : (status as DocumentFilters["status"]),
    sort: sort as DocumentFilters["sort"],
    limit: PAGE,
    offset: page * PAGE,
  };
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["documents", filters],
    queryFn: () => api.listDocuments(filters),
    placeholderData: keepPreviousData,
    enabled: !!user,
  });
  const invalidate = () => void qc.invalidateQueries({ queryKey: ["documents"] });

  const upload = useMutation({
    mutationFn: (file: File) => api.uploadDocument(file),
    onSuccess: (r) => {
      invalidate();
      if (r.duplicate) {
        toast({ title: "Arquivo já recebido", description: `${r.document.filename} — mesmo conteúdo; não vou duplicar os lançamentos.` });
      } else {
        toast({ title: "Arquivo enviado", description: `${r.document.filename} — estou processando os lançamentos.` });
      }
    },
    onError: (err: unknown) => toast({ variant: "destructive", title: "Não consegui enviar", description: err instanceof Error ? err.message : "Tente de novo." }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteDocument(id),
    onSuccess: () => { invalidate(); toast({ title: "Arquivo arquivado", description: "Some da lista; o vínculo com os lançamentos é preservado." }); },
    onError: () => toast({ variant: "destructive", title: "Não consegui arquivar" }),
  });

  if (!user) return <Navigate to="/login" replace />;

  const docs = data?.documents ?? [];
  const total = data?.total ?? 0;
  const hasFilter = !!(debounced || type !== "all" || source !== "all" || status !== "all");
  const totalPages = Math.max(1, Math.ceil(total / PAGE));

  const pick = (file?: File) => {
    if (!file) return;
    if (file.size > MAX_MB * 1024 * 1024) { toast({ variant: "destructive", title: "Arquivo muito grande", description: `O limite é ${MAX_MB} MB.` }); return; }
    upload.mutate(file);
  };
  const baixar = async (id: string, filename: string) => {
    setBusy(true);
    try { await api.downloadDocument(id, filename); }
    catch { toast({ variant: "destructive", title: "Não consegui baixar o arquivo" }); }
    finally { setBusy(false); }
  };

  return (
    <AppShell icon={FileText} eyebrow="Arquivos" title="Documentos"
      subtitle="Seu arquivo financeiro: comprovantes e extratos, com preview, situação e vínculo aos lançamentos."
      actions={canUpload ? (
        <>
          <input ref={inputRef} type="file" className="hidden"
            accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv"
            onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          <Button onClick={() => inputRef.current?.click()} disabled={upload.isPending}>
            {upload.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
            Enviar arquivo
          </Button>
        </>
      ) : undefined}
    >
      {!canUpload && (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-4 sm:flex-row sm:items-center">
          <Lock className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="flex-1">
            <p className="text-sm font-semibold text-foreground">Guardar documentos é do Plano Ouro</p>
            <p className="text-sm text-muted-foreground">Ative sua assinatura para enviar e guardar arquivos aqui e pelo WhatsApp.</p>
          </div>
          <Link to="/pay-pix"><Button size="sm" className="bg-secondary text-secondary-foreground hover:bg-secondary/90">Assinar</Button></Link>
        </div>
      )}

      {/* Barra de filtros — busca/tipo/origem/situação/ordenação (tudo server-side). */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative min-w-0 flex-1 sm:min-w-[220px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nome ou conteúdo do lançamento…" className="h-9 pl-9" />
        </div>
        <Filter value={type} onChange={setType} placeholder="Tipo" options={[["all", "Todo tipo"], ["pdf", "PDF"], ["image", "Imagem"], ["sheet", "Planilha"], ["doc", "Documento"], ["other", "Outros"]]} />
        <Filter value={source} onChange={setSource} placeholder="Origem" options={[["all", "Toda origem"], ["whatsapp", "WhatsApp"], ["app", "Upload"]]} />
        <Filter value={status} onChange={setStatus} placeholder="Situação" options={[["all", "Toda situação"], ["completed", "Processado"], ["review", "Em revisão"], ["failed", "Falhou"], ["none", "Sem processamento"]]} />
        <Filter value={sort} onChange={setSort} placeholder="Ordenar" options={[["recent", "Mais recentes"], ["oldest", "Mais antigos"], ["name", "Nome (A-Z)"], ["largest", "Maiores"]]} />
      </div>

      {/* Lista */}
      {isLoading ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 rounded-xl" />)}</div>
      ) : isError ? (
        <EmptyState icon={AlertCircle} title="Não consegui carregar" description="Houve um erro ao buscar seus documentos."
          action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
      ) : docs.length === 0 ? (
        <EmptyState icon={hasFilter ? Search : FileText}
          title={hasFilter ? "Nenhum documento encontrado" : "Nenhum arquivo ainda"}
          description={hasFilter ? "Ajuste a busca ou os filtros." : "Envie um comprovante, boleto ou extrato — ou mande direto no WhatsApp do CSA-Infra+."} />
      ) : (
        <div className="space-y-2">
          {docs.map((d) => {
            const Icone = iconFor(d.mime);
            const jb = jobBadge(d.job_status);
            const canPreview = d.mime.startsWith("image/") || d.mime === "application/pdf";
            return (
              <div key={d.id} className="surface surface-hover flex items-center justify-between gap-3 p-3">
                <button type="button" onClick={() => setPreview(d)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <Icone className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">{d.filename}</p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span className="tabular-nums">{fmtSize(Number(d.size))}</span>
                      <span>·</span>
                      <span>{new Date(d.created_at).toLocaleDateString("pt-BR")}</span>
                      {d.source === "whatsapp" && <Badge variant="outline" className="h-4 gap-1 px-1.5 text-[10px] text-green-600"><MessageCircle className="h-2.5 w-2.5" />WhatsApp</Badge>}
                      {jb && <Badge variant="outline" className={`h-4 gap-1 px-1.5 text-[10px] ${jb.cls}`}><jb.icon className="h-2.5 w-2.5" />{jb.label}</Badge>}
                      {!!d.linked_tx && d.linked_tx > 0 && <Badge variant="outline" className="h-4 gap-1 px-1.5 text-[10px]"><Link2 className="h-2.5 w-2.5" />{d.linked_tx} lançamento(s)</Badge>}
                    </div>
                  </div>
                </button>
                <div className="flex shrink-0 gap-1">
                  {canPreview && <Button size="icon" variant="ghost" className="h-8 w-8" title="Ver" onClick={() => setPreview(d)}><Eye className="h-4 w-4" /></Button>}
                  <Button size="icon" variant="ghost" className="h-8 w-8" title="Baixar" disabled={busy} onClick={() => baixar(d.id, d.filename)}><Download className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" className="h-8 w-8" title="Arquivar" onClick={() => remove.mutate(d.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                </div>
              </div>
            );
          })}

          {/* Paginação server-side */}
          {total > PAGE && (
            <div className="flex items-center justify-between pt-2 text-sm">
              <span className="text-muted-foreground">
                {page * PAGE + 1}–{Math.min((page + 1) * PAGE, total)} de <span className="tabular-nums">{total}</span>
              </span>
              <div className="flex gap-1">
                <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>Anterior</Button>
                <Button variant="outline" size="sm" disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)}>Próxima</Button>
              </div>
            </div>
          )}
        </div>
      )}

      <DocumentPreviewSheet doc={preview} open={preview !== null} onClose={() => setPreview(null)} onDownload={baixar} />
    </AppShell>
  );
};

function Filter({ value, onChange, placeholder, options }: {
  value: string; onChange: (v: string) => void; placeholder: string; options: [string, string][];
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-9 w-full sm:w-auto sm:min-w-[130px]"><SelectValue placeholder={placeholder} /></SelectTrigger>
      <SelectContent>{options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
    </Select>
  );
}

export default Documents;
