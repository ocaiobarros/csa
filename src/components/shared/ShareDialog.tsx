// Diálogo de compartilhamento granular (MF-012), reutilizável por qualquer recurso.
// O dono convida por e-mail (viewer/editor), altera papel e revoga. Só o dono abre.
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { api, type ShareRole } from "@/lib/api";
import { Loader2, Trash2, UserPlus, Users } from "lucide-react";

export function ShareDialog({ resourceType, resourceId, resourceLabel, open, onClose }: {
  resourceType: string; resourceId: string; resourceLabel: string; open: boolean; onClose: () => void;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<ShareRole>("viewer");
  const key = ["shares", resourceType, resourceId];

  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => api.listShareMembers(resourceType, resourceId), enabled: open });
  const invalidate = () => void qc.invalidateQueries({ queryKey: key });
  const fail = (e: unknown) => toast({ variant: "destructive", title: "Não consegui", description: e instanceof Error ? e.message : "Tente de novo." });

  const share = useMutation({
    mutationFn: () => api.shareResource({ resource_type: resourceType, resource_id: resourceId, email: email.trim(), role }),
    onSuccess: () => { setEmail(""); invalidate(); toast({ title: "Compartilhado", description: "A pessoa já pode acessar." }); },
    onError: fail,
  });
  const changeRole = useMutation({ mutationFn: (v: { id: string; role: ShareRole }) => api.updateShareRole(v.id, v.role), onSuccess: invalidate, onError: fail });
  const revoke = useMutation({ mutationFn: (id: string) => api.revokeShare(id), onSuccess: () => { invalidate(); toast({ title: "Acesso revogado" }); }, onError: fail });

  const members = data?.members ?? [];

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Users className="h-5 w-5 text-primary" /> Compartilhar</DialogTitle>
          <DialogDescription className="truncate">“{resourceLabel}” — convide por e-mail como visualizador ou editor.</DialogDescription>
        </DialogHeader>

        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (email.trim()) share.mutate(); }}>
          <Input type="email" placeholder="e-mail da pessoa" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="E-mail para compartilhar" />
          <Select value={role} onValueChange={(v) => setRole(v as ShareRole)}>
            <SelectTrigger className="w-32 shrink-0" aria-label="Papel"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="viewer">Visualizador</SelectItem>
              <SelectItem value="editor">Editor</SelectItem>
            </SelectContent>
          </Select>
          <Button type="submit" size="icon" className="shrink-0" disabled={!email.trim() || share.isPending} aria-label="Compartilhar">
            {share.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
          </Button>
        </form>

        <div className="mt-1 space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Com acesso</p>
          {isLoading ? (
            <p className="py-2 text-sm text-muted-foreground">Carregando…</p>
          ) : members.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">Ninguém ainda. Compartilhe acima.</p>
          ) : members.map((m) => (
            <div key={m.id} className="flex items-center justify-between gap-2 rounded-lg border border-border/70 p-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{m.full_name || m.email}</p>
                {m.full_name && <p className="truncate text-xs text-muted-foreground">{m.email}</p>}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Select value={m.role} onValueChange={(v) => changeRole.mutate({ id: m.id, role: v as ShareRole })}>
                  <SelectTrigger className="h-8 w-28 text-xs" aria-label={`Papel de ${m.email}`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="viewer">Visualizador</SelectItem>
                    <SelectItem value="editor">Editor</SelectItem>
                  </SelectContent>
                </Select>
                <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-destructive" onClick={() => revoke.mutate(m.id)} aria-label={`Revogar acesso de ${m.email}`}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
