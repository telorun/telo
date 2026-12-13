import { checkName } from "@telorun/analyzer";
import { useMemo, useState } from "react";
import type { AvailableKind } from "../model";
import { suggestedResourceName } from "../resource-naming";
import { ArrowLeft, Plus, Search } from "lucide-react";
import { categoryLabels, filterByCategory, groupKinds, searchKinds } from "./kind-picker-groups";
import { nameViolationMessage } from "./name-violation-message";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";

interface CreateResourceModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kinds: AvailableKind[];
  /** Names already declared in the module, so the suggested name is free. */
  takenNames?: string[];
  onCreate: (kind: string, name: string, fields: Record<string, unknown>) => void;
  /** The resource is written where it is used and has no name: picking a kind creates it. */
  inline?: boolean;
  /** Opens the add-import dialog — offered where no kind is available yet, and
   *  absent where an import cannot be added. */
  onAddImport?: () => void;
}

/** The chip for the kinds the platform provides, which declare no category of their own. */
const BUILTIN_CHIP = "\u0000builtin";

function capabilityLabel(capability: string): string {
  return capability.replace("Telo.", "");
}

/** The dialog's content exists only while it is open (and closing), so the
 *  editor re-rendering with it closed builds none of its kind list. Closed any
 *  way, Create included, it opens again on the kind list. */
export function CreateResourceModal({ open, onOpenChange, ...content }: CreateResourceModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-110">
        <CreateResourceContent {...content} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function CreateResourceContent({
  kinds,
  takenNames = [],
  onCreate,
  onAddImport,
  inline = false,
  onClose,
}: Omit<CreateResourceModalProps, "open" | "onOpenChange"> & { onClose: () => void }) {
  const [selectedKind, setSelectedKind] = useState<AvailableKind | null>(null);
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);

  const categories = useMemo(() => categoryLabels(kinds), [kinds]);
  const hasBuiltin = useMemo(() => kinds.some((kind) => kind.builtin), [kinds]);
  const groups = useMemo(
    () =>
      groupKinds(
        searchKinds(
          category === BUILTIN_CHIP ? kinds.filter((kind) => kind.builtin) : filterByCategory(kinds, category),
          query,
        ),
      ),
    [kinds, category, query],
  );

  function handleSelectKind(kind: AvailableKind) {
    if (inline) {
      onCreate(kind.fullKind, "", {});
      return;
    }
    setSelectedKind(kind);
    setName(suggestedResourceName(kind.fullKind, kind.capability, takenNames));
    setNameError(null);
  }

  function handleSubmit() {
    if (!selectedKind) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameError("Name is required");
      return;
    }
    // Case encodes what the name DENOTES: a `Telo.Type` instance names a
    // shape, everything else names a value. The analyzer's own rule decides —
    // the same one the extraction dialog and `telo check` use — so this dialog
    // cannot accept a name the checker then complains about.
    const level = selectedKind.capability === "Telo.Type" ? "type" : "value";
    const violation = checkName(trimmedName, level, "resource");
    if (violation) {
      setNameError(nameViolationMessage(violation, level));
      return;
    }

    onCreate(selectedKind.fullKind, trimmedName, {});
  }

  const handleClose = onClose;

  const inputCls =
    "w-full rounded border border-zinc-300 bg-white px-3 py-1 text-sm outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-400";

  return (
    <>
        <DialogHeader>
          <div className="flex items-center gap-2">
            {selectedKind && (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Back to kinds"
                onClick={() => setSelectedKind(null)}
              >
                <ArrowLeft />
              </Button>
            )}
            <DialogTitle>
              {selectedKind ? `New ${selectedKind.fullKind}` : inline ? "Create inline" : "Create Resource"}
            </DialogTitle>
          </div>
          <DialogDescription>
            {selectedKind
              ? "Name it, then create it."
              : inline
                ? "Pick a kind to write here."
                : "Pick a kind of resource, then name it."}
          </DialogDescription>
        </DialogHeader>

        <div>
          {!selectedKind ? (
            // Step 1: Kind picker
            <div className="flex flex-col gap-3">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-zinc-400" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search kinds"
                  aria-label="Search kinds"
                  className="w-full rounded border border-zinc-300 bg-white py-1 pr-3 pl-8 text-sm outline-none focus:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:focus:border-zinc-400"
                />
              </div>
              {(categories.length > 1 || hasBuiltin) && (
                <div className="flex flex-wrap gap-1">
                  <Button
                    variant={category === null ? "secondary" : "ghost"}
                    size="xs"
                    onClick={() => setCategory(null)}
                  >
                    All
                  </Button>
                  {categories.map((slug) => (
                    <Button
                      key={slug}
                      variant={category === slug ? "secondary" : "ghost"}
                      size="xs"
                      onClick={() => setCategory(slug)}
                    >
                      {slug}
                    </Button>
                  ))}
                  {hasBuiltin && (
                    <Button
                      variant={category === BUILTIN_CHIP ? "secondary" : "ghost"}
                      size="xs"
                      onClick={() => setCategory(BUILTIN_CHIP)}
                    >
                      Built-in
                    </Button>
                  )}
                </div>
              )}

              {onAddImport && kinds.every((kind) => kind.builtin) && (
                <div className="flex items-center justify-between gap-2 rounded border border-dashed border-zinc-300 px-3 py-2 dark:border-zinc-700">
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Import a module — an HTTP server, a database, a queue… — for more kinds.
                  </p>
                  <Button
                    size="sm"
                    onClick={() => {
                      handleClose();
                      onAddImport();
                    }}
                  >
                    <Plus />
                    Add import
                  </Button>
                </div>
              )}

              {groups.length === 0 ? (
                <p className="text-xs text-zinc-400 dark:text-zinc-600">
                  No kinds match.
                </p>
              ) : (
                <div className="flex max-h-96 flex-col gap-3 overflow-y-auto">
                  {groups.map((group) => (
                    <div key={group.alias} className="flex flex-col gap-1">
                      <span className="px-0.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                        {group.alias}
                      </span>
                      {group.kinds.map((kind) => (
                        <button
                          key={kind.fullKind}
                          onClick={() => handleSelectKind(kind)}
                          className="flex items-start justify-between gap-3 rounded border border-zinc-100 bg-zinc-50 px-3 py-2 text-left hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-600 dark:hover:bg-zinc-800"
                        >
                          <span className="min-w-0">
                            <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-200">
                              {kind.fullKind}
                            </span>
                            {kind.description && (
                              <span className="mt-0.5 line-clamp-2 block text-xs text-zinc-500 dark:text-zinc-400">
                                {kind.description}
                              </span>
                            )}
                          </span>
                          {kind.capability && (
                            <span className="shrink-0 rounded bg-zinc-200 px-1.5 py-0.5 text-xs text-zinc-500 dark:bg-zinc-700 dark:text-zinc-400">
                              {capabilityLabel(kind.capability)}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            // Step 2: Resource name
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">Name</label>
                <input
                  autoFocus
                  onFocus={(e) => e.currentTarget.select()}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setNameError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSubmit();
                  }}
                  placeholder={suggestedResourceName(selectedKind.fullKind, selectedKind.capability, takenNames)}
                  className={inputCls}
                />
                {/* Answered at the field it is about: a rejected name is a fact
                    about this input, and a message further down the dialog reads
                    as being about the form. Replaces the convention hint rather
                    than stacking under it — both say what the name must be. */}
                {nameError ? (
                  <p className="text-xs text-red-500 dark:text-red-400">{nameError}</p>
                ) : (
                  <p className="text-xs text-zinc-400 dark:text-zinc-500">
                    {selectedKind.capability === "Telo.Type"
                      ? "Start with a capital letter — like WeatherApi."
                      : "Start with a lowercase letter — like httpServer."}
                  </p>
                )}
              </div>

              <p className="text-xs text-zinc-400 dark:text-zinc-500">
                The empty resource will be created first, then you can edit all fields in the right
                panel.
              </p>

              <div className="flex justify-end gap-2 pt-1">
                <Button variant="ghost" size="sm" onClick={handleClose}>
                  Cancel
                </Button>
                <Button size="sm" onClick={handleSubmit} disabled={!name.trim()}>
                  Create
                </Button>
              </div>
            </div>
          )}
        </div>
    </>
  );
}
