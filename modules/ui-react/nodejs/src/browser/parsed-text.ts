import { Settling, TYPING_PAUSE, type ChangeKind } from "./typing-pause.js";

/**
 * Where a parsed-text field stands: `shown` — its text and its value agree, or
 * both are empty; `held` — a value is held whose text is not shown yet;
 * `typing` — text was typed and is not read yet; `refused` — the typed text
 * was refused, `error` saying why.
 */
export type ParsedPhase = "shown" | "held" | "typing" | "refused";

/** What a parsed-text field holds: the text shown, the value the record
 *  holds — absent for none — and where the two stand. Only `value` is sent or kept. */
export interface ParsedEntry {
  text: string;
  value?: unknown;
  phase: ParsedPhase;
  error?: string;
}

/** The answer of a parse or a format request: what it read, or why it did not. */
export type ParseAnswer = { value: unknown } | { refused: string };
export type FormatAnswer = { text: string } | { refused: string };

/** What sends the two requests and hears of every change to the entry. */
export interface ParsedTextHost {
  parse(text: string): Promise<ParseAnswer>;
  format(value: unknown): Promise<FormatAnswer>;
  /** The entry changed: by typing, or by an answer, which is whole. */
  changed(entry: ParsedEntry, how: ChangeKind): void;
}

const keyOf = (value: unknown): string => JSON.stringify(value) ?? "";

/** The entry a field starts with for a value held, or for none. */
export function parsedEntryOf(value: unknown): ParsedEntry {
  return value === undefined || value === null ? { text: "", phase: "shown" } : { text: "", value, phase: "held" };
}

/** Whether two entries hold the same: one value, and neither text waiting or refused. */
export function sameParsed(a: ParsedEntry | undefined, b: ParsedEntry | undefined): boolean {
  const settled = (entry: ParsedEntry | undefined) => entry === undefined || entry.phase === "shown" || entry.phase === "held";
  return settled(a) && settled(b) && keyOf(a?.value) === keyOf(b?.value);
}

/**
 * What a submission of entries can do now: `waiting` while a shown text is not
 * read yet, `blocked` when one was refused, else `ready`.
 */
export function parsedReadiness(entries: readonly ParsedEntry[]): "ready" | "waiting" | "blocked" {
  if (entries.some((entry) => entry.phase === "typing")) return "waiting";
  return entries.some((entry) => entry.phase === "refused") ? "blocked" : "ready";
}

/**
 * The text of one parsed-text field, as a renderer-neutral rule. A held value
 * is formatted once for its text. Typed text is read into a value after the
 * typing pause, or at a commit; the answer for older text than the field
 * shows is dropped, so the latest edit wins. Empty text leaves the value
 * absent with no request, and text the value already stands for asks nothing.
 * Nothing is asked before the first `follow`. Held to `conformance/parsed-text.json`.
 */
export class ParsedText {
  private entry: ParsedEntry;
  /** The text the value was last read from or written as. */
  private read?: { text: string; value: unknown };
  private formatting?: string;
  private disposed = false;
  private readonly settling: Settling;

  constructor(
    start: ParsedEntry,
    private readonly host: ParsedTextHost,
    pause: number = TYPING_PAUSE,
  ) {
    this.entry = start;
    this.settling = new Settling(() => this.parse(), pause);
    if (start.phase === "shown" && start.value !== undefined) this.read = { text: start.text, value: start.value };
  }

  get current(): ParsedEntry {
    return this.entry;
  }

  /** The form holds this entry now — where it starts, a held value, another
   *  placement's: a held value not yet shown is formatted. */
  follow(entry: ParsedEntry): void {
    const changed = keyOf(entry) !== keyOf(this.entry);
    if (changed) {
      this.settling.cancel();
      this.entry = entry;
    }
    if (entry.phase !== "held") return;
    const asked = keyOf(entry.value);
    // Asked already, or answered with a failure the field shows.
    if (this.formatting === asked || (!changed && entry.error !== undefined)) return;
    this.formatting = asked;
    void this.host.format(entry.value).then((answer) => {
      if (this.formatting === asked) this.formatting = undefined;
      if (this.disposed || this.entry.phase !== "held" || keyOf(this.entry.value) !== asked) return;
      if ("refused" in answer) this.set({ ...this.entry, error: answer.refused }, "choice");
      else {
        this.read = { text: answer.text, value: this.entry.value };
        this.set({ text: answer.text, value: this.entry.value, phase: "shown" }, "choice");
      }
    });
  }

  /** Text typed into the field. */
  type(text: string): void {
    if (text === "") {
      this.settling.cancel();
      return this.set({ text: "", phase: "shown" }, "typed");
    }
    if (this.read && this.read.text === text) {
      this.settling.cancel();
      return this.set({ text, value: this.read.value, phase: "shown" }, "typed");
    }
    this.set({ text, ...(this.entry.value === undefined ? {} : { value: this.entry.value }), phase: "typing" }, "typed");
    this.settling.change("typed");
  }

  /** A commit of typed text: Enter, leaving the field, a submission. */
  commit(): void {
    if (this.settling.waiting) this.settling.now();
  }

  dispose(): void {
    this.disposed = true;
    this.settling.cancel();
  }

  private parse(): void {
    const asked = this.entry.text;
    void this.host.parse(asked).then((answer) => {
      if (this.disposed || this.entry.phase !== "typing" || this.entry.text !== asked) return;
      if ("refused" in answer) {
        this.set({ ...this.entry, phase: "refused", error: answer.refused }, "choice");
      } else {
        this.read = { text: asked, value: answer.value };
        this.set({ text: asked, value: answer.value, phase: "shown" }, "choice");
      }
    });
  }

  private set(entry: ParsedEntry, how: ChangeKind): void {
    this.entry = entry;
    this.host.changed(entry, how);
  }
}
