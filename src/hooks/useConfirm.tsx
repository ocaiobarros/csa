// TM-016: confirmação reutilizável para ações destrutivas. Uso:
//   const { confirm, dialog } = useConfirm();
//   ...render {dialog} uma vez...
//   onClick={() => confirm({ title: "Excluir X?", description: "...", onConfirm: () => remove.mutate(id) })}
import { useState, useCallback } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

interface ConfirmOpts { title: string; description?: string; confirmLabel?: string; onConfirm: () => void; }

export function useConfirm() {
  const [state, setState] = useState<ConfirmOpts | null>(null);
  const confirm = useCallback((opts: ConfirmOpts) => setState(opts), []);
  const dialog = (
    <ConfirmDialog
      open={!!state}
      onOpenChange={(o) => { if (!o) setState(null); }}
      title={state?.title ?? ""}
      description={state?.description}
      confirmLabel={state?.confirmLabel ?? "Excluir"}
      onConfirm={() => { const s = state; setState(null); s?.onConfirm(); }}
    />
  );
  return { confirm, dialog };
}
