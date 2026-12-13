import { parseVersionedRef, withRefVersion } from "@telorun/analyzer";
import {
  describeReason,
  selectCompatibleVersion,
  type IncompatibilityReason,
  type ModuleVersionLookup,
  type VersionCompatibilityCheck,
} from "@telorun/ide-support";
import { useEffect, useId, useRef, useState } from "react";
import { Box, Check, FolderOpen, Loader2, Search, TriangleAlert } from "lucide-react";
import { type ImportableLibrary, toPascalCase } from "../loader";
import { type CheckoutFiles, checkoutLibraryName } from "../loader/checkout-files";
import {
  type HubModuleHit,
  hubHitTitle,
  hubLocalPath,
  importSourceForHit,
  foldChips,
  matchChips,
  searchHubModules,
} from "../hub-search";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";

interface AddImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the search holds when the dialog opens. */
  initialQuery?: string;
  /** Hub base URL (from settings); the client resolves the public default. */
  hubUrl: string | undefined;
  /** Workspace-local libraries the active module can import directly. */
  libraries: ImportableLibrary[];
  /** Aliases already bound in the active module — an add must not reuse one
   *  (a duplicate alias would silently repoint the existing import). */
  existingAliases: string[];
  /** Version enumeration, shared with the rest of the Imports view so one
   *  module is looked up once however many affordances ask about it. */
  listVersions: ModuleVersionLookup;
  /** Whether this telo can host a given version — shared with the rest of the
   *  Imports view so its per-version answers are asked once. An import added at
   *  a version this runtime cannot load is a manifest that fails at the load
   *  gate seconds later, so the choice is made here rather than discovered
   *  there. */
  isCompatible: VersionCompatibilityCheck;
  /** Adds the import — resolves once persisted, rejects with a surfaced message. */
  onSubmit: (source: string, alias: string) => Promise<void>;
  /** The checkout a development build reads, where a hit the hub indexed from
   *  its own disk is found again. */
  checkout?: CheckoutFiles;
}

/** What the dialog resolved the selected candidate's version to.
 *
 *  `downgraded` — the newest published version needs a newer telo, so an older
 *  one is offered instead. `none` — nothing published runs here; the newest is
 *  still offered, because refusing to add anything would leave the author with
 *  no way to express the dependency at all, and the load gate reports it
 *  loudly. Either way the dialog says so before the click. */
type VersionResolution =
  | { status: "checking" }
  | { status: "ok" }
  | { status: "downgraded"; version: string; held: string; reason: IncompatibilityReason }
  | { status: "none"; held: string; reason: IncompatibilityReason }
  | { status: "unavailable"; reason: string };

/** Suggests an unused alias by suffixing `2`, `3`, … when `base` is taken. */
function dedupeAlias(base: string, used: string[]): string {
  if (!used.includes(base)) return base;
  let i = 2;
  while (used.includes(`${base}${i}`)) i++;
  return `${base}${i}`;
}

/** A selectable import target — either a workspace library or a hub hit,
 *  normalized to the source string and a suggested alias. */
interface Candidate {
  /** Stable identity of the offered module, independent of which version the
   *  dialog settles on. Selection is tracked by this, not by `source`, which
   *  moves when the version check re-points the candidate at an older
   *  release — comparing sources there would silently drop the highlight off
   *  the row the user just clicked. */
  key: string;
  source: string;
  alias: string;
  label: string;
  /** A hit the hub indexed from its own disk: the library's declared name,
   *  which the checkout must hold at `source`. */
  local?: { name: string | undefined };
}

function deriveAlias(ref: string): string {
  const tail =
    ref
      .split("/")
      .pop()
      ?.split("@")[0]
      ?.replace(/\.ya?ml$/, "") ?? "";
  return toPascalCase(tail) || "";
}

function candidateForLibrary(lib: ImportableLibrary): Candidate {
  return { key: lib.source, source: lib.source, alias: lib.alias, label: lib.name };
}

function candidateForHit(hit: HubModuleHit, checkout: CheckoutFiles | undefined): Candidate {
  const candidate = {
    key: hit.module.ref,
    source: importSourceForHit(hit),
    alias: deriveAlias(hit.module.ref),
    label: hubHitTitle(hit),
  };
  const localPath = hubLocalPath(hit);
  if (localPath === undefined) return candidate;
  return {
    ...candidate,
    source: checkout ? `${checkout.root === "/" ? "" : checkout.root}/${localPath}` : hit.module.ref,
    local: { name: hit.module.name || undefined },
  };
}

export function AddImportDialog({
  open,
  onOpenChange,
  initialQuery,
  hubUrl,
  libraries,
  existingAliases,
  listVersions,
  isCompatible,
  onSubmit,
  checkout,
}: AddImportDialogProps) {
  const searchId = useId();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<HubModuleHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [alias, setAlias] = useState("");
  const [aliasEdited, setAliasEdited] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolution, setResolution] = useState<VersionResolution>({ status: "ok" });
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Only the newest selection may paint its resolution — selecting a second
  // candidate while the first is still resolving must not adopt its answer.
  const resolveId = useRef(0);

  useEffect(() => {
    if (open && initialQuery) setQuery(initialQuery);
  }, [open, initialQuery]);

  // Debounced hub search; a fresh keystroke aborts the in-flight request so a
  // slow earlier response can't overwrite a newer one.
  useEffect(() => {
    if (!open) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = query.trim();
    if (!q) {
      setHits([]);
      setSearching(false);
      setSearchError(null);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    setSearchError(null);
    debounceRef.current = setTimeout(() => {
      searchHubModules(hubUrl, q, controller.signal)
        .then((results) => {
          setHits(results);
          setSearchError(null);
        })
        .catch((err) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          setHits([]);
          setSearchError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (!controller.signal.aborted) setSearching(false);
        });
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      controller.abort();
    };
  }, [open, query, hubUrl]);

  function reset() {
    setQuery("");
    setHits([]);
    setSelected(null);
    setAlias("");
    setAliasEdited(false);
    setError(null);
    setResolution({ status: "ok" });
    setSearchError(null);
    setSubmitting(false);
    setSearching(false);
  }

  function handleOpenChange(next: boolean) {
    if (!next) reset();
    onOpenChange(next);
  }

  function select(candidate: Candidate) {
    setSelected(candidate);
    setError(null);
    // Suggest an alias that doesn't collide with an existing import, so the
    // default never silently clobbers one (e.g. a second `Console` → `Console2`).
    if (!aliasEdited) setAlias(dedupeAlias(candidate.alias, existingAliases));
    void (candidate.local ? resolveLocal(candidate, candidate.local.name) : resolveVersion(candidate));
  }

  /** A hit the hub read off its own disk is importable only as the same library
   *  found at that path in this build's checkout. */
  async function resolveLocal(candidate: Candidate, name: string | undefined) {
    const id = ++resolveId.current;
    if (!checkout) {
      setResolution({
        status: "unavailable",
        reason:
          "The hub read this module from files on its own disk. Only a development build of Studio served from the same checkout can import it.",
      });
      return;
    }
    setResolution({ status: "checking" });
    try {
      const found = await checkoutLibraryName(checkout, candidate.source);
      if (resolveId.current !== id) return;
      setResolution(
        found !== undefined && (name === undefined || found === name)
          ? { status: "ok" }
          : {
              status: "unavailable",
              reason: `No library${name ? ` named ${name}` : ""} at ${candidate.source} in the checkout this Studio is served from.`,
            },
      );
    } catch (err) {
      if (resolveId.current !== id) return;
      setResolution({ status: "unavailable", reason: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Re-points a versioned candidate at the newest version this telo can host.
   *  A workspace library (a path, no version) resolves to itself. */
  async function resolveVersion(candidate: Candidate) {
    const id = ++resolveId.current;
    const ref = parseVersionedRef(candidate.source);
    if (!ref) {
      setResolution({ status: "ok" });
      return;
    }
    setResolution({ status: "checking" });
    try {
      const versions = await listVersions(ref.baseRef);
      const { best, heldBack } = await selectCompatibleVersion(
        ref.baseRef,
        versions,
        null,
        isCompatible,
      );
      if (resolveId.current !== id) return;
      if (!best) {
        // Nothing published runs here. The newest is still what gets added —
        // refusing outright would leave the author unable to express the
        // dependency at all — but the dialog says so before the click.
        setResolution(
          heldBack
            ? { status: "none", held: heldBack.version, reason: heldBack.reason }
            : { status: "ok" },
        );
        return;
      }
      setSelected({ ...candidate, source: withRefVersion(candidate.source, best.version) });
      setResolution(
        heldBack
          ? {
              status: "downgraded",
              version: best.version,
              held: heldBack.version,
              reason: heldBack.reason,
            }
          : { status: "ok" },
      );
    } catch {
      // An unreachable hub must not block adding an import: the candidate keeps
      // the version the search reported, and the load gate still checks it.
      if (resolveId.current === id) setResolution({ status: "ok" });
    }
  }

  async function submit() {
    if (!selected) return;
    const a = alias.trim();
    if (!a) return;
    if (existingAliases.includes(a)) {
      setError(
        `Alias "${a}" is already used in this module — pick another (e.g. ${dedupeAlias(a, existingAliases)}).`,
      );
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(selected.source, a);
      handleOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  const q = query.trim();
  const localMatches = q
    ? libraries.filter(
        (lib) =>
          lib.name.toLowerCase().includes(q.toLowerCase()) ||
          lib.source.toLowerCase().includes(q.toLowerCase()),
      )
    : libraries;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-140">
        <DialogHeader>
          <DialogTitle>Add import</DialogTitle>
          <DialogDescription>Search the hub or this workspace for a module to import.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-400" />
            <label htmlFor={searchId} className="sr-only">
              Search modules
            </label>
            <Input
              id={searchId}
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search the hub, or filter workspace libraries…"
              className="pl-8"
            />
          </div>

          <div className="flex max-h-72 flex-col gap-1.5 overflow-y-auto">
            {localMatches.length > 0 && (
              <>
                <div className="flex items-center gap-1.5 px-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                  <FolderOpen className="size-3" /> This workspace
                </div>
                {localMatches.map((lib) => {
                  const active = selected?.key === lib.source;
                  return (
                    <button
                      key={lib.filePath}
                      type="button"
                      aria-pressed={active}
                      onClick={() => select(candidateForLibrary(lib))}
                      className={cardCls(active)}
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-800 dark:text-zinc-200">
                          {lib.name}
                        </span>
                        <span className="shrink-0 text-xs text-zinc-400">{lib.source}</span>
                        {active && (
                          <Check aria-hidden className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </>
            )}

            {q !== "" && (localMatches.length > 0 || hits.length > 0) && (
              <div className="px-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 dark:text-zinc-500">
                Hub
              </div>
            )}
            {searching && (
              <div className="flex items-center gap-2 px-1 py-2 text-xs text-zinc-500">
                <Loader2 className="size-3.5 animate-spin" /> Searching…
              </div>
            )}
            {!searching && searchError && (
              <div className="rounded border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-400">
                {searchError}
              </div>
            )}
            {!searching && !searchError && q !== "" && hits.length === 0 && localMatches.length === 0 && (
              <div className="px-1 py-2 text-xs text-zinc-500">No modules found.</div>
            )}
            {!searching && q === "" && (
              <div className="px-1 py-2 text-xs text-zinc-500">
                Type to search the telo hub for modules to import.
              </div>
            )}
            {hits.map((hit) => {
              const candidate = candidateForHit(hit, checkout);
              const chips = matchChips(hit);
              const folded = foldChips(chips);
              const active = selected?.key === candidate.key;
              return (
                <button
                  key={hit.module.ref}
                  type="button"
                  aria-pressed={active}
                  onClick={() => select(candidate)}
                  className={cardCls(active)}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-800 dark:text-zinc-200">
                      {hubHitTitle(hit)}
                    </span>
                    {active && (
                      <Check aria-hidden className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    )}
                  </span>
                  <span className="truncate text-xs text-zinc-400">
                    {hit.module.ref} · {hit.module.version}
                  </span>
                  {hit.module.description && (
                    <span className="line-clamp-2 text-xs text-zinc-500 dark:text-zinc-400">
                      {hit.module.description}
                    </span>
                  )}
                  {(hit.module.categories?.length ?? 0) > 0 && (
                    <span className="flex flex-wrap gap-1">
                      {hit.module.categories!.map((category) => (
                        <span
                          key={category.slug}
                          className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
                        >
                          {category.label}
                        </span>
                      ))}
                    </span>
                  )}
                  {chips.length > 0 && (
                    <span className="flex flex-wrap gap-1">
                      {folded.shown.map((chip) => (
                        <span
                          key={`${chip.instance}:${chip.name}`}
                          data-tooltip={chip.instance ? "Ready-made instance" : undefined}
                          className={
                            chip.instance
                              ? "inline-flex items-center gap-1 rounded border border-dashed border-zinc-300 px-1.5 py-0.5 text-[10px] italic text-zinc-400 dark:border-zinc-600 dark:text-zinc-500"
                              : "rounded bg-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:bg-zinc-700 dark:text-zinc-300"
                          }
                        >
                          {chip.instance && <Box className="size-2.5" />}
                          {chip.name}
                        </span>
                      ))}
                      {folded.hidden.length > 0 && (
                        <span
                          data-tooltip={folded.hidden.map((chip) => chip.name).join(", ")}
                          className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 dark:text-zinc-500"
                        >
                          +{folded.hidden.length} more
                        </span>
                      )}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {selected && (
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-zinc-600 dark:text-zinc-400">Alias</label>
              <Input
                value={alias}
                onChange={(e) => {
                  setAlias(e.target.value);
                  setAliasEdited(true);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submit();
                }}
                placeholder="Alias"
              />
            </div>
          )}

          {selected && resolution.status === "downgraded" && (
            <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span>
                Adding {resolution.version} — {resolution.held} is newer but{" "}
                {describeReason(resolution.reason)}.
              </span>
            </p>
          )}

          {selected && resolution.status === "none" && (
            <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span>
                No published version runs on this telo ({resolution.held} is the newest and{" "}
                {describeReason(resolution.reason)}). Adding it anyway will not load until telo is
                updated.
              </span>
            </p>
          )}

          {selected && resolution.status === "unavailable" && (
            <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span>{resolution.reason}</span>
            </p>
          )}

          {error && <p className="text-xs text-red-500 dark:text-red-400">{error}</p>}

          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={() => void submit()}
              // Held while the version resolves: clicking early would write the
              // version the search reported rather than the one that runs here.
              disabled={
                !selected ||
                !alias.trim() ||
                submitting ||
                resolution.status === "checking" ||
                resolution.status === "unavailable"
              }
            >
              {submitting ? "Adding…" : resolution.status === "checking" ? "Checking…" : "Add import"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function cardCls(active: boolean): string {
  return `flex flex-col gap-1 rounded border px-3 py-2 text-left transition-colors ${
    active
      ? "border-zinc-500 bg-zinc-100 dark:border-zinc-400 dark:bg-zinc-800"
      : "border-zinc-200 bg-zinc-50 hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-600 dark:hover:bg-zinc-800"
  }`;
}
