import type { ResourceContext } from "@telorun/sdk";

const REDACTED = "[redacted]";
/** A shorter value occurs in unrelated text, so it is redacted only where it is the whole text. */
const SHORTEST_WITHIN_TEXT = 5;

/**
 * Replaces the application's sensitive values in text a program wrote. The runtime redacts a
 * record's attributes by them, never its message, which is what a line of output becomes.
 */
export class SecretRedaction {
  readonly #values: readonly string[];

  constructor(secretValues: Iterable<string>) {
    // Output is read by the line, so a value of several lines (a key in PEM form) is held by each of its own.
    const texts = [...secretValues].flatMap((value) => [value, ...value.split(/\r?\n/)]);
    // Longest first, so a value holding another is replaced whole.
    this.#values = [...new Set(texts)].filter((text) => text !== "").sort((a, b) => b.length - a.length);
  }

  static of(ctx: Pick<ResourceContext, "moduleContext">): SecretRedaction {
    return new SecretRedaction(ctx.moduleContext.secretValues);
  }

  /** The length of the longest value: what a text cut anywhere may hold the beginning of. */
  get longest(): number {
    return this.#values[0]?.length ?? 0;
  }

  apply(text: string): string {
    let out = text;
    for (const value of this.#values) {
      if (out === value) return REDACTED;
      if (value.length >= SHORTEST_WITHIN_TEXT) out = out.replaceAll(value, () => REDACTED);
    }
    return out;
  }
}
