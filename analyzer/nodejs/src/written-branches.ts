/**
 * What a value written behind an expansion tag may be: the value of every
 * branch an `!if` / `!switch` writes and the one a `!for-each` emits, for a
 * reader of a document as written — a dependency's, which no configuration of
 * the analysis expands. Nothing decides which branch is taken.
 *
 * Browser-safe.
 */
import { expansionBody, expansionTagOf, isExpansionSentinel, isTaggedSentinel } from "@telorun/templating";
import type { StandingValue, ValuePath } from "./value-schema-walk.js";

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

/** What an expansion construct at `path` may be, each at the place it is
 *  written; a branch may be a construct in turn. None for any other value. */
export function writtenBranches(value: unknown, path: ValuePath): StandingValue[] {
  if (!isExpansionSentinel(value)) return [];
  const body = expansionBody(value);
  const out: StandingValue[] = [];
  const at = (key: string) => {
    if (body[key] !== undefined) out.push({ value: body[key], path: [...path, key] });
  };
  const tag = expansionTagOf(value);
  if (tag === "if") {
    at("then");
    at("else");
  } else if (tag === "switch") {
    if (isPlainObject(body.cases)) {
      for (const [key, branch] of Object.entries(body.cases)) out.push({ value: branch, path: [...path, "cases", key] });
    }
    at("default");
  } else at("emit");
  return out;
}

/** Whether `value` writes an expansion construct at or beneath it. */
export function writesBranch(value: unknown): boolean {
  if (isExpansionSentinel(value)) return true;
  if (!value || typeof value !== "object" || isTaggedSentinel(value)) return false;
  return Object.values(value).some(writesBranch);
}

const ABSENT = Symbol("absent");

/**
 * The readings of a small value that between them take every branch written in
 * it, a choice writing no `else:` / `default:` left out once: at most as many as
 * its choices nested in one another write, sibling choices taken in step.
 */
export function branchReadings(value: unknown): unknown[] {
  const read = (at: unknown): unknown[] => {
    if (isExpansionSentinel(at)) {
      const tag = expansionTagOf(at);
      const whole = tag === "for-each" || (tag === "if" ? "else" : "default") in at;
      return [...writtenBranches(at, []).flatMap((branch) => read(branch.value)), ...(whole ? [] : [ABSENT])];
    }
    if (!Array.isArray(at) && !isPlainObject(at)) return [at];
    if (isTaggedSentinel(at)) return [at];
    const members = Object.entries(at).map(([key, member]) => [key, read(member)] as const);
    const count = Math.max(1, ...members.map(([, options]) => options.length));
    return Array.from({ length: count }, (_, i) => {
      const taken = members
        .map(([key, options]) => [key, options[Math.min(i, options.length - 1)]] as const)
        .filter(([, option]) => option !== ABSENT);
      return Array.isArray(at) ? taken.map(([, option]) => option) : Object.fromEntries(taken);
    });
  };
  return read(value).filter((reading) => reading !== ABSENT);
}
