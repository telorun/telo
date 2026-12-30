/**
 * The single reader for `x-telo-resource-rules` — a kind declaring, as data,
 * relationships between the fields of one resource that JSON Schema cannot
 * state: an index naming a column its table does not declare, a foreign key
 * whose two sides differ in length, a rename whose source is still declared.
 *
 * The predicate is CEL over `self` (the whole resource), `this` (the element
 * under test), with `in:` `ancestors` (every object around it) and, with `coReferrers:` / `coDeclared:`, `coReferrers` /
 * `coDeclared`, so correlating two
 * collections is a comprehension closure rather than a path language with
 * wildcard bindings to design. `in:` names the
 * collection to iterate and IS the diagnostic anchor: iterating what the pointer
 * names is what makes a reported path exist by construction. `reachable:`
 * iterates instead the declarations references of a kind name, found by a walk
 * through other resources (`reachable-walk.ts`), each anchored at its reference,
 * and binds `walked`: whether the walk itself enters that declaration.
 *
 * Vocabulary borrowed from `Telo.JsonSchema.rules` — `condition` true when the
 * rule HOLDS, the subject bound as `this`, plus `code` and `message` — because
 * two CEL rule vocabularies with opposite polarity is a trap an author falls
 * into once per rule. The two mechanisms stay separate: a `Telo.JsonSchema` rule
 * runs at dispatch against a value, this one at `telo check` against a manifest.
 *
 * Lenient by design, the `ref-slot.ts` precedent: anything unreadable here reads
 * as absent, and `validate-resource-rules.ts` is the strict half that reports it.
 *
 * Browser-safe: no Node built-ins.
 */
import { childNodes, type CelNode } from "@telorun/cel";
import { readRuleKinds, type RuleKinds } from "./rule-kinds.js";
import {
  CEL_ENGINE,
  EACH_SEGMENT,
  ELEMENT_SEGMENT,
  PRESENCE_SEGMENT,
  INDEX_SEGMENT,
  isRefSentinel,
  isTaggedSentinel,
} from "@telorun/templating";
import {
  crossingPlace,
  kindPlaces,
  placeAt,
  pointerPlaces,
  READS_IDENTITY,
  READS_WHOLE,
  READS_WHOLE_THROUGH_SHAPES,
  throughShapes,
  type ReadKeys,
  type ReferentPlace,
  type ReferentReads,
  type ReferrerReads,
} from "./read-place.js";
import { isRefSlot, isRefUse, readRefSlot, type RefUse } from "./ref-slot.js";
import { readRuleMessage, ruleReadPrograms, type RuleMessage } from "./rule-condition.js";
import { declarationIdentityOf, isBoundDeclaration, isComparableTag, unboundFailureOf } from "./rule-binding-marks.js";
import { writtenSchemaOf } from "./rule-shape-view.js";
import { tagSampleOf } from "./rule-tag-type.js";
import { isStepSlot } from "./step-slot.js";
import type { PeerBindingFailure } from "./peer-binding.js";
import { appendConcreteKey, concretePathOf, joinConcretePath, type ResourceDefinition } from "@telorun/sdk";
import { authorSchemaChain, type DefResolver } from "./extends-resolution.js";
import { RESOURCE_RULES_ANNOTATION } from "./rule-inheritance.js";

export { RESOURCE_RULES_ANNOTATION };

export type ResourceRuleSeverity = "error" | "warning";

export interface ResourceRule {
  /** JSON Pointer to the collection to iterate — or, with `*` and repeated
   *  groups ({@link parseRulePointer}), to every collection it names. Absent =
   *  the whole-resource form, which reports at the resource rather than at an
   *  element. */
  readonly in?: string;
  /** JSON Pointers to this kind's own reference slots whose declarations the
   *  condition reads in place of the references, resolved one level — a single
   *  slot becomes the declaration it names, a collection its entries resolved;
   *  a repeated group, as `in:` writes one, reaches every level of a tree.
   *  Opt-in, because rewriting `self` for every rule would change what existing
   *  rules read. */
  readonly resolve?: readonly string[];
  /** JSON Pointer to ONE reference slot of this kind. Binds `coReferrers`: every
   *  other declaration judged by this rule whose slot there resolves to the
   *  declaration `self`'s does, each with its references resolved one level. */
  readonly coReferrers?: string;
  /** Binds `coDeclared`: every other declaration of the same module judged by
   *  this rule, each with its references resolved one level. */
  readonly coDeclared?: true;
  /** Iterates, as `this`, the declaration every reference of `kind` at a slot
   *  of use `use` names, reachable from the resource through slots — and step
   *  `invoke:` targets, of use `call` — whose use is in `through`. Exclusive
   *  with `in:`. */
  readonly reachable?: ReachableSpec;
  /** Binds `kinds`: named lists of canonical kinds `satisfies` asks about. */
  readonly kinds?: RuleKinds;
  /** CEL source answering the keys an element of `in:` is grouped by. Binds
   *  `group`: every element sharing at least one key with `this`, itself
   *  included, in written order (`rule-group.ts`). */
  readonly groupBy?: string;
  /** CEL source. TRUE when the rule holds. */
  readonly condition: string;
  /** The rule's own name, carried in `data.rule`. Never a diagnostic code —
   *  every violation reports under the analyzer-owned envelope. */
  readonly code: string;
  /** Text, or `!interpolate` text whose holes read the condition's bindings. */
  readonly message: RuleMessage;
  readonly severity: ResourceRuleSeverity;
  /** Position in the annotation array — the anchor for a declaration defect. */
  readonly index: number;
}

/** What a `reachable:` rule walks: `kind` canonical once its declaring scope
 *  has resolved it. */
export interface ReachableSpec {
  readonly kind: string;
  readonly use: RefUse;
  readonly through: readonly RefUse[];
}

/** A well-formed `reachable:` value, or `undefined`. */
export function readReachable(value: unknown): ReachableSpec | undefined {
  if (!isObject(value) || typeof value.kind !== "string" || value.kind.length === 0) return undefined;
  if (!isRefUse(value.use)) return undefined;
  const through = value.through;
  if (!Array.isArray(through) || through.length === 0 || !through.every(isRefUse)) return undefined;
  return { kind: value.kind, use: value.use, through: through as RefUse[] };
}

/** Whether a node carries resource rules. */
export function hasResourceRules(node: Record<string, unknown>): boolean {
  return Array.isArray(node[RESOURCE_RULES_ANNOTATION]);
}

/**
 * `node` with each rule's `reachable.kind` mapped through `map` — a copy, or the
 * node itself when nothing maps: the `withReferrerRuleKinds` mirror, canonical
 * on every registered copy, and a kind resolving to nothing kept as written for
 * the caller to report.
 */
export function withReachableRuleKinds<T extends Record<string, unknown>>(
  node: T,
  map: (kind: string, index: number) => string | undefined,
): T {
  const raw = node[RESOURCE_RULES_ANNOTATION];
  if (!Array.isArray(raw)) return node;
  let rules: unknown[] | undefined;
  raw.forEach((entry, index) => {
    if (!isObject(entry) || !isObject(entry.reachable) || typeof entry.reachable.kind !== "string") return;
    const kind = map(entry.reachable.kind, index);
    if (kind !== undefined && kind !== entry.reachable.kind) {
      (rules ??= [...raw])[index] = { ...entry, reachable: { ...entry.reachable, kind } };
    }
  });
  return rules ? { ...node, [RESOURCE_RULES_ANNOTATION]: rules } : node;
}

/** One element a rule is evaluated against. */
export interface RuleSubject {
  /** Dotted/bracketed path from the resource root, for `data.path`. */
  readonly path: string;
  readonly value: unknown;
  /** Present when the collection is a map: the entry's key. */
  readonly key?: string;
  /** What stands around the element, where it was asked for: one list for
   *  every element of a collection. */
  readonly ancestors?: RuleAncestors;
  /** Present when the pointer reached a value known only once the resource is
   *  created — the collection itself, or a container on the way to it: the
   *  rule cannot run there, and the skip is reported. */
  readonly dynamic?: DynamicLeaf;
}

/** Every object around an element, the resource first and the nearest last,
 *  lists left out — each the object the resource holds, never a copy. */
export interface RuleAncestors {
  readonly values: readonly unknown[];
  /** Where each stands in the resource, `""` for the resource itself. */
  readonly paths: readonly string[];
}

/** The objects around a place, nearest first, each link shared by every place
 *  beneath it. */
interface Enclosing {
  readonly value: unknown;
  readonly path: string;
  readonly outer?: Enclosing;
}

function ancestorsOf(nearest: Enclosing | undefined): RuleAncestors {
  const values: unknown[] = [];
  const paths: string[] = [];
  for (let at = nearest; at; at = at.outer) {
    values.push(at.value);
    paths.push(at.path);
  }
  return { values: values.reverse(), paths: paths.reverse() };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** True for a node the loader produced from a `!cel` tag.
 *  Both markers are tested because they are not always both present: a
 *  registered definition's schema reaches the analyzer with `call` and
 *  `__compiled` dropped, keeping only `__tagged` + `source`. Testing one would
 *  make a rule readable on some paths and invisible on others.
 *
 *  A tagged sentinel of ANOTHER engine is not one. `__tagged` marks every tag
 *  the loader parses — `!ref` above all — so testing it alone read a reference
 *  as an expression: a column whose `type:` holds a `!ref` skipped every rule
 *  that touched `self.columns`, and said "the value holds a CEL expression" about
 *  a manifest containing none. A reference names a declaration and is a
 *  perfectly comparable value; what a rule cannot compare is a value COMPUTED at
 *  create time, which is what this predicate exists to find. */
function isCelNode(value: unknown): value is { source?: unknown } {
  if (!isObject(value)) return false;
  if (value.__compiled === true) return true;
  return value.__tagged === true && value.engine === CEL_ENGINE;
}

/** The engine of a non-CEL tagged sentinel — a `!ref`, an `!include-*` — or
 *  `undefined`. A reference is comparable and never blocks a rule; the other
 *  tags hold a value only known once the resource is created, so they do, and
 *  the diagnostic has to name the tag rather than claim CEL. */
export function deferredTagOf(value: unknown): string | undefined {
  if (!isTaggedSentinel(value) || isRefSentinel(value)) return undefined;
  return value.engine === CEL_ENGINE ? undefined : value.engine;
}

/**
 * True when a condition was written with the `!cel` tag.
 *
 * The readers stay lenient and take a bare string — a rule still runs either
 * way. What an untagged condition loses is everything outside evaluation: to the
 * editor's colouring, completion and hover it is a plain string, so a rule author
 * writes CEL with no help and gets none of the checks a `!cel` scalar gets.
 * Losing that silently is exactly what a strict half exists to move earlier, so
 * the tag is reported by the strict halves and never enforced by the readers.
 */
export function isTaggedCondition(value: unknown): boolean {
  return isCelNode(value);
}

/** A precompiled `!cel` node keeps its author-written text on `source`; a plain
 *  string is taken verbatim so a rule reads the same however the loader was
 *  configured (a round-trip view runs with `compile` off). */
export function celSourceOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (isCelNode(value) && typeof value.source === "string") return value.source;
  return undefined;
}

/** A rule's `groupBy:` as its CEL source; `null` for one the rule cannot run
 *  with — malformed, or beside no `in:`. */
export function readGroupBy(rule: Readonly<Record<string, unknown>>): string | undefined | null {
  if (rule.groupBy === undefined) return undefined;
  return (rule.in === undefined ? undefined : celSourceOf(rule.groupBy)) || null;
}

/** The annotation exactly as written, for the strict half. `undefined` when the
 *  kind declares none; a non-array is returned as-is so the shape can be
 *  reported rather than silently skipped. */
export function readRawResourceRules(schema: unknown): unknown {
  if (!isObject(schema)) return undefined;
  return schema[RESOURCE_RULES_ANNOTATION];
}

/** Every rule this kind declares that is well-formed enough to run. */
export function readResourceRules(schema: unknown): ResourceRule[] {
  const raw = readRawResourceRules(schema);
  if (!Array.isArray(raw)) return [];
  const rules: ResourceRule[] = [];
  raw.forEach((entry, index) => {
    if (!isObject(entry)) return;
    const condition = celSourceOf(entry.condition);
    const { code } = entry;
    const message = readRuleMessage(entry.message);
    if (!condition || typeof code !== "string" || !message) return;
    if (code.length === 0) return;
    const severity = entry.severity === "warning" ? "warning" : "error";
    if (entry.severity !== undefined && entry.severity !== "warning" && entry.severity !== "error") {
      return;
    }
    const pointer = entry.in;
    if (pointer !== undefined && typeof pointer !== "string") return;
    const resolve = entry.resolve;
    if (
      resolve !== undefined &&
      !(Array.isArray(resolve) && resolve.every((p) => typeof p === "string" && unfoldOnce(p)))
    ) {
      return;
    }
    const coReferrers = entry.coReferrers;
    if (coReferrers !== undefined && !isSlotPointer(coReferrers)) return;
    if (entry.coDeclared !== undefined && entry.coDeclared !== true) return;
    const reachable = entry.reachable === undefined ? undefined : readReachable(entry.reachable);
    if (entry.reachable !== undefined && (!reachable || pointer !== undefined)) return;
    const kinds = entry.kinds === undefined ? undefined : readRuleKinds(entry.kinds);
    if (entry.kinds !== undefined && !kinds) return;
    const groupBy = readGroupBy(entry);
    if (groupBy === null) return;
    rules.push({
      ...(pointer === undefined ? {} : { in: pointer }),
      ...(resolve === undefined ? {} : { resolve: resolve as string[] }),
      ...(coReferrers === undefined ? {} : { coReferrers: coReferrers as string }),
      ...(entry.coDeclared === true ? { coDeclared: true as const } : {}),
      ...(reachable === undefined ? {} : { reachable }),
      ...(kinds === undefined ? {} : { kinds }),
      ...(groupBy === undefined ? {} : { groupBy }),
      condition,
      code,
      message,
      severity,
      index,
    });
  });
  return rules;
}

/** The rules one definition of an `extends` chain declares itself. */
export interface DeclaredResourceRules {
  readonly declarer: ResourceDefinition;
  readonly rules: readonly ResourceRule[];
}

/**
 * The rules a kind's resources are judged by, grouped by the definition that
 * declares them, ancestors first — the chain `effectiveAuthorSchema` joins, with
 * each rule's `index` its place in its own declarer's annotation, which is where
 * a defect in it is reported. A code already inherited is not read again.
 */
export function declaredResourceRules(
  definition: ResourceDefinition,
  resolve: DefResolver,
): DeclaredResourceRules[] {
  const seen = new Set<string>();
  const out: DeclaredResourceRules[] = [];
  for (const declarer of authorSchemaChain(definition, resolve)) {
    const rules = readResourceRules(declarer.schema).filter((rule) => !seen.has(rule.code));
    for (const rule of rules) seen.add(rule.code);
    if (rules.length > 0) out.push({ declarer, rules });
  }
  return out;
}

/** Whether `value` is a JSON Pointer naming a member, never the root — the
 *  shape a `coReferrers:` slot pointer takes. */
export function isSlotPointer(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value !== "/" && pointerSegments(value) !== undefined;
}

/** Split a JSON Pointer into its unescaped segments. `/` alone is the root. */
export function pointerSegments(pointer: string): string[] | undefined {
  if (pointer === "" || pointer === "/") return [];
  if (!pointer.startsWith("/")) return undefined;
  return pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/**
 * One step of a rule's `in:` pointer: a key, `*` (every item of a list or value
 * of a map), or a group of steps repeated zero or more times — the repeated-group
 * form of the eval-path grammar (`content(.children[*])*`), spelled as pointer
 * segments, with `|` between alternatives. A group is how one rule visits every
 * entry of a tree of unknown depth: a navigation's `items`, then the `items` of
 * each of their entries, repeated.
 */
export type RulePointerStep =
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "any" }
  | { readonly kind: "repeat"; readonly alternatives: readonly (readonly RulePointerStep[])[] };

/**
 * A rule's `in:` pointer as steps; `undefined` when it is not one. A key cannot
 * hold `(`, `)` or `|`, which the grammar reads; a group repeats a non-empty
 * list of steps, and groups nest.
 */
export function parseRulePointer(pointer: string): RulePointerStep[] | undefined {
  if (pointer === "" || pointer === "/") return [];
  let at = 0;
  const steps = (closing: boolean): RulePointerStep[] | undefined => {
    const out: RulePointerStep[] = [];
    while (at < pointer.length) {
      const c = pointer[at]!;
      if (c === ")" || c === "|") return closing ? out : undefined;
      if (c === "(") {
        at++;
        const alternatives: RulePointerStep[][] = [];
        for (;;) {
          const alternative = steps(true);
          if (!alternative || alternative.length === 0) return undefined;
          alternatives.push(alternative);
          if (pointer[at] === "|") {
            at++;
            continue;
          }
          if (pointer.startsWith(")*", at)) {
            at += 2;
            break;
          }
          return undefined;
        }
        out.push({ kind: "repeat", alternatives });
        continue;
      }
      if (c !== "/") return undefined;
      at++;
      let end = at;
      while (end < pointer.length && !"/()|".includes(pointer[end]!)) end++;
      const raw = pointer.slice(at, end);
      at = end;
      out.push(raw === "*" ? { kind: "any" } : { kind: "key", key: raw.replace(/~1/g, "/").replace(/~0/g, "~") });
    }
    return closing ? undefined : out;
  };
  const parsed = steps(false);
  return parsed && at === pointer.length ? parsed : undefined;
}

/** A parsed pointer holding no group, written back as a JSON Pointer. */
function plainPointer(steps: readonly RulePointerStep[]): string {
  return steps
    .map((step) => (step.kind === "key" ? `/${step.key.replace(/~/g, "~0").replace(/\//g, "~1")}` : "/*"))
    .join("");
}

/**
 * The plain pointers (`*` kept) a pointer with repeated groups stands for: each
 * group taken zero times, and once more for as long as `repeats` — asked with
 * the pointer of the place the group would start from and how many groups were
 * taken on the way — allows. A pointer with no group is itself; `undefined` for
 * one that is not a pointer.
 */
export function unfoldRulePointer(
  pointer: string,
  repeats: (from: string, taken: number) => boolean,
): string[] | undefined {
  if (!/[()|]/.test(pointer)) return pointerSegments(pointer) ? [pointer] : undefined;
  const steps = parseRulePointer(pointer);
  if (!steps) return undefined;
  const out = new Set<string>();
  const unfold = (rest: readonly RulePointerStep[], prefix: readonly RulePointerStep[], taken: number): void => {
    const at = rest.findIndex((step) => step.kind === "repeat");
    if (at === -1) {
      out.add(plainPointer([...prefix, ...rest]));
      return;
    }
    const group = rest[at] as Extract<RulePointerStep, { kind: "repeat" }>;
    const before = [...prefix, ...rest.slice(0, at)];
    const after = rest.slice(at + 1);
    unfold(after, before, taken);
    if (taken >= MAX_REPEAT_DEPTH || !repeats(plainPointer(before), taken)) return;
    for (const alternative of group.alternatives) unfold([...alternative, group, ...after], before, taken + 1);
  };
  unfold(steps, [], 0);
  return [...out];
}

/** A pointer's unfoldings with each group taken at most once — what a
 *  declaration check and a read report judge, a group's every level being the
 *  same schema. */
export function unfoldOnce(pointer: string): string[] | undefined {
  return unfoldRulePointer(pointer, (_, taken) => taken < 1);
}

/**
 * A `resolve:` pointer as the plain pointers it names in `value`: a group taken
 * as many times as the value's own data holds another level of it. A group
 * repeats over the resource's own data, never inside a declaration a reference
 * names — which the declaration check holds a kind to.
 */
export function resolvePointersIn(value: unknown, pointer: string): string[] | undefined {
  return unfoldRulePointer(pointer, (from) =>
    placesAlong([{ value, path: "" }], parseRulePointer(from) ?? []).some(
      (place) =>
        !place.dynamic &&
        !!place.value &&
        typeof place.value === "object" &&
        !isTaggedSentinel(place.value) &&
        !isCelNode(place.value),
    ),
  );
}

/** Whether a parsed pointer names one place only: no `*` and no group. */
function namesOnePlace(steps: readonly RulePointerStep[]): boolean {
  return steps.every((step) => step.kind === "key");
}

/** A place a pointer reaches in a value, with the path that names it. A place
 *  holding a value known only at creation is carried on unchanged through every
 *  later step: what lies beneath it is unknown. */
interface PointerPlace {
  readonly value: unknown;
  readonly path: string;
  readonly dynamic?: DynamicLeaf;
  /** The objects around it, where they are asked for. */
  readonly within?: Enclosing;
}

/** What encloses the places beneath `place`. */
function enclosingBeneath({ value, path, within }: PointerPlace): Enclosing | undefined {
  return isObject(value) ? { value, path, ...(within ? { outer: within } : {}) } : within;
}

/** A key or index appended to a diagnostic path. */
function joinPath(base: string, key: string | number): string {
  if (typeof key === "number" || /^\d+$/.test(key)) return `${base}[${key}]`;
  return appendConcreteKey(base, key);
}

/** The deepest a repeated group is followed into a value. A manifest is a tree,
 *  so this only bounds a value that is not one. */
const MAX_REPEAT_DEPTH = 64;

/**
 * Every place `steps` reaches from each of `from`, in order, each once — two
 * alternatives of a group reaching one place yield it once.
 *
 * A step never looks inside a tagged value (`!cel`, an embed, a `!ref`) or a
 * compiled one: a value known only at creation becomes a `dynamic` place that
 * every later step carries unchanged, and a reference is no container.
 * `enclosed` records on each place the objects around it.
 */
function placesAlong(from: readonly PointerPlace[], steps: readonly RulePointerStep[], enclosed = false): PointerPlace[] {
  let places = [...from];
  for (const step of steps) {
    const next: PointerPlace[] = [];
    const seen = new Set<string>();
    const reach = (place: PointerPlace) => {
      if (seen.has(place.path)) return;
      seen.add(place.path);
      next.push(place);
    };
    for (const place of places) {
      const { value, path } = place;
      let within: Enclosing | undefined;
      const child = (held: unknown, at: string) => {
        const dynamic = dynamicNode(held, at);
        if (enclosed) within ??= enclosingBeneath(place);
        reach({ value: held, path: at, ...(dynamic ? { dynamic } : {}), ...(within ? { within } : {}) });
      };
      if (place.dynamic) {
        reach(place);
        continue;
      }
      if (isTaggedSentinel(value) || isCelNode(value)) continue;
      if (step.kind === "key") {
        if (Array.isArray(value)) {
          const index = Number(step.key);
          if (Number.isInteger(index) && value[index] !== undefined) child(value[index], joinPath(path, index));
        } else if (isObject(value) && value[step.key] !== undefined) {
          child(value[step.key], joinPath(path, step.key));
        }
      } else if (step.kind === "any") {
        if (Array.isArray(value)) value.forEach((item, index) => child(item, joinPath(path, index)));
        else if (isObject(value)) {
          for (const [key, item] of Object.entries(value)) child(item, joinPath(path, key));
        }
      } else {
        let frontier: PointerPlace[] = [place];
        reach(place);
        for (let depth = 0; frontier.length > 0 && depth < MAX_REPEAT_DEPTH; depth++) {
          frontier = step.alternatives
            .flatMap((alternative) => placesAlong(frontier, alternative, enclosed))
            .filter((reached) => !seen.has(reached.path));
          frontier.forEach(reach);
          // A dynamic place has nothing beneath it to repeat into.
          frontier = frontier.filter((reached) => !reached.dynamic);
        }
      }
    }
    places = next;
  }
  return places;
}

/** Navigate a pointer within a value, stopping at anything that is not a plain
 *  container. Returns `undefined` for a pointer that does not resolve — which a
 *  resource legitimately produces by omitting an optional collection. */
export function resolvePointer(value: unknown, pointer: string): unknown {
  const segments = pointerSegments(pointer);
  if (!segments) return undefined;
  let current: unknown = value;
  for (const segment of segments) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
    } else if (isObject(current)) {
      current = current[segment];
    } else {
      return undefined;
    }
    if (current === undefined) return undefined;
  }
  return current;
}

/** Path prefix for a pointer, in the dotted/bracketed spelling diagnostics use
 *  (`foreignKeys[0].references`), so `data.path` is one grammar throughout. */
export function pointerToPath(pointer: string): string {
  const segments = pointerSegments(pointer) ?? [];
  return concretePathOf(segments.map((segment) => (/^\d+$/.test(segment) ? Number(segment) : segment)));
}

/**
 * The elements a rule iterates. An array yields one subject per item, a map one
 * per entry with its key bound; a collection that is absent yields none, which
 * is a rule that had nothing to say rather than a rule that failed. A
 * collection known only once the resource is created — an expression at the
 * pointer or above it — yields one subject carrying `dynamic`, which the rule
 * reports as skipped.
 *
 * A scalar at a single pointer is `undefined` — not an empty list — because that
 * is a declaration defect the strict half reports, and an empty list would hide
 * it. A pattern is checked by the strict half only for reaching a declared
 * collection, which a place of it holding something else in this resource does
 * not contradict: that place contributes nothing, as an absent one does, and
 * schema validation reports the value.
 *
 * With `enclosed`, each element carries what stands around it, for a rule
 * reading `ancestors`; a rule that reads none records nothing.
 */
export function resolveRuleSubjects(
  config: unknown,
  pointer: string,
  enclosed = false,
): RuleSubject[] | undefined {
  const steps = parseRulePointer(pointer);
  if (!steps) return [];
  const one = namesOnePlace(steps);
  const subjects: RuleSubject[] = [];
  for (const place of placesAlong([{ value: config, path: "" }], steps, enclosed)) {
    if (place.dynamic) {
      subjects.push({ path: place.path, value: place.value, dynamic: place.dynamic });
      continue;
    }
    if (place.value === null || isTaggedSentinel(place.value)) continue;
    const each = subjectsOf(place.value, place.path);
    if (!each) {
      if (one) return undefined;
      continue;
    }
    if (enclosed && each.length > 0) {
      const ancestors = ancestorsOf(enclosingBeneath(place));
      for (const subject of each) subjects.push({ ...subject, ancestors });
    } else subjects.push(...each);
  }
  return subjects;
}

/** Whether an expression of a rule names `ancestors`. */
export function readsAncestors(
  rule: { readonly condition: string; readonly groupBy?: string; readonly message?: RuleMessage },
  moduleNames?: ReadonlySet<string>,
): boolean {
  const names = (node: CelNode): boolean => (node.kind === "ident" && node.name === "ancestors") || childNodes(node).some(names);
  return ruleReadPrograms(rule, moduleNames).some((program) => names(program.root));
}

/** The elements of one collection, or `undefined` for a value that is none. */
function subjectsOf(collection: unknown, base: string): RuleSubject[] | undefined {
  if (Array.isArray(collection)) {
    return collection.map((value, index) => ({ path: `${base}[${index}]`, value }));
  }
  if (isObject(collection)) {
    return Object.entries(collection).map(([key, value]) => ({
      path: appendConcreteKey(base, key),
      value,
      key,
    }));
  }
  return undefined;
}

/** The first leaf a rule cannot compare, and what it is. `what` is a noun
 *  phrase the diagnostic quotes verbatim, because "a CEL expression" printed
 *  over an `!include-bytes` embed sends its author looking for an expression
 *  that is not there. */
export interface DynamicLeaf {
  readonly path: string;
  readonly what: string;
  /** Set when what is read is a member a rule binding could not bind: the rule
   *  is reported unbound, for that reason, rather than skipped. */
  readonly failure?: PeerBindingFailure;
}

/** The first member a binding could not bind inside a value read. `identity`:
 *  the value is only compared, so a declaration inside it is its identity. */
function findUnboundMember(value: unknown, identity = false, seen = new Set<object>()): PeerBindingFailure | undefined {
  value = writtenSchemaOf(value);
  if (!value || typeof value !== "object" || seen.has(value as object)) return undefined;
  seen.add(value as object);
  const own = unboundFailureOf(value);
  if (own) return own;
  if (identity && declarationIdentityOf(value) !== undefined) return undefined;
  for (const child of Array.isArray(value) ? value : Object.values(value as Record<string, unknown>)) {
    const found = findUnboundMember(child, identity, seen);
    if (found) return found;
  }
  return undefined;
}

/** Classify ONE node, without descending. Exported because a caller that draws
 *  its own bound on how far to look (`peer-binding`'s top-level-scalar scan)
 *  must classify by the same rule as the recursive walk, or a `!ref` is a
 *  reference to one of them and an expression to the other. */
export function dynamicNode(value: unknown, path: string): DynamicLeaf | undefined {
  const at = path || "(value)";
  if (isCelNode(value)) return { path: at, what: "a CEL expression" };
  const tag = deferredTagOf(value);
  return tag ? { path: at, what: `an !${tag} embed` } : undefined;
}

/**
 * The first leaf inside a value whose contents are not known until the resource
 * is created, or `undefined` when every leaf is literal. A rule reading one
 * would be comparing against a placeholder, so the subject is skipped — and the
 * skip is reported, never silent.
 *
 * A `!ref` is NOT one of them. It is a tagged sentinel like `!cel`, and testing
 * `__tagged` alone read every reference as an expression: a column whose `type:`
 * holds a `!ref` switched off every rule touching `self.columns` and reported a
 * CEL expression in a manifest containing none. A reference names a declaration
 * — a value a rule compares perfectly well, and the one peer rules are built on.
 *
 * Stops at nested inline `{ kind }` declarations for the reason every other walk
 * does: that CEL belongs to the nested kind, evaluated in its own scope.
 */
export function findDynamicLeaf(value: unknown, base = "", whole = false, identity = false): DynamicLeaf | undefined {
  value = writtenSchemaOf(value);
  if (isObject(value)) {
    if (isComparableTag(value)) return undefined;
    // Only compared, a declaration is its identity: what it holds decides nothing.
    if (identity && declarationIdentityOf(value) !== undefined) return undefined;
    const own = dynamicNode(value, base);
    if (own) return own;
    // A declaration a rule binding resolved, read whole otherwise, is read with
    // everything it holds, nested declarations included.
    const deep = whole || isBoundDeclaration(value);
    if (typeof value.kind === "string" && base !== "" && !deep) return undefined;
    for (const [key, child] of Object.entries(value)) {
      const found = findDynamicLeaf(child, appendConcreteKey(base, key), deep, identity);
      if (found) return found;
    }
    return undefined;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = findDynamicLeaf(value[i], `${base}[${i}]`, whole, identity);
      if (found) return found;
    }
  }
  return undefined;
}

/** A node a condition reads, with the chain that reached it spelled as a path
 *  (`self.routes[1].path`). */
export interface ReadNode {
  readonly node: unknown;
  readonly path: string;
  /** Whether the node is what the chain names; else one on the way to it, past
   *  which nothing is known. */
  readonly reached: boolean;
}

/**
 * The nodes a condition actually READS, resolved against the resource and the
 * element under test — the input to the dynamic-leaf check.
 *
 * Scanning the whole subject instead would make the check useless in exactly
 * the shape it matters most: a resource-wide rule takes the whole resource as
 * its subject, so one unrelated `!cel` anywhere (a `version:` read from
 * `module.version`, which is the conventional spelling) would switch off every
 * such rule. Chains are parsed, never lexed, so a name inside a string literal
 * reads nothing.
 *
 * A chain stops at a computed index (`INDEX_SEGMENT`): what it selects is not
 * known statically, so the node reached so far is what gets checked — the
 * over-approximating direction, which errs toward skipping rather than toward
 * evaluating a placeholder.
 *
 * `EACH_SEGMENT` is a comprehension's iteration variable: the rest of the chain
 * is read on every element of the collection reached so far. A chain ENDING
 * there is a collection that is only iterated — none of its elements is read,
 * and only a collection that is itself not known until creation counts.
 * `ELEMENT_SEGMENT` after it reads each element whole — over a list; over a map
 * the variable is a KEY, so the values are not read and a map whose values are
 * not yet known still serves a condition about its keys.
 */
export function readNodes(
  chains: readonly (readonly string[])[],
  /** The bindings in scope, by name — `self`/`this`/`key` for a resource rule,
   *  `self`/`referrer` for a referrer rule. A chain rooted at a name that is not
   *  bound reads nothing. */
  roots: Record<string, unknown>,
  /** Lists each element a chain reads whole, not the list holding them. */
  elements = false,
): ReadNode[] {
  const nodes: ReadNode[] = [];
  const walk = (start: unknown, chain: readonly string[], from: number, at: string): void => {
    let current = start;
    let path = at;
    let reached = true;
    for (let i = from; i < chain.length; i++) {
      const segment = chain[i]!;
      // A member a binding could not bind is read the moment anything is read
      // through it.
      // A value not known until creation is read whole by any member read
      // through it: what its sentinel holds is no member of the value.
      if (unboundFailureOf(current) || dynamicNode(current, path) || segment === INDEX_SEGMENT) {
        reached = false;
        break;
      }
      // A presence test depends on the keys of the owner of its member: on the
      // owner's value only when the owner is itself not yet known.
      if (chain[i + 1] === PRESENCE_SEGMENT) {
        if (dynamicNode(current, path)) nodes.push({ node: current, path, reached: true });
        return;
      }
      if (segment === EACH_SEGMENT) {
        if (i === chain.length - 1) return;
        const whole = chain[i + 1] === ELEMENT_SEGMENT;
        if (Array.isArray(current)) {
          // Each element whole is the list whole, which stops at a nested declaration.
          if (whole && elements) current.forEach((node, index) => nodes.push({ node, path: `${path}[${index}]`, reached: true }));
          else if (whole) nodes.push({ node: current, path, reached: true });
          else current.forEach((item, index) => walk(item, chain, i + 1, `${path}[${index}]`));
        } else if (isObject(current) && !whole) {
          for (const [key, item] of Object.entries(current)) {
            walk(item, chain, i + 1, appendConcreteKey(path, key));
          }
        }
        return;
      }
      if (Array.isArray(current)) {
        const index = Number(segment);
        current = Number.isInteger(index) ? current[index] : undefined;
        path = `${path}[${segment}]`;
      } else if (isObject(current)) {
        current = current[segment];
        path = appendConcreteKey(path, segment);
      } else {
        current = undefined;
      }
      if (current === undefined) return;
    }
    if (current !== undefined) nodes.push({ node: current, path, reached });
  };
  for (const chain of chains) {
    const root = chain[0];
    if (root === undefined || !(root in roots) || roots[root] === undefined) continue;
    walk(roots[root], chain, 1, root);
  }
  return nodes;
}

/** The first leaf a condition reads that is not known until the resource is
 *  created, named by the chain that reads it. */
export const findDynamicRead = (
  chains: readonly (readonly string[])[],
  roots: Record<string, unknown>,
  identityReads?: readonly (readonly string[])[],
  typeReads?: readonly (readonly string[])[],
): DynamicLeaf | undefined => dynamicReadFinder(chains, identityReads, typeReads)(roots);

/**
 * {@link findDynamicRead} for a condition evaluated over many elements. What a
 * chain finds under a root is settled once per root, so
 * each element reads what stands at `this` and never the resource again.
 */
export function dynamicReadFinder(
  chains: readonly (readonly string[])[],
  /** The chains a condition reads only as an operand of `==`, `!=` or `in`
   *  (`CompiledRule.identityReads`): a declaration there is its identity. */
  identityReads: readonly (readonly string[])[] = [],
  /** The chains it reads only to ask `type(…)` (`CompiledRule.typeReads`): a tag
   *  that fixes the type of its value answers for it. */
  typeReads: readonly (readonly string[])[] = [],
): (roots: Record<string, unknown>) => DynamicLeaf | undefined {
  const compared = new Set(identityReads.map((chain) => JSON.stringify(chain)));
  const asked = new Set(typeReads.map((chain) => JSON.stringify(chain)));
  const isIn = (from: ReadonlySet<string>) => (chain: readonly string[]) => from.has(JSON.stringify(chain));
  interface Read {
    readonly chain: readonly string[];
    readonly identity: boolean;
    readonly type: boolean;
    /** What it finds under each root it was asked about. */
    readonly under: WeakMap<object, { readonly found: DynamicLeaf | undefined }>;
  }
  const reads: Read[] = [
    ...chains.filter((chain) => !isIn(compared)(chain) && !isIn(asked)(chain)).map((chain) => ({ chain, identity: false, type: false, under: new WeakMap() })),
    ...chains.filter(isIn(compared)).map((chain) => ({ chain, identity: true, type: false, under: new WeakMap() })),
    ...chains.filter(isIn(asked)).map((chain) => ({ chain, identity: false, type: true, under: new WeakMap() })),
  ];
  return (roots) => {
    for (const read of reads) {
      const root = read.chain[0] === undefined ? undefined : roots[read.chain[0]];
      // Nothing under a plain value is unknown.
      if (root === null || typeof root !== "object") continue;
      let under = read.under.get(root);
      if (!under) read.under.set(root, (under = { found: dynamicUnder(read, roots) }));
      if (under.found) return under.found;
    }
    return undefined;
  };
}

/** The first leaf one chain reads that is not known until the resource is created. */
function dynamicUnder(
  { chain, identity, type }: { readonly chain: readonly string[]; readonly identity: boolean; readonly type: boolean },
  roots: Record<string, unknown>,
): DynamicLeaf | undefined {
  for (const { node, path, reached } of readNodes([chain], roots, type)) {
    if (type && reached && tagSampleOf(node)) continue;
    const failure = findUnboundMember(node, identity);
    if (failure) return { path, what: "a member that could not be bound", failure };
    const leaf = findDynamicLeaf(node, "", false, identity);
    if (!leaf) continue;
    const own = dynamicNode(node, "") !== undefined;
    return { path: own ? path : joinConcretePath(path, leaf.path), what: leaf.what };
  }
  return undefined;
}

/** What a chain reads of each ancestor, every element and index in it a `*`: the
 *  member path and whether it ends in a presence test; undefined for a chain
 *  reading no member of one (`ruleChains` reads one taken whole as `self`). */
function ancestorRead(chain: readonly string[]): { path: string[]; presence: boolean } | undefined {
  if (chain[0] !== "ancestors" || chain.length < 3) return undefined;
  const presence = chain[chain.length - 1] === PRESENCE_SEGMENT;
  return {
    path: chain.slice(2, presence ? -1 : undefined).map((segment) => (segment === INDEX_SEGMENT || segment === EACH_SEGMENT ? "*" : segment)),
    presence,
  };
}

/**
 * The places of the resource a chain through `ancestors` reads, for a rule
 * whose collection is at `item`: the member it reaches in each object on the
 * way there. What lies past the collection's first wildcard is beneath the
 * collection, which the rule reads whole.
 */
export function ancestorPlaces(chain: readonly string[], item: readonly string[]): (string | number)[][] {
  const read = ancestorRead(chain);
  if (!read) return [];
  const member = read.presence && read.path.length > 1 ? read.path.slice(0, -1) : read.path;
  return Array.from({ length: concretePrefix(item).length + 1 }, (_, depth) => concretePrefix([...item.slice(0, depth), ...member]));
}

/** A chain through `group` as the one it reads of each element — `this` read
 *  the same way, whole where the list is; undefined where the list is only
 *  iterated. Any other chain is itself. */
function elementRead(chain: readonly string[]): readonly string[] | undefined {
  if (chain[0] !== "group") return chain;
  const element = chain[1];
  if (element === EACH_SEGMENT && chain.length === 2) return undefined;
  const one = element === EACH_SEGMENT || element === INDEX_SEGMENT || /^\d+$/.test(element ?? "");
  return one ? ["this", ...chain.slice(2)] : ["this"];
}

/** A rule as {@link ruleReferentReads} reads it: its expressions,
 *  and where `this` stands — the resource itself where it iterates nothing. */
export interface RuleReading {
  readonly condition: string;
  readonly groupBy?: string;
  readonly message?: RuleMessage;
  readonly in?: string;
}

/** The place a path of members names in a declaration. */
const memberPlace = (path: readonly string[]) =>
  placeAt([], `/${path.map((s) => s.replace(/~/g, "~0").replace(/\//g, "~1")).join("/")}`);

/**
 * What rules read in each declaration a `resolve:` pointer of `root` crosses
 * into — and, `atRoot`, in the declaration `root` names itself: which of its
 * members hold an expression, the rest of each pointer past a member, and the
 * member each read chain of a condition reaches past a place a pointer may
 * cross — the declaration whole where a chain reads it whole (a bare use, an
 * iteration, a presence test of its owner's keys). A `schema` read there is read
 * through the shapes it names (`rule-shape-view.ts`). Read wherever along a
 * pointer the reference stands, so the same places serve every hop.
 */
export function ruleReferentReads(
  rules: readonly RuleReading[],
  pointers: readonly string[],
  root: string,
  moduleNames?: ReadonlySet<string>,
  atRoot = false,
): ReferentReads {
  const crossings: string[][] = atRoot ? [[]] : [];
  for (const pointer of pointers) {
    const segments = pointerSegments(pointer) ?? [];
    for (let j = 1; j <= segments.length; j++) crossings.push(segments.slice(0, j));
  }
  const places = new Map<string, readonly (string | number)[]>();
  const readPlace = (keys: readonly (string | number)[]) => places.set(JSON.stringify(keys), keys);
  const meets = (a: string, b: string) => a === "*" || b === "*" || a === b;
  const wildcard = (segment: string) => (segment === INDEX_SEGMENT || segment === EACH_SEGMENT ? "*" : segment);
  for (const rule of rules) {
    // An unparseable condition is refused at the kind: it reads nothing.
    const programs = ruleReadPrograms(rule, moduleNames);
    let item: string[] = [];
    if (rule.in !== undefined) {
      const steps = parseRulePointer(rule.in);
      item = steps ? steps.map((step) => (step.kind === "key" ? step.key : "*")) : [];
    }
    for (const written of programs.flatMap((compiled) => compiled.chains)) {
      const chain = rule.groupBy === undefined ? written : elementRead(written);
      if (chain === undefined) continue;
      const ofAncestor = ancestorRead(chain);
      if (ofAncestor) {
        const { path, presence } = ofAncestor;
        // An ancestor stands in the resource, at any depth of its collection, so
        // the chain enters a declaration where its members end as a crossing does
        // — every prefix of a pointer being one, a value read whole above it too.
        for (const crossing of crossings) {
          for (let k = 1; k <= Math.min(path.length, crossing.length); k++) {
            const tail = crossing.slice(crossing.length - k);
            if (!tail.every((segment, i) => meets(path[i]!, segment))) continue;
            const rest = path.slice(k);
            if (rest.length === 0) {
              if (presence) continue;
              return READS_WHOLE_THROUGH_SHAPES;
            }
            const read = presence && rest.length > 1 ? rest.slice(0, -1) : rest;
            if (read[0] !== "*") readPlace(memberPlace(read));
          }
        }
        continue;
      }
      const base = chain[0] === root ? [] : chain[0] === "this" ? item : null;
      if (base === null) continue;
      const presence = chain[chain.length - 1] === PRESENCE_SEGMENT;
      // A presence test's path ends at the member it asks about.
      const path = [...base, ...chain.slice(1, presence ? -1 : undefined).map(wildcard)];
      for (const crossing of crossings) {
        const shared = Math.min(path.length, crossing.length);
        if (!path.slice(0, shared).every((segment, i) => meets(segment, crossing[i]!))) continue;
        // A test of the keys of what holds the reference reads nothing past it.
        if (presence && path.length <= crossing.length) continue;
        if (path.length <= crossing.length) return READS_WHOLE_THROUGH_SHAPES;
        const rest = path.slice(crossing.length);
        if (rest[0] === "*") continue;
        // The member asked about where its owner is the declaration crossed
        // into; the owner, whose value may be an expression, below it.
        const read = presence && rest.length > 1 ? rest.slice(0, -1) : rest;
        if (read[0] === "*") continue;
        readPlace(memberPlace(read));
      }
    }
  }
  for (const keys of pointerPlaces(pointers)) readPlace(keys);
  const out: ReferentPlace[] = [{ kind: "tagged", keys: [] }];
  for (const keys of places.values()) out.push({ kind: "value", keys });
  // A schema a rule reads is read through the shapes it names.
  const schema = [...places.values()].some((keys) => keys[0] === "schema");
  return schema ? throughShapes(() => out) : () => out;
}

/**
 * What a `coReferrers:` rule reads in each declaration referencing the one
 * `self`'s slot names — or a `coDeclared:` rule in each other declaration of
 * its module, `binding` naming which: every place its kind's schema may hold a reference at,
 * by identity — a co-referrer is bound with its references resolved — and,
 * with what each reference there names, every member its condition reads
 * through a co-referrer, or the whole declaration where it reads one whole.
 */
export function coReferrerReads(
  rule: { readonly condition: string; readonly message?: RuleMessage },
  moduleNames?: ReadonlySet<string>,
  binding: "coReferrers" | "coDeclared" = "coReferrers",
): ReferrerReads {
  const programs = ruleReadPrograms(rule, moduleNames);
  const members = new Set<string>();
  let whole = programs.length === 0;
  for (const chain of programs.flatMap((compiled) => compiled.chains)) {
    if (chain[0] !== binding || chain.length === 1) {
      if (chain[0] === binding) whole = true;
      continue;
    }
    const element = chain[1]!;
    const iterated = element === EACH_SEGMENT;
    if (!iterated && element !== INDEX_SEGMENT && !/^\d+$/.test(element)) {
      whole = true;
      continue;
    }
    // A range that is only iterated reads none of its elements.
    if (chain.length === 2) {
      if (!iterated) whole = true;
      continue;
    }
    const member = chain[2]!;
    if (member === EACH_SEGMENT || member === INDEX_SEGMENT || member === PRESENCE_SEGMENT) whole = true;
    else members.add(member);
  }
  const read: ReferentPlace[] = whole
    ? [{ kind: "reference", keys: [], transitive: false, reads: READS_WHOLE }]
    : [...members].map((member) => ({ kind: "reference", keys: [member], transitive: false, reads: READS_WHOLE }));
  return (referrer) => [
    ...kindPlaces(referrer, (node) => readRefSlot(node) !== undefined).map(
      (keys): ReferentPlace => ({ kind: "reference", keys, transitive: false, reads: READS_IDENTITY }),
    ),
    ...read,
  ];
}

/** What a `reachable:` rule reads in each declaration its walk reaches: every
 *  place its kind may hold a reference or a step body at, and what the
 *  condition reads of `this`. */
function reachableReads(rule: ResourceRule, moduleNames?: ReadonlySet<string>): ReferentReads {
  const ofThis = ruleReferentReads([{ condition: rule.condition, message: rule.message }], [], "this", moduleNames, true);
  return (referent) => [
    ...kindPlaces(referent, (node) => isRefSlot(node) || isStepSlot(node)).map((keys): ReferentPlace => ({ kind: "value", keys })),
    ...ofThis(referent),
  ];
}

/** What a resource-rule instance reads beside its anchor: the places of its
 *  own declaration its rules read, and — by name — in the declarations each
 *  `resolve:` pointer reaches, the places the rules read there. */
export interface ResourceRuleReads {
  readonly places: readonly ReadKeys[];
  /** The module functions its conditions call, as written. */
  readonly calls: readonly string[];
  readonly targets: readonly { readonly at: ReadKeys; readonly reads: ReferentReads }[];
  /** For each `coDeclared:` rule, what it reads in every other declaration of
   *  the module. */
  readonly coDeclared: readonly ReferrerReads[];
}

/**
 * The place of its declaration a read chain from `base` depends on — every
 * index and element a wildcard: what it reaches, or, for a presence test, the
 * member it asks about where its owner is the declaration itself and the
 * owner, whose value may be an expression, below it.
 */
export function chainPlace(chain: readonly string[], base: readonly string[] = []): string[] {
  const presence = chain[chain.length - 1] === PRESENCE_SEGMENT;
  const path = [...base, ...chain.slice(1, presence ? -1 : undefined).map((segment) => (segment === INDEX_SEGMENT || segment === EACH_SEGMENT ? "*" : segment))];
  return presence && path.length > 1 ? path.slice(0, -1) : path;
}

/** The concrete places along a read path: up to its first wildcard, the
 *  collection the wildcard ranges over. */
export function concretePrefix(path: readonly string[]): (string | number)[] {
  const out: (string | number)[] = [];
  for (const segment of path) {
    if (segment === "*") break;
    out.push(/^\d+$/.test(segment) ? Number(segment) : segment);
  }
  return out;
}

/**
 * What a kind's resource rules read in the declaration they judge: the places
 * `in:` ranges over and each chain of a condition reaches — a chain through a
 * comprehension's or `cel.bind`'s variable followed to the member it reads, a
 * wildcard reading the collection it ranges over, `this` the place `in:` names
 * (a repeated group's list) — a declaration whole only for a root read
 * (`self` itself, or an `in:` ranging over the root), and the reference place
 * of each `resolve:` pointer with the places read past it — and of a
 * `coReferrers:` slot, with the referrers of what it names.
 */
export function resourceRuleReads(rules: readonly ResourceRule[], moduleNames?: ReadonlySet<string>): ResourceRuleReads {
  const places = new Map<string, ReadKeys>();
  const read = (keys: ReadKeys) => places.set(JSON.stringify(keys), keys);
  const targets: { at: ReadKeys; reads: ReferentReads }[] = [];
  const calls = new Set<string>();
  const coDeclared: ReferrerReads[] = [];
  for (const rule of rules) {
    let item: string[] = [];
    if (rule.in !== undefined) {
      const steps = parseRulePointer(rule.in);
      item = steps ? steps.map((step) => (step.kind === "key" ? step.key : "*")) : [];
      read(concretePrefix(item));
    }
    for (const compiled of ruleReadPrograms(rule, moduleNames)) {
      for (const call of compiled.calls) calls.add(call);
      for (const chain of compiled.chains) {
        for (const keys of ancestorPlaces(chain, item)) read(keys);
        const base = chain[0] === "self" ? [] : chain[0] === "this" ? item : undefined;
        if (base === undefined) continue;
        read(concretePrefix(chainPlace(chain, base)));
      }
    }
    for (const pointer of rule.resolve ?? []) {
      const plain = unfoldOnce(pointer) ?? [pointer];
      const reads = ruleReferentReads([rule], plain, "self");
      const crossed = new Map(plain.map((each) => [JSON.stringify(crossingPlace(each)), crossingPlace(each)]));
      for (const at of crossed.values()) {
        read(at);
        targets.push({ at, reads });
      }
    }
    if (rule.coReferrers !== undefined) {
      const at = crossingPlace(rule.coReferrers);
      read(at);
      const referrers: ReferentPlace = { kind: "referrers", reads: coReferrerReads(rule, moduleNames) };
      targets.push({ at, reads: () => [referrers] });
    }
    if (rule.coDeclared) coDeclared.push(coReferrerReads(rule, moduleNames, "coDeclared"));
    if (rule.reachable !== undefined) {
      // The walk starts at any slot of the resource, and reads in each
      // declaration it reaches every place a slot or step may name another
      // from — and, as `this`, whatever the condition reads of one.
      read([]);
      targets.push({ at: [], reads: reachableReads(rule, moduleNames) });
    }
  }
  const all = [...places.values()];
  return {
    places: all.filter((keys) => !all.some((other) => other !== keys && other.length < keys.length && other.every((key, i) => String(key) === String(keys[i])))),
    calls: [...calls],
    targets,
    coDeclared,
  };
}

/** Every name a resource rule's condition is evaluated with — the activation
 *  `evaluateResourceRules` builds: the resource, the subject, its key, and what
 *  stands around the subject where the rule iterates with `in:`, the
 *  co-referrers, the co-declarations and whether the walk enters the subject
 *  where the rule asks for them. */
export const RESOURCE_RULE_BINDINGS = ["self", "this", "key"] as const;

/** What `groupBy:` binds beside `in:`, for a rule of either family. */
export const GROUP_BINDING = "group";

/** What a rule's `groupBy` reads, of the bindings its condition reads. */
export const groupByBindings = (bindings: readonly string[]): readonly string[] =>
  bindings.filter((name) => name !== GROUP_BINDING);

/** The bindings one resource rule's condition reads from. */
export function resourceRuleBindings(rule: {
  readonly in?: unknown;
  readonly reachable?: unknown;
  readonly coReferrers?: unknown;
  readonly coDeclared?: unknown;
  readonly kinds?: unknown;
  readonly groupBy?: unknown;
}): readonly string[] {
  if (rule.in === undefined && rule.reachable === undefined && rule.coReferrers === undefined && rule.coDeclared !== true && rule.kinds === undefined && rule.groupBy === undefined) {
    return RESOURCE_RULE_BINDINGS;
  }
  return [
    ...RESOURCE_RULE_BINDINGS,
    ...(rule.in === undefined ? [] : ["ancestors"]),
    ...(rule.groupBy === undefined ? [] : [GROUP_BINDING]),
    ...(rule.reachable === undefined ? [] : ["walked"]),
    ...(rule.coReferrers === undefined ? [] : ["coReferrers"]),
    ...(rule.coDeclared === true ? ["coDeclared"] : []),
    ...(rule.kinds === undefined ? [] : ["kinds"]),
  ];
}
