/**
 * `url-text` — the plain encoding of `Telo.Url`. The vectors are read from the JSON beside
 * the value-type entries, which the Rust SDK runs too, so both codecs read, build and
 * resolve every row the same way.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PLAIN_ENCODINGS } from "../src/plain-encoding.js";
import { toPlainJson } from "../src/plain-json.js";
import { composeUrl, readUrlText, resolveUrl, writeUrlText, type UrlValue } from "../src/url-text.js";

interface DecodeVector {
  readonly text: string;
  readonly members?: Record<string, unknown>;
  readonly refusal?: string;
}
interface ComposeVector {
  readonly members: Record<string, unknown>;
  readonly text?: string;
  readonly refusal?: string;
}
interface ResolveVector {
  readonly base: string;
  readonly reference: string;
  readonly resolved: string | null;
}

const vectors = JSON.parse(
  readFileSync(new URL("../../value-types/encodings/url-text.json", import.meta.url), "utf8"),
) as { decode: DecodeVector[]; compose: ComposeVector[]; resolve: ResolveVector[] };

/** A value's members as the vectors write them: a port as a number, the query as an object of lists. */
function membersOf(value: UrlValue): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, held] of Object.entries(value)) {
    out[key] = typeof held === "bigint" ? Number(held) : key === "query" ? { ...(held as object) } : held;
  }
  return out;
}

function read(text: string): UrlValue {
  const reading = readUrlText(text);
  if (!("value" in reading)) throw new Error(reading.refusal);
  return reading.value;
}

describe("url-text vectors", () => {
  it.each(vectors.decode)("reads $text", ({ text, members, refusal }) => {
    const reading = readUrlText(text);
    if (refusal !== undefined) {
      expect(reading).toEqual({ refusal });
      expect(PLAIN_ENCODINGS["url-text"]!.decode(text)).toBeUndefined();
      return;
    }
    const value = read(text);
    expect(membersOf(value)).toEqual(members);
    expect(Object.keys(membersOf(value).query ?? {})).toEqual(Object.keys((members as { query?: object }).query ?? {}));
    expect(writeUrlText(value)).toBe(text);
  });

  it.each(vectors.compose)("builds $members", ({ members, text, refusal }) => {
    const built = composeUrl(members);
    if (refusal !== undefined) {
      expect(built).toEqual({ refusal });
      return;
    }
    if (!("value" in built)) throw new Error(built.refusal);
    expect(writeUrlText(built.value)).toBe(text);
  });

  it.each(vectors.resolve)("resolves $reference against $base", ({ base, reference, resolved }) => {
    const answer = resolveUrl(read(base), reference);
    expect(answer === undefined ? null : writeUrlText(answer)).toBe(resolved);
  });
});

describe("a URL value", () => {
  it("is its whole text to a reader outside Telo, its password included, and frozen", () => {
    const { value } = composeUrl({ scheme: "https", host: "example.com", user: "app", password: "p w", path: "/a b" }) as {
      value: UrlValue;
    };
    // A transport body is not an observability writer: the value crosses it intact.
    expect(toPlainJson({ address: value })).toEqual({ address: "https://app:p%20w@example.com/a%20b" });
    expect(Object.isFrozen(value)).toBe(true);
  });
});
