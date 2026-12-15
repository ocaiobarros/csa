// Notas (paridade MF-011b). Privadas por usuário, busca server-side, edição, arquivamento.
// O conteúdo é sempre TEXTO PLANO (renderizado com whitespace-pre-wrap, NUNCA como HTML)
// → XSS impossível. Vínculo opcional a um documento do arquivo financeiro.
import { useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { SubscriptionBanner } from "@/components/dashboard/SubscriptionBanner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/hooks/use-toast";
import { ShareDialog } from "@/components/shared/ShareDialog";
import { api, type Note } from "@/lib/api";
import { StickyNote, Plus, Search, Loader2, Archive, FileText, Save, X, Share2, Users, Eye } from "lucide-react";

const Notes = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [editing, setEditing] = useState<Note | "new" | null>(null);
  const [sharing, setSharing] = useState<Note | null>(null);
  useEffect(() => { const t = setTimeout(() => setDebounced(search), 300); return () => clearTimeout(t); }, [search]);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["notes", debounced], queryFn: () => api.listNotes(debounced || undefined),
    placeholderData: keepPreviousData, enabled: !!user,
  });
  const invalidate = () => void qc.invalidateQueries({ queryKey: ["notes"] });
  const fail = (e: unknown) => toast({ variant: "destructive", title: "Deu ruim", description: e instanceof Error ? e.message : "Tente de novo." });
  const archive = useMutation({ mutationFn: (id: string) => api.archiveNote(id), onSuccess: () => { invalidate(); toast({ title: "Nota arquivada" }); }, onError: fail });

  if (!user) return <Navigate to="/login" replace />;
  const notes = data?.notes ?? [];

  return (
    <AppShell icon={StickyNote} eyebrow="Organização" title="Notas"
      subtitle="Anotações privadas — ideias, senhas de contexto, lembretes. Só você vê."
      banner={<SubscriptionBanner />}
      actions={<Button size="sm" onClick={() => setEditing("new")}><Plus className="mr-1.5 h-4 w-4" />Nova nota</Button>}>

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar nas notas…" className="h-9 pl-9" />
      </div>

      {isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-40 rounded-xl" />)}</div>
      ) : isError ? (
        <EmptyState icon={StickyNote} title="Não consegui carregar" description="Houve um erro ao buscar suas notas."
          action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
      ) : notes.length === 0 ? (
        <EmptyState icon={StickyNote} title={debounced ? "Nenhuma nota encontrada" : "Nenhuma nota ainda"}
          description={debounced ? "Ajuste a busca." : "Crie sua primeira anotação — fica só com você."}
          action={!debounced ? <Button size="sm" onClick={() => setEditing("new")}><Plus className="mr-1.5 h-4 w-4" />Nova nota</Button> : undefined} />
      ) : (
        <div className="stagger grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {notes.map((n) => {
            const shared = n.is_owner === false;
            return (
              <div key={n.id} role="button" tabIndex={0} onClick={() => setEditing(n)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setEditing(n); } }}
                className="surface surface-hover focus-ring flex cursor-pointer flex-col p-4 text-left">
                <div className="flex items-start justify-between gap-2">
                  <p className="truncate font-medium text-foreground">{n.title || "(sem título)"}</p>
                  {!shared && (
                    <button type="button" title="Compartilhar" aria-label="Compartilhar nota"
                      onClick={(e) => { e.stopPropagation(); setSharing(n); }}
                      className="focus-ring -mr-1 -mt-1 shrink-0 rounded-md p-1.5 text-muted-foreground hover:text-primary">
                      <Share2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
                {/* TEXTO PLANO — nunca dangerouslySetInnerHTML. */}
                <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-sm text-muted-foreground">{n.content || "—"}</p>
                <div className="mt-auto flex items-center justify-between gap-2 pt-3">
                  {shared ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                      {n.role === "editor" ? <Users className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                      {n.role === "editor" ? "Editor" : "Leitura"} · {n.owner_name || "compartilhada"}
                    </span>
                  ) : n.document_filename ? (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><FileText className="h-3 w-3" />{n.document_filename}</span>
                  ) : <span />}
                  <span className="text-[10px] text-muted-foreground">{new Date(n.updated_at).toLocaleDateString("pt-BR")}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && <NoteEditor note={editing === "new" ? null : editing}
        readOnly={editing !== "new" && editing.role === "viewer"}
        onClose={() => setEditing(null)}
        onSaved={invalidate} onArchive={(id) => { archive.mutate(id); setEditing(null); }} onError={fail} />}
      {sharing && <ShareDialog resourceType="note" resourceId={sharing.id} resourceLabel={sharing.title || "(sem título)"} open onClose={() => setSharing(null)} />}
    </AppShell>
  );
};

function NoteEditor({ note, readOnly = false, onClose, onSaved, onArchive, onError }: {
  note: Note | null; readOnly?: boolean; onClose: () => void; onSaved: () => void; onArchive: (id: string) => void; onError: (e: unknown) => void;
}) {
  const { toast } = useToast();
  const [title, setTitle] = useState(note?.title ?? "");
  const [content, setContent] = useState(note?.content ?? "");
  const editable = note?.role === "editor"; // compartilhada comigo como editor
  const canEdit = !readOnly; // dono, nova, ou editor
  const save = useMutation({
    mutationFn: () => note ? api.updateNote(note.id, { title, content }) : api.createNote({ title, content }),
    onSuccess: () => { onSaved(); onClose(); toast({ title: note ? "Nota salva" : "Nota criada" }); },
    onError,
  });
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-4" onClick={onClose}>
      <div className="surface flex w-full max-w-lg flex-col gap-3 p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-bold text-foreground">{!note ? "Nova nota" : readOnly ? "Nota (somente leitura)" : "Editar nota"}</h2>
          <Button size="icon" variant="ghost" className="h-8 w-8" onClick={onClose}><X className="h-4 w-4" /></Button>
        </div>
        {(readOnly || editable) && note?.owner_name && (
          <p className="rounded-lg bg-primary/5 px-3 py-2 text-xs text-primary">
            Compartilhada por {note.owner_name} · {readOnly ? "você pode apenas visualizar" : "você pode editar"}.
          </p>
        )}
        <Input placeholder="Título" value={title} onChange={(e) => setTitle(e.target.value)} readOnly={readOnly} />
        <Textarea placeholder="Escreva sua nota…" value={content} onChange={(e) => setContent(e.target.value)} rows={10} readOnly={readOnly} />
        {!readOnly && <p className="text-xs text-muted-foreground">Texto simples. Formatação/HTML não é interpretada (por segurança).</p>}
        <div className="flex items-center justify-between gap-2">
          {note && !readOnly && note.is_owner !== false ? <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" onClick={() => onArchive(note.id)}><Archive className="mr-1.5 h-4 w-4" />Arquivar</Button> : <span />}
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>{readOnly ? "Fechar" : "Cancelar"}</Button>
            {canEdit && (
              <Button disabled={save.isPending} onClick={() => save.mutate()}>
                {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Save className="mr-1.5 h-4 w-4" />Salvar</>}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default Notes;
