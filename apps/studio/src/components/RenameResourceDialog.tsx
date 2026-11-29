import { checkName } from "@telorun/analyzer";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { nameViolationMessage } from "./name-violation-message";

interface RenameResourceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  /** A `Telo.Type` instance names a shape; everything else names a value. */
  level: "type" | "value";
  /** Names already declared in the module. */
  taken: string[];
  /** Renames through the engine; answers the reason it was refused, null once done. */
  onRename: (newName: string) => Promise<string | null>;
}

/**
 * Names a resource anew. The name is held to the analyzer's own rule — the one
 * the create and extract dialogs use — and the engine then renames every
 * reference with it; its refusal is shown here in its own words.
 */
export function RenameResourceDialog({
  open,
  onOpenChange,
  name,
  level,
  taken,
  onRename,
}: RenameResourceDialogProps) {
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Enter reaches submit before the disabled button is drawn.
  const busyRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    setDraft(name);
    setError(null);
  }, [open, name]);

  async function submit() {
    if (busyRef.current) return;
    const next = draft.trim();
    if (next === name) {
      onOpenChange(false);
      return;
    }
    const violation = checkName(next, level, "resource");
    if (violation) {
      setError(nameViolationMessage(violation, level));
      return;
    }
    if (taken.includes(next)) {
      setError(`'${next}' is already declared in this module.`);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const refusal = await onRename(next);
      if (refusal) setError(refusal);
      else onOpenChange(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rename {name}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <DialogDescription className="text-xs">
            Every reference to it in the module follows the new name.
          </DialogDescription>
          <input
            autoFocus
            aria-label="New name"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
            }}
            className="rounded border border-zinc-300 bg-white px-2 py-1 text-sm outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
          {error && <span className="text-xs text-red-500">{error}</span>}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={busy}>
            Rename
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
