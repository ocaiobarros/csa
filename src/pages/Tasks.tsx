import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { AppShell } from "@/components/layout/AppShell";
import { useConfirm } from "@/hooks/useConfirm";
import { SubscriptionBanner } from "@/components/dashboard/SubscriptionBanner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { ShareDialog } from "@/components/shared/ShareDialog";
import { api, type Task, type TaskStatus, type Project } from "@/lib/api";
import { ListTodo, Plus, Check, Trash2, Loader2, FolderKanban, CalendarClock, Share2, Users, Eye } from "lucide-react";

const COLUNAS: Array<{ status: TaskStatus; label: string; hint: string; bar: string; dot: string }> = [
  { status: "doing", label: "Fazendo", hint: "Em andamento", bar: "bg-brand-turquoise", dot: "text-brand-turquoise" },
  { status: "pending", label: "A fazer", hint: "Ainda não começou", bar: "bg-muted-foreground/40", dot: "text-muted-foreground" },
  { status: "done", label: "Concluídas", hint: "Feitas", bar: "bg-success", dot: "text-success" },
];

const SEM_PROJETO = "__none__"; // Select do Radix não aceita value=""

function fmtDue(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function isLate(t: Task): boolean {
  return !!t.due_at && t.status !== "done" && new Date(t.due_at).getTime() < Date.now();
}

const Tasks = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [projectId, setProjectId] = useState<string>(SEM_PROJETO);
  const [newProject, setNewProject] = useState("");
  const [sharingProject, setSharingProject] = useState<Project | null>(null);

  const { data: tasksData, isLoading, isError, refetch } = useQuery({ queryKey: ["tasks"], queryFn: () => api.listTasks() });
  const { data: projectsData } = useQuery({ queryKey: ["projects"], queryFn: () => api.listProjects() });

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ["tasks"] });
    void qc.invalidateQueries({ queryKey: ["projects"] });
  };
  const fail = (err: unknown) =>
    toast({
      variant: "destructive",
      title: "Deu ruim",
      description: err instanceof Error ? err.message : "Tente de novo.",
    });

  const createTask = useMutation({
    mutationFn: () =>
      api.createTask({
        title: title.trim(),
        // <input type="datetime-local"> devolve hora local sem fuso; o backend
        // espera ISO com offset.
        due_at: dueAt ? new Date(dueAt).toISOString() : null,
        project_id: projectId === SEM_PROJETO ? null : projectId,
      }),
    onSuccess: () => {
      setTitle(""); setDueAt("");
      invalidate();
      toast({ title: "Tarefa criada" });
    },
    onError: fail,
  });

  const complete = useMutation({ mutationFn: (id: string) => api.completeTask(id), onSuccess: invalidate, onError: fail });
  const remove = useMutation({ mutationFn: (id: string) => api.deleteTask(id), onSuccess: invalidate, onError: fail });
  const { confirm, dialog } = useConfirm();
  const move = useMutation({
    mutationFn: ({ id, status }: { id: string; status: TaskStatus }) => api.updateTask(id, { status }),
    onSuccess: invalidate,
    onError: fail,
  });
  const createProject = useMutation({
    mutationFn: () => api.createProject({ name: newProject.trim() }),
    onSuccess: () => { setNewProject(""); invalidate(); toast({ title: "Projeto criado" }); },
    onError: fail,
  });

  if (!user) return <Navigate to="/login" replace />;

  const tasks = tasksData?.tasks ?? [];
  const projects = projectsData?.projects ?? [];

  return (
    <AppShell
      icon={ListTodo}
      eyebrow="Organização"
      title="Tarefas"
      subtitle="Organize o que precisa ser feito. Com prazo definido, o bot te lembra no WhatsApp na hora."
      banner={<SubscriptionBanner />}
    >
            {/* Nova tarefa */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Nova tarefa</CardTitle>
              </CardHeader>
              <CardContent>
                <form
                  className="grid gap-3 md:grid-cols-[1fr_auto_auto_auto]"
                  onSubmit={(e) => { e.preventDefault(); if (title.trim()) createTask.mutate(); }}
                >
                  <Input placeholder="O que precisa ser feito?" value={title} onChange={(e) => setTitle(e.target.value)} />
                  <Input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} className="md:w-52" />
                  <Select value={projectId} onValueChange={setProjectId}>
                    <SelectTrigger className="md:w-44"><SelectValue placeholder="Projeto" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={SEM_PROJETO}>Sem projeto</SelectItem>
                      {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button type="submit" disabled={!title.trim() || createTask.isPending}>
                    {createTask.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="mr-2 h-4 w-4" />Adicionar</>}
                  </Button>
                </form>
                <p className="mt-2 text-xs text-muted-foreground">
                  Com prazo definido, o bot te lembra no WhatsApp na hora marcada.
                </p>
              </CardContent>
            </Card>

            {/* Colunas por status */}
            {isLoading ? (
              <div className="grid gap-4 md:grid-cols-3">
                {[0, 1, 2].map((i) => <Skeleton key={i} className="h-48 rounded-xl" />)}
              </div>
            ) : isError ? (
              <EmptyState icon={ListTodo} title="Não consegui carregar" description="Houve um erro ao buscar suas tarefas."
                action={<Button variant="outline" size="sm" onClick={() => refetch()}>Tentar de novo</Button>} />
            ) : (
              <div className="stagger grid gap-4 md:grid-cols-3">
                {COLUNAS.map((col) => {
                  const doStatus = tasks.filter((t) => t.status === col.status);
                  return (
                    <Card key={col.status} className="relative overflow-hidden">
                      <span className={`absolute inset-x-0 top-0 h-1 ${col.bar}`} />
                      <CardHeader className="pb-3 pt-4">
                        <CardTitle className="flex items-center justify-between text-sm">
                          <span className="flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${col.bar}`} />{col.label}</span>
                          <Badge variant="secondary" className="tabular-nums">{doStatus.length}</Badge>
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="space-y-2">
                        {doStatus.length === 0 ? (
                          <p className="py-6 text-center text-sm text-muted-foreground">{col.hint}</p>
                        ) : (
                          doStatus.map((t) => (
                            <div key={t.id} className="rounded-lg border border-border/70 bg-card p-3 transition-colors duration-200 hover:border-border">
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <p className={`text-sm font-medium ${t.status === "done" ? "text-muted-foreground line-through" : "text-foreground"}`}>
                                    {t.title}
                                  </p>
                                  <div className="mt-1 flex flex-wrap items-center gap-2">
                                    {t.project_name && (
                                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                                        <FolderKanban className="h-3 w-3" />{t.project_name}
                                      </span>
                                    )}
                                    {t.due_at && (
                                      <span className={`flex items-center gap-1 text-xs ${isLate(t) ? "font-medium text-red-500" : "text-muted-foreground"}`}>
                                        <CalendarClock className="h-3 w-3" />{fmtDue(t.due_at)}{isLate(t) && " (atrasada)"}
                                      </span>
                                    )}
                                  </div>
                                </div>
                                <div className="flex shrink-0 gap-1">
                                  {t.status !== "done" && (
                                    <Button size="icon" variant="ghost" className="h-7 w-7" title="Concluir"
                                      onClick={() => complete.mutate(t.id)}>
                                      <Check className="h-4 w-4 text-green-600" />
                                    </Button>
                                  )}
                                  <Button size="icon" variant="ghost" className="h-7 w-7" title="Excluir"
                                    onClick={() => confirm({ title: "Excluir esta tarefa?", description: "Esta ação não pode ser desfeita.", onConfirm: () => remove.mutate(t.id) })}>
                                    <Trash2 className="h-4 w-4 text-destructive" />
                                  </Button>
                                </div>
                              </div>
                              {col.status !== "doing" && t.status === "pending" && (
                                <Button size="sm" variant="ghost" className="mt-1 h-6 px-2 text-xs"
                                  onClick={() => move.mutate({ id: t.id, status: "doing" })}>
                                  Começar
                                </Button>
                              )}
                            </div>
                          ))
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}

            {/* Projetos */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <FolderKanban className="h-4 w-4 text-primary" />Projetos
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (newProject.trim()) createProject.mutate(); }}>
                  <Input placeholder="Nome do projeto" value={newProject} onChange={(e) => setNewProject(e.target.value)} className="max-w-xs" />
                  <Button type="submit" variant="outline" disabled={!newProject.trim() || createProject.isPending}>
                    <Plus className="mr-2 h-4 w-4" />Criar
                  </Button>
                </form>
                {projects.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nenhum projeto ainda. Eles são opcionais — servem para agrupar tarefas.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {projects.map((p) => {
                      const shared = p.is_owner === false;
                      return (
                      <div key={p.id} className="flex items-center gap-2 rounded-lg border bg-card px-3 py-1.5">
                        <span className="text-sm font-medium text-foreground">{p.name}</span>
                        <Badge variant="secondary">{p.open_tasks ?? 0} abertas</Badge>
                        {shared ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-primary" title={`Compartilhado por ${p.owner_name || ""}`}>
                            {p.role === "editor" ? <Users className="h-3 w-3" /> : <Eye className="h-3 w-3" />} {p.owner_name || "compartilhado"}
                          </span>
                        ) : (
                          <>
                            <Button size="icon" variant="ghost" className="h-6 w-6" title="Compartilhar projeto" aria-label="Compartilhar projeto" onClick={() => setSharingProject(p)}>
                              <Share2 className="h-3 w-3 text-muted-foreground" />
                            </Button>
                            <Button size="icon" variant="ghost" className="h-6 w-6" title="Excluir projeto (as tarefas continuam)" onClick={() => confirm({ title: "Excluir este projeto?", description: "As tarefas continuam (apenas o projeto é removido).", onConfirm: () => api.deleteProject(p.id).then(invalidate).catch(fail) })}>
                              <Trash2 className="h-3 w-3 text-destructive" />
                            </Button>
                          </>
                        )}
                      </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
      {sharingProject && <ShareDialog resourceType="project" resourceId={sharingProject.id} resourceLabel={sharingProject.name} open onClose={() => setSharingProject(null)} />}
      {dialog}
    </AppShell>
  );
};

export default Tasks;
