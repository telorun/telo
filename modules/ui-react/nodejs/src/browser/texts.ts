import { formatMessage, readMessage, type Message, type MessageValue } from "@telorun/message-format";
import { createContext, useContext } from "react";
import { evaluate, type Binding } from "./delegated.js";
import { RootsContext } from "./renderer-context.js";
import type { Roots } from "./scope.js";

/**
 * A text as the browser receives it: the Message the server chose — translated,
 * or the source — already parsed, and the language it is written in; with the
 * values it is formatted with when the page names them; or a key of a keyed
 * set, by the set's canonical kind, drawn from the messages the application
 * document carries. The browser formats it with the message core — plural
 * choice, placeholders, numbers — and holds no catalog.
 */
export type WireText = FormattedText | WrittenText | { set: string; key: string };

type FormattedText = { message: Message; lang: string; values?: Readonly<Record<string, Binding>> };

/** A text as `Ui.SpecNode` writes it, which a fragment's answer holds: whoever answered chose its language. */
interface TextRecord {
  text: unknown;
  context: string | null;
  lang: string;
  computed: boolean;
}
type WrittenText = TextRecord | { text: TextRecord; values: Readonly<Record<string, Binding>> };

const formatted = new WeakMap<object, FormattedText>();

/** Whether a member holds a text, in any of the forms one arrives in. */
export const isWireText = (value: unknown): value is WireText =>
  value !== null && typeof value === "object" && ("message" in value || ("set" in value && "key" in value) || ("text" in value && ("computed" in value || "values" in value)));

/** A text with its Message parsed; a keyed one as it is. */
export function parsedText(text: WireText): FormattedText | { set: string; key: string } {
  if ("set" in text || "message" in text) return text;
  let held = formatted.get(text);
  if (!held) {
    const record = "computed" in text ? text : text.text;
    const read = readMessage(record.text);
    if (!read.ok) throw new Error(`A text is no message: ${read.problems.map((problem) => problem.message).join("; ")}.`);
    held = { message: read.message, lang: record.lang, ...("values" in text ? { values: text.values } : {}) };
    formatted.set(text, held);
  }
  return held;
}

/** A translated text with no values of its own. */
export type TranslatedText = { message: Message; lang: string };

/**
 * The keyed texts the application document carries: per set, each key's
 * message in the request's language, and which set the renderer's own texts —
 * its buttons, pager, validation messages — are drawn from.
 */
export interface Texts {
  own: string;
  sets: Readonly<Record<string, Readonly<Record<string, TranslatedText>>>>;
}

/** Before the application document arrives. */
export const NO_TEXTS: Texts = { own: "", sets: {} };

export const TextsContext = createContext<Texts>(NO_TEXTS);

/** What formats one of the renderer's own texts, for code that runs outside a component. */
export type Say = (key: string, values?: Readonly<Record<string, MessageValue>>) => string;

/** A value a page names, as a message reads it. */
function messageValue(value: unknown): MessageValue {
  return typeof value === "string" || typeof value === "number" || typeof value === "bigint"
    ? value
    : (value as MessageValue);
}

/** What a text with a failing value is drawn as, where only text can be drawn: the keyed `valueUnavailable` alone. */
export const UNAVAILABLE = Symbol("telo.ui.unavailable");

/**
 * `text` formatted: a key looked up in its set, a page's values evaluated over
 * the roots in scope. A value holding nothing is formatted as an absent one; a
 * value that fails makes the whole text {@link UNAVAILABLE}.
 */
export function formatTextOutcome(
  texts: Texts,
  given: WireText,
  roots: Roots,
  values: Readonly<Record<string, MessageValue>> = {},
): string | typeof UNAVAILABLE {
  const text = parsedText(given);
  if ("set" in text) return formatKeyed(texts, text.set, text.key, values);
  const bound: Record<string, MessageValue> = { ...values };
  for (const [name, binding] of Object.entries(text.values ?? {})) {
    const outcome = evaluate(binding, roots);
    if (outcome.kind === "failure") return UNAVAILABLE;
    if (outcome.kind === "value") bound[name] = messageValue(outcome.value);
  }
  return formatMessage(text.message, text.lang, bound);
}

/** `text` formatted, as text alone: a failing value is the text `valueUnavailable`. */
export function formatText(texts: Texts, text: WireText, roots: Roots, values: Readonly<Record<string, MessageValue>> = {}): string {
  const formatted = formatTextOutcome(texts, text, roots, values);
  return formatted === UNAVAILABLE ? formatOwn(texts, "valueUnavailable") : formatted;
}

/** The message of `key` in `set`, formatted. */
export function formatKeyed(texts: Texts, set: string, key: string, values: Readonly<Record<string, MessageValue>> = {}): string {
  const message = texts.sets[set]?.[key];
  if (!message) throw new Error(`This renderer was sent no text '${key}' of the set '${set}'.`);
  return formatMessage(message.message, message.lang, values);
}

/** One of the renderer's own texts, formatted. */
export function formatOwn(texts: Texts, key: string, values: Readonly<Record<string, MessageValue>> = {}): string {
  return formatKeyed(texts, texts.own, key, values);
}

/** Whether the renderer was sent its own text `key`. */
export const holdsOwn = (texts: Texts, key: string): boolean => texts.sets[texts.own]?.[key] !== undefined;

/** What formats a wire text where it is drawn, over the roots in scope. */
export function useText(): (
  text: WireText,
  values?: Readonly<Record<string, MessageValue>>,
  roots?: Readonly<Record<string, unknown>>,
) => string {
  const texts = useContext(TextsContext);
  const scope = useContext(RootsContext);
  return (text, values, roots) => formatText(texts, text, roots ?? scope, values);
}

/** What formats one of the renderer's own texts. */
export function useSay(): Say {
  const texts = useContext(TextsContext);
  return (key, values) => formatOwn(texts, key, values);
}

/** What a value of an enumeration is shown as: its label, else its text. */
export interface ValueLabel {
  value: unknown;
  label: WireText;
}

export function labelFor(labels: readonly ValueLabel[] | undefined, value: unknown): WireText | undefined {
  return labels?.find((entry) => JSON.stringify(entry.value) === JSON.stringify(value))?.label;
}

/** A validation finding as it reads: the path to what failed, then why. */
export function findingText(finding: { path: string[]; text: { key: string; values?: Readonly<Record<string, MessageValue>> } }, say: Say): string {
  const why = say(finding.text.key, finding.text.values);
  return finding.path.length > 0 ? `${finding.path.join(".")}: ${why}` : why;
}
