import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../ui/dropdown-menu";
import { Input } from "../../../ui/input";
import type { ScreenPoint } from "./graph-nodes";

/**
 * Filling a slot, as one menu at the gesture: what is already declared and fits,
 * then what could be created to fit.
 *
 * The `+` beside a socket and a drag let go in empty space used to open a
 * create-only dialog, so the commoner request — point at the resource I already
 * have — had no words in it, and an imported instance had none at all once it
 * stopped being a box to drop onto. Both gestures open this instead, and both
 * open it where they were made.
 *
 * **Anchored to a POINT, not to a control**, which is what lets one menu serve
 * both: a drag ends wherever the reader let go, and there is no element there to
 * hang a trigger on. So the trigger is an empty box fixed at that point — a
 * whole menu per gesture would otherwise mean one mounted per row on the canvas,
 * and a second implementation for the drop.
 *
 * Opened rather than openable: it exists only while a gesture is in flight, so a
 * trigger the reader has to click again would be a second click for the click
 * they just made. Dismissing it without choosing is a cancel.
 */
export interface WireMenuProps {
  /** Where it opens, in viewport coordinates — the menu is portalled to the
   *  document, so a canvas coordinate would drift with the pan and zoom it knows
   *  nothing about. */
  at: ScreenPoint;
  /** Names already declared that this site accepts, as a reference to each would
   *  be WRITTEN — alias-qualified where it crosses an import boundary. */
  candidates: string[];
  /** Kinds one could be created as, as the author would write them. */
  createKinds: string[];
  /** Of those, the kinds the site takes as a declaration written in it. With
   *  any, "Create new inline" is offered beside the named one. */
  inlineKinds?: string[];
  /** What the list of existing names is headed. */
  heading?: string;
  /** What an empty menu says. */
  emptyText?: string;
  onPick: (reference: string) => void;
  /** Opens the create dialog for this site: named and linked, or written inline. */
  onCreateNew?: (inline: boolean) => void;
  /** Ways to add an entry with no resource in it yet, as the engine states them:
   *  "Empty", then one per shape the list's grammar allows. */
  newEntries?: string[];
  /** What the shapes beyond "Empty" are headed. */
  newEntriesHeading?: string;
  onAddEntry?: (index: number) => void;
  /** Opens a module search, offered while nothing fits. */
  onFind?: () => void;
  onCancel: () => void;
}

/** A menu this long is worth a filter. */
const SEARCH_FROM = 8;

export function WireMenu({
  at,
  candidates,
  createKinds,
  inlineKinds = [],
  heading = "Link",
  emptyText = "Nothing declared fits this slot, and no imported kind can fill it.",
  onPick,
  onCreateNew,
  newEntries = [],
  newEntriesHeading = "Other shapes",
  onAddEntry,
  onFind,
  onCancel,
}: WireMenuProps) {
  const empty = candidates.length === 0 && createKinds.length === 0;
  const blank = newEntries.indexOf("Empty");
  const shapes = newEntries.flatMap((label, index) => (index === blank ? [] : [{ label, index }]));
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  // Choosing hands the site on to the create dialog; the menu closing after it is no cancel.
  const handedOn = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const searchable = candidates.length + shapes.length >= SEARCH_FROM;
  const needle = searchable ? query.trim().toLowerCase() : "";
  // The filter takes the keyboard when there is one, so typing starts it; after the menu has taken its own focus.
  useEffect(() => {
    if (!searchable) return;
    const timer = setTimeout(() => search.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [searchable]);
  const matches = (text: string) => needle === "" || text.toLowerCase().includes(needle);

  const shownCandidates = candidates.filter(matches);
  const shownShapes = shapes.filter(({ label }) => matches(label));
  const creates = createKinds.length > 0 && !!onCreateNew;
  // What Enter picks: the first thing the filter leaves, in the order they are drawn.
  const first: (() => void) | undefined =
    shownCandidates.length > 0
      ? () => onPick(shownCandidates[0]!)
      : shownShapes.length > 0 && onAddEntry
        ? () => onAddEntry(shownShapes[0]!.index)
        : undefined;
  const nothingMatches = needle !== "" && !first;
  /** The scrolling part holds something: no rule under the pinned items otherwise. */
  const hasBelow =
    empty || nothingMatches || shownCandidates.length > 0 || (shownShapes.length > 0 && !!onAddEntry);

  return (
    <DropdownMenu
      open
      onOpenChange={(next) => {
        if (!next && !handedOn.current) onCancel();
      }}
    >
      <DropdownMenuTrigger
        aria-hidden
        tabIndex={-1}
        className="fixed size-0"
        style={{ left: at.x, top: at.y }}
      />
      <DropdownMenuContent
        align="start"
        className="flex max-h-[min(36rem,70vh)] w-80 flex-col overflow-hidden p-0"
      >
        {/* What stays in view while the rest scrolls. */}
        <div
          className={`shrink-0 p-1 ${hasBelow ? "border-b border-zinc-100 dark:border-zinc-800" : ""}`}>
          {searchable && (
            <Input
              ref={search}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter…"
              aria-label="Filter the choices"
              className="mb-1 h-7 text-xs"
              // The menu reads typed characters as a jump to an item; this field keeps them.
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  first?.();
                } else if (event.key === "ArrowDown") {
                  event.preventDefault();
                  list.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
                } else if (event.key !== "Escape" && event.key !== "Tab") {
                  event.stopPropagation();
                }
              }}
            />
          )}
          {blank >= 0 && onAddEntry && (
            <DropdownMenuItem onSelect={() => onAddEntry(blank)}>Empty</DropdownMenuItem>
          )}
          {creates && (
            <DropdownMenuItem onSelect={() => {
              handedOn.current = true;
              onCreateNew!(false);
            }}>
              Create new and link it…
            </DropdownMenuItem>
          )}
          {creates && inlineKinds.length > 0 && (
            <DropdownMenuItem onSelect={() => {
              handedOn.current = true;
              onCreateNew!(true);
            }}>
              Create new inline…
            </DropdownMenuItem>
          )}
        </div>
        {hasBelow && (
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-1">
          {/* Said rather than shown as an empty list: a menu with nothing in it
              reads as a menu that failed to load. */}
          {empty && (
            <DropdownMenuLabel className="font-normal text-zinc-400">{emptyText}</DropdownMenuLabel>
          )}
          {empty && onFind && (
            <DropdownMenuItem onSelect={onFind}>
              <Search className="size-3.5" />
              Find a module…
            </DropdownMenuItem>
          )}
          {nothingMatches && (
            <DropdownMenuLabel className="font-normal text-zinc-400">Nothing matches.</DropdownMenuLabel>
          )}
          {shownCandidates.length > 0 && <DropdownMenuLabel>{heading}</DropdownMenuLabel>}
          {shownCandidates.map((reference) => (
            <DropdownMenuItem key={reference} onSelect={() => onPick(reference)}>
              {reference}
            </DropdownMenuItem>
          ))}
          {shownShapes.length > 0 && onAddEntry && (
            <>
              {shownCandidates.length > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel>{newEntriesHeading}</DropdownMenuLabel>
              {shownShapes.map(({ label, index }) => (
                <DropdownMenuItem key={`${label}-${index}`} onSelect={() => onAddEntry(index)}>
                  {label}
                </DropdownMenuItem>
              ))}
            </>
          )}
        </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
