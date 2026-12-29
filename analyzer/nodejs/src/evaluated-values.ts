/**
 * A judged document with the values its creation gave its expressions: what a
 * rule skipped over a creation-time expression is judged on once the document
 * is evaluated. Everything the document wrote itself stays as written, so a
 * rule reads there what it read before, and so does an expression evaluated per
 * call, which has no value yet.
 *
 * Browser-safe: no Node built-ins.
 */
import { isCompiledValue, isTextRecord } from "@telorun/sdk";
import { isRefSentinel, isTaggedSentinel } from "@telorun/templating";
import { accessorFields } from "./accessor-binding.js";
import { delegatedFields } from "./delegated-binding.js";
import type { CelEvalSites } from "./eval-paths.js";
import { setOwnProperty } from "./own-property.js";
import { isInlineDeclaration } from "./resolved-reference.js";

/**
 * Replaces, in `written`, each tagged value by what `evaluated` — the same
 * document, evaluated — holds at its place, and answers how many it replaced.
 * `sitesOf` answers the eval sites of a declaration's kind: an accessor or a
 * delegated field is never evaluated, and a rule reads it as written.
 */
export function placeEvaluatedValues(
  written: Record<string, unknown>,
  evaluated: Record<string, unknown>,
  sitesOf: (kind: string) => CelEvalSites | undefined,
): number {
  const sites = typeof written.kind === "string" ? sitesOf(written.kind) : undefined;
  const unevaluated = new Set(
    sites ? [...accessorFields(written, sites), ...delegatedFields(written, sites)].map((field) => JSON.stringify(field.keys)) : [],
  );
  const walk = (node: object, values: object, keys: readonly (string | number)[]): number => {
    let placed = 0;
    for (const [name, value] of Object.entries(node)) {
      const at = [...keys, Array.isArray(node) ? Number(name) : name];
      if (value === null || typeof value !== "object" || !Object.hasOwn(values, name) || unevaluated.has(JSON.stringify(at))) continue;
      const held = (values as Record<string, unknown>)[name];
      if (isTaggedSentinel(value)) {
        if (isRefSentinel(value) || held === undefined || holdsExpression(held)) continue;
        setOwnProperty(node, name, asWritten(held));
        placed++;
      } else if (held !== null && typeof held === "object") {
        placed += isInlineDeclaration(value)
          ? placeEvaluatedValues(value, held as Record<string, unknown>, sitesOf)
          : walk(value, held, at);
      }
    }
    return placed;
  };
  return walk(written, evaluated, []);
}

/** Whether a value still holds an expression, whose value is not known yet. */
function holdsExpression(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  if (isCompiledValue(value) || isTaggedSentinel(value)) return true;
  return Object.values(value).some(holdsExpression);
}

/** An evaluated value as a document writes it: a text its record holds as the
 *  text itself. A copy, so no later reader changes the evaluated document. */
function asWritten(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (isTextRecord(value)) return asWritten(value.text);
  if (Array.isArray(value)) return value.map(asWritten);
  const prototype = Object.getPrototypeOf(value);
  // An instant, a duration, bytes: a value of its own, shared as it is.
  if (prototype !== Object.prototype && prototype !== null) return value;
  if (Object.getOwnPropertySymbols(value).length > 0) return value;
  const out: Record<string, unknown> = {};
  for (const [key, held] of Object.entries(value)) setOwnProperty(out, key, asWritten(held));
  return out;
}
