import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Semantics } from "../contract/ui-react-controls.js";
import { useControl } from "./effective-controls.js";
import { useSay } from "./texts.js";

/** A value chosen or offered: the key the renderer issues, its finished label and hint. */
export interface ChipOption {
  key: string;
  label: string;
  hint?: string;
}

/** The options whose label or hint holds what is typed, ignoring case. */
export function narrowed(options: ChipOption[], typed: string): ChipOption[] {
  const needle = typed.trim().toLowerCase();
  if (needle === "") return options;
  return options.filter((option) => `${option.label}\n${option.hint ?? ""}`.toLowerCase().includes(needle));
}

interface ChipsSelectProps {
  /** What the box the values are typed into carries. */
  semantics: Semantics;
  /** The chosen values, in the order chosen. */
  chosen: ChipOption[];
  /** The options listed for what is typed. */
  offered: ChipOption[];
  typed: string;
  onType: (typed: string) => void;
  /** Whether `offered` answers what is typed now. */
  settled: boolean;
  /** Given while what is typed has not been sent to a source that searches: sends it. */
  onSend?: () => void;
  loading: boolean;
  /** Whether reading the options failed, which is said in place of finding nothing. */
  failed: boolean;
  /** Given while a further page exists: reads it. */
  onMore?: () => void;
  /** The chosen keys, in order. */
  onChange: (keys: string[]) => void;
  /** Enter with the list closed and nothing typed, which the form takes as in any box. */
  onCommit: () => void;
}

/** What an option's entry is keyed by, so that none reads as the entry asking for more. */
const OPTION = "option:";
/** The list's one section, unlabelled. */
const GROUP = "options";
const MORE = "more";
const REMOVE = '[data-telo-part="chip-remove"]';

/**
 * Several values chosen from a list: each a chip, removable, before a box that
 * is typed into to find more, its list the `Combobox` control's. The highlight,
 * the list's state and the keys among the chips are the renderer's.
 */
export function ChipsSelect({ semantics, chosen, offered, typed, onType, settled, onSend, loading, failed, onMore, onChange, onCommit }: ChipsSelectProps) {
  const say = useSay();
  const Combobox = useControl("Combobox");
  const Icon = useControl("Icon");
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState("");
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  /** The place a chip was removed from by its button, until the focus is moved. */
  const removed = useRef<number | undefined>(undefined);
  const keys = chosen.map((option) => option.key);

  const entries = offered.map((option) => ({ ...option, key: OPTION + option.key, checked: keys.includes(option.key) }));
  const listed = onMore ? [...entries, { key: MORE, label: say("more") }] : entries;
  // Enter adds by itself only the first option holding the typed text, and takes no chosen one off.
  const text = typed.trim();
  const match = text !== "" && settled ? narrowed(offered, text)[0] : undefined;
  const first = match && !keys.includes(match.key) ? OPTION + match.key : "";
  const highlighted = listed.some((entry) => entry.key === highlight) ? highlight : first;

  const type = (next: string) => {
    onType(next);
    setHighlight("");
  };
  const close = () => {
    setOpen(false);
    type("");
  };
  const pick = (entry: string) => {
    if (entry === MORE) return onMore?.();
    const key = entry.slice(OPTION.length);
    onChange(keys.includes(key) ? keys.filter((held) => held !== key) : [...keys, key]);
    onType("");
    setHighlight(entry);
  };
  const without = (at: number) => onChange(keys.filter((_, index) => index !== at));
  const remove = (at: number) => {
    removed.current = at;
    without(at);
  };
  // With nothing listed no list holds Escape, so the surface around the field would take it.
  const listsNothing = open && listed.length === 0;
  useEffect(() => {
    if (!listsNothing) return;
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || !box?.contains(event.target as Node)) return;
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  });
  const input = () => document.getElementById(semantics.id) as HTMLInputElement | null;
  const buttons = () => [...(box?.querySelectorAll<HTMLButtonElement>(REMOVE) ?? [])];

  // The chip now in the removed one's place, else the one before, else the box.
  useLayoutEffect(() => {
    const at = removed.current;
    if (at === undefined) return;
    removed.current = undefined;
    const left = buttons();
    (left[at] ?? left[at - 1] ?? input())?.focus();
  }, [keys.join("\n")]);

  const onKeyDown = (event: KeyboardEvent) => {
    const rightToLeft = document.documentElement.dir === "rtl";
    const back = rightToLeft ? "ArrowRight" : "ArrowLeft";
    const forward = rightToLeft ? "ArrowLeft" : "ArrowRight";
    const target = event.target as HTMLElement;
    const all = buttons();
    const at = all.indexOf(target as HTMLButtonElement);
    if (at !== -1) {
      if (event.key === back) all[Math.max(0, at - 1)].focus();
      else if (event.key === forward) (all[at + 1] ?? input())?.focus();
      else if (event.key === "Delete" || event.key === "Backspace" || event.key === "Enter") remove(at);
      else return;
      event.preventDefault();
      return;
    }
    const field = input();
    if (target !== field) return;
    if (event.key === "Enter") {
      if (highlighted === "") onSend?.();
      // With the list open or text typed Enter only picks, and never submits.
      if (open || typed !== "") event.preventDefault();
      else onCommit();
    } else if (event.key === back && field.selectionStart === 0 && field.selectionEnd === 0 && all.length > 0) {
      event.preventDefault();
      all[all.length - 1].focus();
    }
  };

  const chipId = (at: number) => `${semantics.id}-chip-${at}`;
  return (
    <>
      <div
        data-telo-part="chips"
        data-size={semantics.size}
        data-invalid={semantics.invalid ? "true" : undefined}
        aria-busy={loading ? true : undefined}
        ref={setBox}
        // While an input method is composing its keys are its own, in every control set.
        onKeyDownCapture={(event) => {
          // A Backspace held to clear the text stops there, removing no chip.
          if (event.key === "Backspace" && event.repeat && typed === "") return event.stopPropagation();
          if (!event.nativeEvent.isComposing && event.keyCode !== 229) return;
          event.stopPropagation();
          if (event.key === "Enter") event.preventDefault();
        }}
        onKeyDown={onKeyDown}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) close();
        }}
        onMouseDown={(event) => {
          if (event.target !== event.currentTarget || semantics.disabled) return;
          event.preventDefault();
          input()?.focus();
          setOpen(true);
        }}
      >
        {chosen.map((option, at) => (
          <span key={option.key} data-telo-part="chip">
            <span id={chipId(at)}>{option.label}</span>
            <button
              data-telo-part="chip-remove"
              data-size={semantics.size}
              type="button"
              // Reached from the box by the arrows: many chips would otherwise stand before it in the Tab order.
              tabIndex={-1}
              aria-label={say("remove", { label: option.label })}
              disabled={semantics.disabled}
              onClick={() => remove(at)}
            >
              <Icon name="remove" />
            </button>
          </span>
        ))}
        <Combobox
          {...semantics}
          describedBy={[...chosen.map((_, at) => chipId(at)), semantics.describedBy].filter(Boolean).join(" ") || undefined}
          value={typed}
          placeholder={say("select")}
          open={open}
          anchor={box}
          groups={listed.length > 0 ? [{ key: GROUP, entries: listed }] : []}
          highlighted={highlighted}
          onChange={(next) => {
            type(next);
            setOpen(true);
          }}
          onOpenChange={(next) => (next ? setOpen(true) : close())}
          onHighlight={setHighlight}
          onPick={pick}
          onBackspace={() => chosen.length > 0 && without(chosen.length - 1)}
        />
      </div>
      {open && settled && !loading && !failed && listed.length === 0 && (
        <p data-telo-part="picker-empty" role="status">
          {say("nothingFound")}
        </p>
      )}
    </>
  );
}
