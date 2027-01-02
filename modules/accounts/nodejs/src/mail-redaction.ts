import {
  InvokeError,
  isInvokeError,
  markUnretryable,
  RuntimeError,
  type RuntimeErrorCode,
} from "@telorun/sdk";

/** What a failure of one mail must not repeat; empty or omitted, there is none. */
export interface MailSecrets {
  readonly link?: string;
  /** The part of `link` that opens it. */
  readonly secret?: string;
  readonly to?: string;
}

/** The shortest piece of a secret that is taken out on its own. */
const MIN_FRAGMENT = 8;
/** Bounded before the `@`: unbounded, a long unbroken text is scanned again from each of its characters. */
const ADDRESS = /[^\s<>"'(),:;]{1,320}@[^\s<>"'(),:;]+/gu;
/** Quoted-printable's soft line break. */
const SOFT_BREAK = /=\r?\n/g;
/** What a server or an encoder puts inside a word it breaks; no link holds any of it but `=`. */
const BREAKS = /\\[rnt]|[\s=>|]/g;
/** The same, with the code a multi-line SMTP reply repeats on each line. */
const REPLY_BREAKS = /(?:[\r\n]|\\[rn])+\d{3}[- ]|\\[rnt]|[\s=>|]/g;

interface Span {
  readonly from: number;
  readonly to: number;
  readonly as: "<link>" | "<address>";
}

/** A text with its breaks taken out, and where each remaining character stood. */
function joined(text: string, breaks: RegExp): { readonly text: string; readonly at: readonly number[] } {
  const at: number[] = [];
  let kept = "";
  let from = 0;
  const keep = (to: number) => {
    kept += text.slice(from, to);
    for (let index = from; index < to; index++) at.push(index);
  };
  for (const found of text.matchAll(breaks)) {
    keep(found.index);
    from = found.index + found[0].length;
  }
  keep(text.length);
  return { text: kept, at };
}

function secretSpans(text: string, { link = "", secret = "", to = "" }: MailSecrets): Span[] {
  const spans: Span[] = [];
  const unbroken = joined(text, SOFT_BREAK);
  for (const found of unbroken.text.matchAll(ADDRESS)) {
    spans.push({ from: unbroken.at[found.index]!, to: unbroken.at[found.index + found[0].length - 1]! + 1, as: "<address>" });
  }
  const needles: [string, Span["as"]][] = [
    [link, "<link>"],
    // Without a secret the link is the sign-in page, whose host alone tells nothing.
    [secret === "" ? "" : link.replace(/^[a-z][a-z0-9+.-]*:\/\//i, ""), "<link>"],
    [to, "<address>"],
    // As a page explaining the refusal carries it in its query.
    [encodeURIComponent(to), "<address>"],
  ];
  for (const breaks of [BREAKS, REPLY_BREAKS]) {
    const view = joined(text, breaks);
    const mark = (index: number, length: number, as: Span["as"]) =>
      spans.push({ from: view.at[index]!, to: view.at[index + length - 1]! + 1, as });
    for (const [written, as] of needles) {
      const needle = written.replace(breaks, "");
      if (needle === "") continue;
      for (let index = view.text.indexOf(needle); index !== -1; index = view.text.indexOf(needle, index + 1)) {
        mark(index, needle.length, as);
      }
    }
    if (secret === "") continue;
    const length = Math.min(MIN_FRAGMENT, secret.length);
    for (let index = 0; index + length <= view.text.length; index++) {
      if (secret.includes(view.text.slice(index, index + length))) mark(index, length, "<link>");
    }
  }
  return spans;
}

/** A failure's text with nothing in it that names a person or opens a link, however it was broken across lines. */
export function withoutSecrets(text: string, secrets: MailSecrets = {}): string {
  const spans = secretSpans(text, secrets).sort((a, b) => a.from - b.from);
  let written = "";
  let done = 0;
  for (let index = 0; index < spans.length; ) {
    const { from } = spans[index]!;
    let { to, as } = spans[index]!;
    for (index++; index < spans.length && spans[index]!.from < to; index++) {
      to = Math.max(to, spans[index]!.to);
      if (spans[index]!.as === "<link>") as = "<link>";
    }
    written += text.slice(done, from) + as;
    done = to;
  }
  return written + text.slice(done);
}

/** The text a thrown value says. */
export function failureText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * A mail's failure raised again under its own code, its message redacted. Nothing
 * else of the original is carried: its cause or data may quote the mail.
 */
export function redactedFailure(err: unknown, secrets: MailSecrets): Error {
  const message = withoutSecrets(failureText(err), secrets);
  if (isInvokeError(err)) {
    const again = new InvokeError(err.code, message);
    if (err.retryable === false) markUnretryable(again);
    return again;
  }
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? new RuntimeError(code as RuntimeErrorCode, message) : new Error(message);
}
