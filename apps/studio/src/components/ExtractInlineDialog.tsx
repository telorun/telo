import { checkName } from "@telorun/analyzer";
import { useEffect, useMemo, useState } from "react";
import { suggestedResourceName } from "../resource-naming";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { nameViolationMessage } from "./name-violation-message";

interface ExtractInlineDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The inline resource's kind — what the extracted document declares. */
  kind: string;
  /** The kind's capability: a `Telo.Type` instance is named at type level. */
  capability?: string;
  /** Names already declared in the module, which the new one may not collide
   *  with — a duplicate would make both unreachable by reference. */
  taken: string[];
  /** What else the extraction does — the site it also fills, said in a sentence. */
  also?: string;
  onExtract: (name: string) => void;
}

/**
 * Names the resource an inline declaration becomes.
 *
 * Asked rather than generated: the name is how every reference reads, and a
 * generated `crudResource2` says nothing. The name is checked with the analyzer's own rule, so a name this dialog accepts is one
 * `telo check` accepts — a second spelling of that rule here would drift.
 */
export function ExtractInlineDialog({
  open,
  onOpenChange,
  kind,
  capability,
  taken,
  also,
  onExtract,
}: ExtractInlineDialogProps) {
  const level = capability === "Telo.Type" ? "type" : "value";
  const suggestion = useMemo(() => suggestedResourceName(kind, capability, taken), [kind, capability, taken]);
  const [name, setName] = useState(suggestion);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(suggestion);
    setError(null);
  }, [open, suggestion]);

  function submit() {
    const trimmed = name.trim();
    const violation = checkName(trimmed, level, "resource");
    if (violation) {
      setError(nameViolationMessage(violation, level));
      return;
    }
    if (taken.includes(trimmed)) {
      setError(`'${trimmed}' is already declared in this module.`);
      return;
    }
    onExtract(trimmed);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Extract {kind} to a resource</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <DialogDescription className="text-xs">
            The declaration moves to its own document and the slot becomes a reference to it.
            {also ? ` ${also}` : ""}
          </DialogDescription>
          <input
            autoFocus
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
            className="rounded border border-zinc-300 bg-white px-2 py-1 text-sm outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
          {error && <span className="text-xs text-red-500">{error}</span>}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit}>Extract</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
