import { makeTaggedSentinel, normalizeIncludePath } from "@telorun/templating";
import { Check, ChevronDown } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { CelEvalMode } from "./cel-utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { CelExpressionEditor } from "./cel-expression-editor";
import { useControlAttributes, useControlName } from "./field-naming";
import {
  evalModeWords,
  holdsCel,
  plainFromTagSource,
  tagOf,
  tagSourceFromPlain,
  tagSourceOf,
  type ValueTagOption,
} from "./value-tag";
import type { CelFieldTarget } from "./types";
import type { UnionShapes } from "./union-field";

/** The untagged option. Not an engine, so it carries no entry in the authoring
 *  table — but it is always a choice, and the picker has to name it. */
const PLAIN = "plain";

/** What a field's picker remembers across tags, so a switch is reversible: each
 *  tag's own draft, and the untagged value. */
export interface TagMemory {
  drafts: Map<string, string>;
  plain: unknown;
}

export function newTagMemory(value: unknown): TagMemory {
  return { drafts: new Map(), plain: tagOf(value) ? undefined : value };
}

/** The control whose editor takes focus when it appears: one whose tag was chosen
 *  on a picker drawn away from it. */
export const TagFocusContext = createContext<{ current: string | undefined } | null>(null);

interface ValueTagFieldProps {
  /** Tags offerable here, from `offeredValueTags`. Never empty when rendered. */
  options: ValueTagOption[];
  /** When the field is CEL-eligible: whether its expressions run at load or per
   *  invocation. Shown beside `!cel`, since the same expression means different
   *  things in the two. */
  evalMode: CelEvalMode | null;
  value: unknown;
  onValueChange: (next: unknown) => void;
  onBlur: () => void;
  /** Sits in the corner of the block, over its title row, rather than beside it. */
  corner?: boolean;
  /** The site this field sits at, for `!cel` completion. Without it the
   *  expression is edited as plain text — the scope is a property of the
   *  address, so there is nothing to offer without one. */
  celTarget?: (CelFieldTarget & { path: string }) | undefined;
  /** The shapes the untagged value may take, when it is a union: offered under
   *  "value", which on its own selects the open one. */
  shapes?: UnionShapes | undefined;
  /** The ordinary widget for an untagged value. */
  children: React.ReactNode;
  /** Draws one half alone, where the picker stands apart from what it writes. */
  part?: "picker" | "editor";
  /** Shared by the two halves; the field keeps its own when absent. */
  memory?: TagMemory;
}

/**
 * Chooses how a field's value is WRITTEN, and edits it accordingly.
 *
 * This replaced a two-state CEL toggle, which had a defect the shape made
 * unavoidable: "expression mode" wrote a raw string containing `${{ }}`, the one
 * spelling manifests must never carry. The formatter normalizes it to `!cel`,
 * and on round trip it has been silently rewritten into a broken `!ref`. Writing
 * the tag itself is not a fix applied here — it is what a tag picker does, so
 * the spelling cannot come back.
 *
 * Each tag keeps its OWN draft while the field is open, so moving between them
 * and back returns what you had rather than clearing it. Drafts are per open
 * form, not persisted: they exist so a switch is reversible, not so a field
 * remembers an abandoned edit.
 */
export function ValueTagField({
  options,
  evalMode,
  value,
  onValueChange,
  onBlur,
  celTarget,
  corner = false,
  shapes,
  children,
  part,
  memory,
}: ValueTagFieldProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const naming = useControlAttributes();
  const fieldName = useControlName();
  const [active, setActive] = useState<string>(() => tagOf(value) ?? PLAIN);
  // The untagged value is held across a detour through a tag: a typed value is not
  // recoverable from an expression's text.
  const own = useRef<TagMemory | undefined>(undefined);
  const held = memory ?? (own.current ??= newTagMemory(value));
  const focus = useContext(TagFocusContext);
  const handedOff = useRef(false);

  // The manifest is the authority: an edit from anywhere else (Source view, the
  // agent, an undo) re-selects the tag actually written.
  useEffect(() => {
    const tag = tagOf(value);
    setActive(tag ?? PLAIN);
    if (tag) held.drafts.set(tag, tagSourceOf(value));
    else held.plain = value;
  }, [value]);

  /** The untagged value this field returns to from a tag. */
  function plainNow(): unknown {
    const literal = active === PLAIN ? undefined : plainFromTagSource(active, tagSourceOf(value));
    return literal !== undefined ? literal : held.plain;
  }

  function select(next: string) {
    setActive(next);
    if (next === PLAIN) {
      onValueChange(plainNow());
      return;
    }
    const carried = active === PLAIN ? value : undefined;
    if (part === "picker" && focus) {
      focus.current = naming.id;
      handedOff.current = true;
    }
    onValueChange(makeTaggedSentinel(next, held.drafts.get(next) ?? tagSourceFromPlain(next, carried)));
  }

  /** Writes the value as shape `index`, leaving a tag for the plain value first. */
  function chooseShape(index: number) {
    if (!shapes) return;
    if (active === PLAIN) {
      if (index !== shapes.active) shapes.pick(index);
      return;
    }
    const restored = plainNow();
    setActive(PLAIN);
    if (restored !== undefined && shapes.fits(restored, index)) onValueChange(restored);
    else shapes.pick(index);
  }

  function write(source: string) {
    held.drafts.set(active, source);
    onValueChange(makeTaggedSentinel(active, source));
  }

  const option = options.find((o) => o.id === active);
  const takesFocus = !!option && part !== "picker" && !!focus && focus.current === naming.id;
  useEffect(() => {
    if (takesFocus) focus.current = undefined;
  }, [takesFocus, focus]);
  const source = tagSourceOf(value);
  // Reported for a path as it is typed rather than at save: an escaping or
  // absolute path is refused by the analyzer, and finding that out from a
  // diagnostic on another line is finding out too late.
  const pathError =
    option?.editor === "path" && source ? normalizeIncludePath(source).diagnostic?.message : undefined;

  // Only a tag holding CEL is evaluated per scope, so only it is qualified by
  // when. Saying "compile" beside `!literal` would describe the field, not the
  // value, and the value is what the tag is about.
  const chip =
    option && holdsCel(active) && evalMode ? (
      <span
        className="text-[10px] text-violet-500 dark:text-violet-400"
        data-tooltip={evalModeWords(evalMode).hint}
        aria-label={`Evaluated ${evalModeWords(evalMode).label}: ${evalModeWords(evalMode).hint}`}
      >
        {evalModeWords(evalMode).label}
      </span>
    ) : null;

  const picker = (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-px text-[10px] font-medium transition-colors ${
            option
              ? "border-violet-300 bg-violet-100 text-violet-700 hover:bg-violet-200 dark:border-violet-700 dark:bg-violet-900/50 dark:text-violet-300"
              : "border-zinc-300 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
          }`}
          data-tooltip="How this value is written"
          aria-label={fieldName ? `How ${fieldName} is written` : "How this value is written"}
        >
          <span className="font-mono">{option?.label ?? "value"}</span>
          <ChevronDown className="size-3" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-auto min-w-64"
        // Focus went on to the editor the choice opened, not back to this trigger.
        onCloseAutoFocus={(event) => {
          if (handedOff.current) event.preventDefault();
          handedOff.current = false;
        }}
      >
        {shapes ? (
          <DropdownMenuSub>
            {/* A click on "value" itself takes the open shape; the shapes are
                chosen in its submenu. */}
            <DropdownMenuSubTrigger
              className="text-xs"
              onClick={() => {
                chooseShape(shapes.open);
                setMenuOpen(false);
              }}
            >
              <span className="flex flex-col gap-0.5">
                <span className="font-mono">value</span>
                <span className="text-[10px] text-zinc-400">
                  Written as itself, with no tag.
                </span>
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-40">
              {shapes.labels.map((label, index) => (
                <DropdownMenuItem
                  key={index}
                  className="text-xs"
                  onSelect={() => chooseShape(index)}
                >
                  <span className="flex flex-col gap-0.5">
                    <span className="font-mono">{label}</span>
                    {shapes.hints[index] && (
                      <span className="text-[10px] text-zinc-400">{shapes.hints[index]}</span>
                    )}
                  </span>
                  {active === PLAIN && index === shapes.active && (
                    <Check className="ml-auto size-3 shrink-0" />
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : (
          <DropdownMenuItem className="text-xs" onSelect={() => select(PLAIN)}>
            <span className="flex flex-col gap-0.5">
              <span className="font-mono">value</span>
              <span className="text-[10px] text-zinc-400">
                Written as itself, with no tag.
              </span>
            </span>
          </DropdownMenuItem>
        )}
        {options.map((o) => (
          <DropdownMenuItem key={o.id} className="text-xs" onSelect={() => select(o.id)}>
            <span className="flex flex-col gap-0.5">
              <span className="font-mono">{o.label}</span>
              <span className="text-[10px] text-zinc-400">{o.hint}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  if (part === "picker") return picker;

  const editor = (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      {!option ? (
        children
      ) : holdsCel(active) && celTarget ? (
        // A tag holding CEL: the completions are CEL's own scope, inside the
        // expression the cursor is in. `!literal` is opaque text by definition
        // and a path names a file, so neither has anything to offer.
        <CelExpressionEditor
          tag={active}
          value={source}
          onValueChange={write}
          onBlur={onBlur}
          target={celTarget}
          autoFocus={takesFocus}
        />
      ) : (
        <>
          <input
            {...naming}
            autoFocus={takesFocus}
            type="text"
            value={source}
            onChange={(e) => write(e.target.value)}
            onBlur={onBlur}
            placeholder={option.editor === "path" ? "./assets/schema.sql" : "variables.value"}
            className={`w-full rounded border px-3 py-1 font-mono text-sm outline-none ${
              pathError
                ? "border-red-400 bg-red-50/50 text-red-900 dark:border-red-700 dark:bg-red-950/30 dark:text-red-100"
                : "border-violet-300 bg-violet-50/50 text-violet-900 placeholder:text-violet-300 focus:border-violet-500 dark:border-violet-700 dark:bg-violet-950/30 dark:text-violet-100 dark:placeholder:text-violet-700"
            }`}
          />
          {pathError && (
            <span className="text-[10px] leading-tight text-red-500">{pathError}</span>
          )}
          {option.editor === "path" && !pathError && (
            // The rule that is not guessable from the input: a path is measured
            // from the MODULE ROOT, not from the file the value is written in,
            // because publish inlines every partial into one manifest and a
            // per-file path would silently move.
            <span className="text-[10px] leading-tight text-zinc-400">
              Relative to the module root, and must stay inside it.
            </span>
          )}
        </>
      )}
      {!corner && chip}
    </div>
  );
  if (part === "editor") return editor;

  return (
    <div
      className={
        corner
          ? "relative"
          : // The dropdown and the input are one group where the control is an input: the
            // dropdown takes the input's height and shares its edge. Any other control
            // (a block, a checkbox, an editor) gets it as a compact chip above, at the
            // right, so it takes no column of its own.
            "flex flex-col [&:has(>div:last-child>:is(input:not([type=checkbox]),[data-slot=select-trigger],textarea,[data-cel-box]))]:flex-row [&:has(>div:last-child>:is(input:not([type=checkbox]),[data-slot=select-trigger],textarea,[data-cel-box]))]:items-start [&:has(>div:last-child>:is(input:not([type=checkbox]),[data-slot=select-trigger],textarea,[data-cel-box]))>div:first-child]:mb-0 [&:has(>div:last-child>:is(input:not([type=checkbox]),[data-slot=select-trigger],textarea,[data-cel-box]))>div:first-child]:self-start [&:has(>div:last-child>:is(input:not([type=checkbox]),[data-slot=select-trigger],textarea,[data-cel-box]))>div:first-child>button]:min-h-[30px] [&:has(>div:last-child>:is(input:not([type=checkbox]),[data-slot=select-trigger],textarea,[data-cel-box]))>div:first-child>button]:rounded-r-none [&:has(>div:last-child>:is(input:not([type=checkbox]),[data-slot=select-trigger],textarea,[data-cel-box]))>div:first-child>button]:border-r-0 [&>div:last-child>input]:rounded-l-none [&>div:last-child>[data-slot=select-trigger]]:rounded-l-none [&>div:last-child>[data-slot=select-trigger]]:min-h-[30px] [&>div:last-child>[data-cel-box]]:rounded-l-none"
      }
    >
      <div
        className={
          corner
            ? "absolute right-0 top-0 z-10 flex items-center gap-1.5"
            : "mb-0.5 flex shrink-0 items-stretch self-end"
        }
      >
        {picker}
        {corner && chip}
      </div>

      {editor}
    </div>
  );
}
