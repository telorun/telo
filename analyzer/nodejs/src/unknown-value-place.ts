/**
 * Where the author wrote the value a rule reads and nothing knows before the
 * resource is created. A rule names it by its own bindings (`self.url`,
 * `this.name`, `group[1].key`), which no manifest holds: the place is the
 * declaration's own — or, past a reference, that of the reference, beside where
 * in the declaration it names the value stands. An inline declaration is
 * written where it stands, so its values are places of its holder.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import { isRefSentinel } from "@telorun/templating";
import { isGeneratedDeclaration, isNamedInline } from "./generated-name.js";
import { dynamicNode, type DynamicLeaf, type RuleSubject } from "./resource-rule.js";
import { isResolvedReference } from "./resolved-reference.js";
import { parseKeys, pathText } from "./template-expansion.js";

/** The codes a rule is reported skipped under. Of a template's body entry, each
 *  is a consumer's alone: the definition's own check leaves it to the view. */
export const RULE_SKIPPED_CODES: ReadonlySet<string> = new Set(["RESOURCE_RULE_SKIPPED", "REFERRER_RULE_SKIPPED"]);

type Keys = readonly (string | number)[];

/** A value of a declaration a rule reads under one of its bindings. */
export interface BoundPlace {
  readonly declaration: ResourceManifest;
  /** The declaration as the rule reads it: its references resolved. */
  readonly view: unknown;
  readonly path: string;
}

export interface UnknownValuePlace {
  readonly declaration: ResourceManifest;
  /** The value's place in `declaration`, or the one of the reference past which
   *  it stands. */
  readonly at: string;
  /** Its place in the declaration the reference at `at` names. */
  readonly beyond?: string;
}

/** The place of what a rule reads at `path`, spelled from a binding
 *  `placeOf` places — with an index where the binding is a list; undefined for
 *  a value no binding places. */
export function unknownValuePlace(
  path: string,
  placeOf: (binding: string, index: number | undefined) => BoundPlace | undefined,
): UnknownValuePlace | undefined {
  const [binding, ...rest] = parseKeys(path);
  const own = placeOf(String(binding), undefined);
  if (own) return writtenPlace(own, rest);
  const [index, ...below] = rest;
  const element = typeof index === "number" ? placeOf(String(binding), index) : undefined;
  return element && writtenPlace(element, below);
}

/** Where the value at `below` of `bound` is written. */
export function writtenPlace({ declaration, view, path }: BoundPlace, below: Keys = []): UnknownValuePlace | undefined {
  const keys = [...parseKeys(path), ...below];
  let written: unknown = declaration;
  let read = view;
  let depth = 0;
  for (; depth < keys.length; depth++) {
    if (isRefSentinel(written) || isResolvedReference(written)) {
      if (!isWrittenInline(read)) return { declaration, at: pathText(keys.slice(0, depth)), beyond: pathText(keys.slice(depth)) };
      written = read;
    }
    if (dynamicNode(written, "")) break;
    const next = memberOf(written, keys[depth]!);
    // What the rule's reading adds is written nowhere beneath this.
    if (next === undefined) break;
    written = next;
    read = memberOf(read, keys[depth]!);
  }
  return depth === 0 ? undefined : { declaration, at: pathText(keys.slice(0, depth)) };
}

function memberOf(value: unknown, key: string | number): unknown {
  return value !== null && typeof value === "object" ? (value as Record<string | number, unknown>)[key] : undefined;
}

function isWrittenInline(value: unknown): boolean {
  return value !== null && typeof value === "object" && (isGeneratedDeclaration(value) || isNamedInline(value));
}

/** Where a binding of a rule stands in the resource it is judged on, at the
 *  element `subject`: the resource itself, the element, an object around it
 *  or an element of its group. */
export function elementPlace(
  binding: string,
  index: number | undefined,
  subject: Pick<RuleSubject, "path" | "ancestors">,
  grouped: (index: number) => string | undefined,
): string | undefined {
  if (index === undefined) return binding === "self" ? "" : binding === "this" ? subject.path : undefined;
  return binding === "ancestors" ? subject.ancestors?.paths[index] : binding === "group" ? grouped(index) : undefined;
}

/** What a skipped rule says of the value it could not read, at its place in the
 *  declaration reported — or in `holder`, another one; by the rule's own
 *  spelling where nothing places it. */
export function unknownValueText({ path, what }: DynamicLeaf, place: Pick<UnknownValuePlace, "at" | "beyond"> | undefined, holder?: string): string {
  const unknown =
    "which is not known until the resource is created. Reported rather than dropped: a check whose coverage varies invisibly reads as passing.";
  if (!place) return `what it reads holds ${what} at '${path}', ${unknown}`;
  if (place.beyond === undefined) return `${holder ?? "the value"} holds ${what} at '${place.at}', ${unknown}`;
  return `what ${holder === undefined ? `'${place.at}' names` : `${holder} names at '${place.at}'`} holds ${what} at '${place.beyond}', ${unknown}`;
}
