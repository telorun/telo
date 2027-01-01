/**
 * WHERE IS CEL EVALUATED — the one reader, and the one decision built on it.
 *
 * Two independent ways a value is evaluated, and every consumer needs both:
 * `x-telo-eval` names a field directly, while a REGION annotation
 * (`x-telo-context` / `x-telo-step-context` / `x-telo-error-context`) covers
 * everything beneath it — which is how a choice kind's rows and an router's
 * route `returns:` entries hold expressions while declaring no annotation of
 * their own. A STEP BODY of the shared grammar is a boundary instead: nothing
 * enclosing it reaches in, and only the step fragments' own annotations decide
 * what beneath it is evaluated ({@link stepBodyAt}).
 *
 * The consumers are on both sides of the runtime: `telo check` decides whether a
 * `!cel` here is live (`CEL_IN_NON_EVAL_FIELD`) or resolved at startup
 * (`OBSERVED_STATE_IN_STARTUP_FIELD`), the kernel decides what to expand, and
 * the editor decides whether to offer an expression at all. The editor's answer
 * is a CLAIM that `telo check` will accept what it writes, so a second
 * implementation there is a promise nothing keeps — it read `x-telo-eval` alone
 * and left every predicate inside a region as a bare checkbox, with no way to
 * write the expression the field exists to hold.
 *
 * Browser-safe: no Node built-ins.
 */

import { appendConcreteKey, parseConcretePath, type ConcretePathKey, type ResourceDefinition } from "@telorun/sdk";
import {
  OpenNodes,
  resolveSchemaReference,
  schemaReferenceParts,
  type NamedShapeLookup,
  type SchemaReferenceTarget,
} from "./schema-reference.js";
import { kindRole } from "./extends-resolution.js";
import { isSharedStepBody } from "./step-slot.js";
import { canonicalJson } from "./canonical-json.js";
import { isFrozenSchema } from "./frozen-kind-schema.js";
import type { CelEvalMode } from "./eval-mode.js";
import { rootsInScope, withinBarrier, type RootsInScope } from "./context-undeclared-roots.js";
import { withWithheldReferencesRead } from "./context-withheld.js";

/**
 * THE EVAL-PATH GRAMMAR. A path is the concrete path of where a value sits
 * (`a.b[0].c`, `a["b.c"]`; `sdk/manifest-path/README.md`), generalized by three
 * pattern forms — read outside a quoted key only — so an annotation
 * below a map, a list or a recursive `$ref` can be named at all:
 *
 * - `.*` — any one key of a map (`additionalProperties` / `patternProperties`);
 *   a leading `*` for a map at the root;
 * - `[*]` — any one index of a list (`items`);
 * - `(<segments>)*` — the enclosed segments repeated zero or more times, which
 *   is how a schema that refers to itself through a local `$ref` names every
 *   depth at once (`fields.*(.fields.*)*.selector`).
 *
 * `**` is the whole resource. A path without a pattern form is exactly what it
 * was before patterns existed, and is matched by string prefix as before.
 */
const PATTERN_FORM = /[*(]/;
const QUOTED_KEY = /\["(?:[^"\\]|\\.)*"\]/g;
/** One key in either spelling, bare or quoted. */
const ANY_KEY = String.raw`(?:[^.[\]"*()|]+|\["(?:[^"\\]|\\.)*"\])`;

/** `path` with every quoted key's content masked, same length, so a pattern
 *  form is found only outside one. */
function masked(path: string): string {
  return path.replace(QUOTED_KEY, (key) => `["${"_".repeat(key.length - 4)}"]`);
}

function isEvalPathPattern(path: string): boolean {
  return path !== "**" && PATTERN_FORM.test(masked(path));
}

/** An eval path holding no repeated group as a field path (`[*]` → `[]`,
 *  `.*` → `.{}`), or undefined for one holding a repeated group. */
export function evalPathAsFieldPath(path: string): string | undefined {
  const mask = masked(path);
  if (mask.includes("(")) return undefined;
  let out = "";
  for (let i = 0; i < path.length; i++) {
    if (mask.startsWith("[*]", i)) {
      out += "[]";
      i += 2;
    } else if (mask[i] === "*") {
      out += "{}";
    } else {
      out += path[i];
    }
  }
  return out;
}

/** The walk's spelling of `key` as one step: `.key`, or `["k.ey"]`. */
export function keyStep(key: string): string {
  const spelled = appendConcreteKey("", key);
  return spelled.startsWith("[") ? spelled : `.${spelled}`;
}

/** The scope (`$` followed by an eval path) of an eval path. */
export function scopeOfEvalPath(path: string): string {
  return path === "" || path.startsWith("[") ? `$${path}` : `$.${path}`;
}

/** The eval path a scope names, or undefined for text that is no scope. */
export function evalPathOfScope(scope: string): string | undefined {
  if (scope === "$") return "";
  if (scope.startsWith("$.")) return scope.slice(2);
  if (scope.startsWith("$[")) return scope.slice(1);
  return undefined;
}

const patternSources = new Map<string, string>();

/** The regular-expression body of a pattern path; with `capture`, every `[*]`
 *  is a group, so a match says where each index sits. */
function patternSource(pattern: string, capture = false): string {
  const key = capture ? `\0${pattern}` : pattern;
  let source = patternSources.get(key);
  if (source !== undefined) return source;
  source = "";
  const mask = masked(pattern);
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (pattern.startsWith('["', i)) {
      const end = mask.indexOf('"]', i + 2) + 2;
      source += pattern.slice(i, end).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i = end - 1;
    } else if (pattern.startsWith("[*]", i)) {
      source += capture ? String.raw`(\[\d+\])` : String.raw`\[\d+\]`;
      i += 2;
    } else if (pattern.startsWith(".*", i)) {
      source += String.raw`(?:\.[^.[\]"*()|]+|\["(?:[^"\\]|\\.)*"\])`;
      i += 1;
    } else if (c === "*" && i === 0) {
      source += ANY_KEY;
    } else if (c === "(") {
      source += "(?:";
    } else if (pattern.startsWith(")*", i)) {
      source += ")*";
      i += 1;
    } else if (c === "|") {
      source += "|";
    } else {
      source += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  patternSources.set(key, source);
  return source;
}

/** Where a pattern's literal text ends and its first pattern step begins. */
function literalEnd(pattern: string): number {
  const mask = masked(pattern);
  const at = mask.search(PATTERN_FORM);
  return mask[at] === "*" && at > 0 ? at - 1 : at;
}

const coverRegexes = new Map<string, RegExp>();
const exactRegexes = new Map<string, RegExp>();
const captureRegexes = new Map<string, RegExp>();

/**
 * A pattern path's match against `target`. The literal text before its first
 * pattern step is compared as text, so the many patterns that differ only in the
 * concrete place they start from share one compiled expression: one each fills
 * V8's code space, which arm64 caps, on a large application.
 */
function matchPattern(
  pattern: string,
  target: string,
  regexes: Map<string, RegExp>,
  compile: (tail: string) => RegExp,
): { literal: number; match: RegExpExecArray } | undefined {
  const literal = literalEnd(pattern);
  if (!target.startsWith(pattern.slice(0, literal))) return undefined;
  const tail = pattern.slice(literal);
  let regex = regexes.get(tail);
  if (!regex) regexes.set(tail, (regex = compile(tail)));
  const match = regex.exec(target.slice(literal));
  return match ? { literal, match } : undefined;
}

const coversPattern = (pattern: string, target: string): boolean =>
  matchPattern(pattern, target, coverRegexes, (tail) => new RegExp(`^${patternSource(tail)}(?=$|[.[])`)) !== undefined;

const isPatternPlace = (pattern: string, target: string): boolean =>
  matchPattern(pattern, target, exactRegexes, (tail) => new RegExp(`^${patternSource(tail)}$`)) !== undefined;

/**
 * The single containment rule for `x-telo-eval` paths, shared by every matcher so
 * the analyzer's coverage decision and the kernel's expansion and holes can't
 * drift. True when `target` lies in the subtree rooted at `evalPath`: `"**"`
 * covers everything; a path covers itself and any descendant — `"handler"`
 * covers `handler`, `handler.body`, `handler[0]`, and `"fields.*.selector"`
 * covers `fields.title.selector`. Targets use `walkCelExpressions` form
 * (`a.b[0].c`). Consumers: the analyzer's `evalPathsCover` (and through it
 * {@link celEvalModeAt}) and — through {@link concreteEvalPaths} — the
 * kernel's expansion.
 */
export function evalPathCovers(evalPath: string, target: string): boolean {
  if (evalPath === "**") return true;
  if (isEvalPathPattern(evalPath)) return coversPattern(evalPath, target);
  return (
    target === evalPath || target.startsWith(`${evalPath}.`) || target.startsWith(`${evalPath}[`)
  );
}

/**
 * The concrete places in `value` an eval path names, each as the key/index
 * segments that reach it. A plain path names at most one place; a pattern names
 * every place in the value it matches exactly. The walk descends only plain
 * objects and arrays — never a value `isLeaf` claims (a compiled expression),
 * bytes, a stream or any other instance, since nothing below one is
 * configuration — and only while the path can still meet the pattern's literal
 * prefix.
 */
export function concreteEvalPaths(
  value: unknown,
  evalPath: string,
  isLeaf: (node: unknown) => boolean = () => false,
): ConcretePathKey[][] {
  if (!isEvalPathPattern(evalPath)) {
    const keys = parseConcretePath(evalPath);
    if (!keys) throw new Error(`eval path '${evalPath}' is not a concrete path`);
    return [keys];
  }
  const prefix = evalPath.slice(0, masked(evalPath).search(PATTERN_FORM));
  const out: ConcretePathKey[][] = [];
  const walk = (node: unknown, text: string, segments: ConcretePathKey[]): void => {
    if (text !== "" && isPatternPlace(evalPath, text)) {
      out.push(segments);
      return;
    }
    if (!prefix.startsWith(text) && !text.startsWith(prefix)) return;
    if (!node || typeof node !== "object" || isLeaf(node)) return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${text}[${index}]`, [...segments, index]));
      return;
    }
    const proto = Object.getPrototypeOf(node);
    if (proto !== Object.prototype && proto !== null) return;
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      walk(child, appendConcreteKey(text, key), [...segments, key]);
    }
  };
  walk(value, "", []);
  return out;
}

/** True when `target` is exactly a place `evalPath` names, not one beneath it. */
export function evalPathIs(evalPath: string, target: string): boolean {
  if (evalPath === "**") return false;
  return isEvalPathPattern(evalPath) ? isPatternPlace(evalPath, target) : target === evalPath;
}

/** True when any `x-telo-eval` path in the set covers `exprPath` (see
 *  {@link evalPathCovers}). */
export function evalPathsCover(evalPaths: readonly string[], exprPath: string): boolean {
  return evalPaths.some((p) => evalPathCovers(p, exprPath));
}

export type { NamedShapeLookup };

/** The lookup for a schema read with no named shapes in reach. */
export const NO_NAMED_SHAPES: NamedShapeLookup = () => undefined;

/**
 * Traverses a definition schema and collects all paths annotated with
 * `x-telo-eval`, in the grammar above. Root-level `x-telo-eval` produces the
 * `"**"` wildcard. Below the root the walk follows `properties`, a map's
 * `additionalProperties` / `patternProperties` (`.*`), a list's `items` (`[*]`),
 * a document-local `$ref` and a named shape (through `shapes`) — one the walk is
 * already inside closes a loop, which becomes a repeated group rather than an
 * endless descent. `oneOf` / `anyOf` / `allOf` branches are read at their own
 * path.
 */
export function buildEvalPaths(
  schema: Record<string, any>,
  shapes: NamedShapeLookup = NO_NAMED_SHAPES,
): {
  compile: string[];
  runtime: string[];
} {
  const compile: string[] = [];
  const runtime: string[] = [];

  const root = evalAnnotationOf(schema);
  if (root === "compile") compile.push("**");
  else if (root === "runtime") runtime.push("**");

  for (const site of collectedOf(schema, shapes).eval) {
    if (site.mode === "compile") compile.push(evalPathOf(site.path));
    else if (site.mode === "runtime") runtime.push(evalPathOf(site.path));
  }

  return { compile, runtime };
}

/**
 * A field annotated `x-telo-eval: accessor`: its value NAMES a value for the
 * resource's consumer to resolve and is never evaluated. The names a chain
 * there may start at depend on the concrete place it is written — a field
 * inside a recursive shape is one site at every depth, under different
 * regions — so they are read per place ({@link accessorRootsAt}).
 */
export interface AccessorSite {
  /** The field, in the eval-path grammar. */
  path: string;
}

/**
 * A field annotated `x-telo-eval: { mode: delegated, environment }`: its CEL is
 * type-checked by the kernel and evaluated by whoever the environment names,
 * which consumes the resource's output.
 */
export interface DelegatedSite {
  /** The field, in the eval-path grammar. */
  path: string;
  /** The environment's name — canonical (`<Module>.<Name>`) in a registered kind. */
  environment: string;
}

/** Every field `schema` annotates `x-telo-eval: accessor`, found by the walk
 *  {@link buildEvalPaths} makes. The annotation is a field's; written on the
 *  schema root it names nothing. */
export function buildAccessorSites(
  schema: Record<string, any>,
  shapes: NamedShapeLookup = NO_NAMED_SHAPES,
): AccessorSite[] {
  return collectedOf(schema, shapes).eval.flatMap((site) =>
    site.mode === "accessor" ? [{ path: evalPathOf(site.path) }] : [],
  );
}

export type { CelEvalMode };

/** The meaning `x-telo-eval` gives a field, comparable as text: a mode, and for
 *  `delegated` the environment it hands evaluation to. */
export type EvalAnnotation = Exclude<CelEvalMode, "delegated"> | `delegated:${string}`;

/** The environment a delegated annotation names. */
export function delegatedEnvironmentOf(annotation: EvalAnnotation | undefined): string | undefined {
  return annotation?.startsWith(DELEGATED_PREFIX) ? annotation.slice(DELEGATED_PREFIX.length) : undefined;
}

const DELEGATED_PREFIX = "delegated:";

/** The meaning this schema node's own `x-telo-eval` declares. An environment
 *  beside another mode, which the strict half refuses, is read as that mode. */
export function evalAnnotationOf(schema: unknown): EvalAnnotation | undefined {
  if (!schema || typeof schema !== "object") return undefined;
  const value = (schema as Record<string, unknown>)["x-telo-eval"];
  const written = value !== null && typeof value === "object" ? (value as { mode?: unknown; environment?: unknown }) : undefined;
  const mode = written ? written.mode : value;
  if (mode === "compile" || mode === "runtime" || mode === "accessor") return mode;
  return mode === "delegated" && typeof written?.environment === "string"
    ? `${DELEGATED_PREFIX}${written.environment}`
    : undefined;
}

/** The mode this schema node's own `x-telo-eval` declares. Node-level, like
 *  {@link declaresCelRegion}: the one a consumer holding a single field's
 *  schema asks. */
export function declaredEvalMode(schema: unknown): CelEvalMode | undefined {
  const annotation = evalAnnotationOf(schema);
  return annotation === undefined || annotation === "compile" || annotation === "runtime" || annotation === "accessor"
    ? annotation
    : "delegated";
}

/** Schema keys that declare a CEL-bearing region: a field carrying any of these
 *  is evaluated at runtime, so a `!cel` inside it (or a descendant) is live. The
 *  legacy `x-telo-step-context` is one over its whole subtree. */
const CEL_REGION_KEYS = [
  "x-telo-context",
  "x-telo-step-context",
  "x-telo-error-context",
] as const;

/** True when this schema node declares a CEL-bearing region. Node-level, so a
 *  consumer holding one schema (an editor rendering one field) asks it directly
 *  rather than deriving scopes it would then have to match against. A step body
 *  of the shared grammar is no region, whatever it carries: it is a boundary
 *  ({@link opensStepBody}), beneath which only the step fragments decide. */
export function declaresCelRegion(schema: unknown): boolean {
  if (!schema || typeof schema !== "object") return false;
  if (isSharedStepBody(schema)) return false;
  const node = schema as Record<string, unknown>;
  return CEL_REGION_KEYS.some((key) => node[key] !== undefined);
}

/** True when this schema node opens a step body of the shared grammar: an
 *  array whose items are the `Step` fragment, or a union with an invoke-step
 *  branch. Node-level twin of {@link stepBodyAt}, for a consumer walking one
 *  field at a time: what an enclosing field or region said stops here. */
export function opensStepBody(schema: unknown): boolean {
  return isSharedStepBody(schema);
}

/**
 * Walk a JSON Schema tree and collect the JSONPath scopes of every field that
 * declares a CEL-bearing region (`x-telo-context` / `x-telo-step-context` /
 * `x-telo-error-context`, a step body), through the walk {@link buildEvalPaths}
 * makes. Used — alongside `x-telo-eval` paths — to decide whether a `!cel`
 * expression sits in a slot the runtime actually evaluates. A scope is `$`
 * followed by an eval path (`$.routes[*].inputs`, `$.content(.children[*])*.when`),
 * matched against expression paths with `pathMatchesScope`.
 */
export function extractCelRegionScopes(
  schema: Record<string, any>,
  shapes: NamedShapeLookup = NO_NAMED_SHAPES,
): string[] {
  if (!schema || typeof schema !== "object") return [];
  return collectedOf(schema, shapes).regions.map((path) => `$${path}`);
}

/** One `x-telo-context` region: where it applies and what it declares. */
export interface ContextRegion {
  scope: string;
  schema: Record<string, any>;
}

/**
 * Every `x-telo-context` a schema declares, through the walk
 * {@link buildEvalPaths} makes, with its scope rooted at `prefix` (`$`, or a
 * template body entry's `$.resources[3]`). Several may cover one path: a nested
 * region ADDS to its enclosing ones ({@link contextChainAt}).
 */
export function contextRegionsOf(
  schema: Record<string, any>,
  shapes: NamedShapeLookup = NO_NAMED_SHAPES,
  prefix = "$",
): ContextRegion[] {
  if (!schema || typeof schema !== "object") return [];
  return collectedOf(schema, shapes).contexts.map((context) => ({
    scope: `${prefix}${context.path}`,
    schema: context.schema,
  }));
}

/** Every union the walk reaches whose branches give one property two eval
 *  meanings — the one reader of `EVAL_MODE_BRANCH_CONFLICT` and its kernel
 *  twin, so the unions judged are exactly the unions whose sites are merged. */
export function evalModeBranchConflicts(
  schema: Record<string, any> | undefined,
  shapes: NamedShapeLookup = NO_NAMED_SHAPES,
): EvalModeBranchConflict[] {
  if (!schema || typeof schema !== "object") return [];
  return collectedOf(schema, shapes).conflicts.map((found) => ({ ...found, path: evalPathOf(found.path) }));
}

/**
 * What the eval-site walk finds from one node when it stops at every named
 * shape `stops` names instead of entering it — the walk {@link
 * evalModeBranchConflicts} makes with a deferring lookup in place of a content
 * one: the eval sites beneath the node by place (the walk's spelling, `""` the
 * node itself), the named-shape references it stopped at, the nodes it read at
 * each place, and the unions it met beneath no eval site, judged by none.
 *
 * `kindRoot` reads `node` as a kind's schema root, as the content walk does:
 * its properties beneath no eval site, everything else of it beneath one.
 */
export interface DeferredEvalWalk {
  readonly sites: ReadonlyMap<string, EvalAnnotation>;
  /** The `x-telo-context` regions beneath the node by place, each as its
   *  canonical text, so two readings compare by what they declare. */
  readonly regions: ReadonlyMap<string, string>;
  readonly refs: readonly DeferredShapeRef[];
  readonly nodes: readonly WalkedNode[];
  readonly unions: readonly WalkedUnion[];
}

export function deferredEvalWalk(
  node: Record<string, any>,
  document: Record<string, any>,
  stops: (shape: string) => boolean,
  lookup: NamedShapeLookup,
  options: { readonly kindRoot: boolean; readonly underEval: boolean },
): DeferredEvalWalk {
  const walk = new EvalSiteWalk(lookup, stops);
  if (options.kindRoot) walk.readRoot(node);
  else walk.read(node, document, options.underEval);
  const found = walk.collected();
  const sites = new Map<string, EvalAnnotation>();
  for (const site of found.eval) sites.set(site.path, site.mode);
  return { sites, regions: regionsByPlace(found.contexts), refs: found.refs, nodes: found.nodes, unions: found.unions };
}

/** The first segments a union branch gives a value, as the content walk reads
 *  them, stopping at every named shape `stops` names. */
export function declaredBranchSegments(
  node: unknown,
  document: Record<string, any>,
  lookup: NamedShapeLookup,
  stops: (shape: string) => boolean,
): ReadonlySet<string> {
  return declaredSegments(node, document, lookup, stops);
}

/** An eval path from the walk's spelling, which keeps a leading `.` on every
 *  property so a site found inside a shape composes at any depth. */
function evalPathOf(path: string): string {
  return path.startsWith(".") ? path.slice(1) : path;
}

interface EvalSite {
  mode: EvalAnnotation;
  path: string;
}

/**
 * Two branches of one `oneOf` / `anyOf` giving a property they both declare
 * different eval sites. The walk reads every branch at one path with no value
 * to choose between them, so the union of their sites would hold for every
 * branch — the conflict is refused instead (`EVAL_MODE_BRANCH_CONFLICT`).
 */
export interface EvalModeBranchConflict {
  /** The union, in the eval-path grammar ("" at the schema root). */
  readonly path: string;
  /** The schema node holding the union, and the schema document it is in. */
  readonly union: Record<string, any>;
  readonly document: Record<string, any>;
  readonly keyword: "oneOf" | "anyOf";
  /** The branch whose sites differ, and the branch it differs from. */
  readonly branch: number;
  readonly other: number;
  /** The property both declare (`.text`, `[*]`, `.*`), or "" for the union's
   *  own value. */
  readonly segment: string;
  /** Where beneath the union the two differ, in the walk's spelling. */
  readonly place: string;
  readonly mode: EvalAnnotation | undefined;
  readonly otherMode: EvalAnnotation | undefined;
  /** Set when the two differ in the `x-telo-context` region declared at
   *  `place` rather than in eval mode: whether `branch` and `other` each
   *  declare one there (both: two different regions). */
  readonly regions?: { readonly branch: boolean; readonly other: boolean };
  /** The named shape whose document holds the union; none for the kind's own
   *  schema. */
  readonly shape?: string;
}

/** A named-shape reference the deferring walk stopped at, rather than
 *  entering the shape: the walk's place of it, the shape, the pointer into it,
 *  and whether it sits beneath an eval site. */
export interface DeferredShapeRef {
  readonly path: string;
  readonly ref: string;
  readonly target: string;
  readonly pointer: string;
  readonly underEval: boolean;
  /** The node writing the reference. */
  readonly node: Record<string, any>;
}

/** A schema node the deferring walk read at its place, beneath no eval site. */
export interface WalkedNode {
  readonly path: string;
  readonly node: Record<string, any>;
  readonly document: Record<string, any>;
}

/** A union the deferring walk met beneath no eval site. */
export interface WalkedUnion {
  readonly path: string;
  readonly union: Record<string, any>;
  readonly document: Record<string, any>;
  readonly keyword: "oneOf" | "anyOf";
}

/** Everything one walk of a schema finds, paths in the walk's spelling. The
 *  last three are the deferring walk's alone. */
interface Collected {
  eval: EvalSite[];
  regions: string[];
  /** The step bodies of the shared grammar, each a boundary. */
  steps: string[];
  contexts: Array<{ path: string; schema: Record<string, any> }>;
  conflicts: EvalModeBranchConflict[];
  refs: DeferredShapeRef[];
  nodes: WalkedNode[];
  unions: WalkedUnion[];
}

/**
 * A place while the walk runs: `text` from the place `from`, which is the
 * schema's root or where a frame entered — neither has a `from` — once
 * {@link settled}. A place links to the one it extends, so it costs its own
 * segment however deep it lies.
 */
interface Place {
  from: Place | undefined;
  text: string;
}

const beneath = (from: Place, text: string): Place => ({ from, text });

/** `place`, its text read from the nearest place a frame still open entered
 *  at, or the root's. */
function settled(place: Place): Place {
  const passed: Place[] = [];
  let at = place;
  for (; at.from?.from; at = at.from) passed.push(at);
  for (let next = passed.pop(); next; next = passed.pop()) {
    next.text = next.from!.text + next.text;
    next.from = next.from!.from;
  }
  return place;
}

/** What lies between `outer` and `place`, a place beneath it with no frame
 *  between the two still open. */
function relativeTo(outer: Place, place: Place): string {
  const { from, text } = settled(outer);
  const whole = settled(place).text;
  return from === undefined || text === "" ? whole : whole.slice(text.length);
}

/** What the walk has found so far, in the order found. */
interface Found {
  readonly eval: { readonly mode: EvalAnnotation; readonly place: Place }[];
  readonly regions: Place[];
  readonly steps: Place[];
  readonly contexts: { readonly place: Place; readonly schema: Record<string, any> }[];
  /** Each judged union's own, standing before those of the unions within it. */
  readonly conflicts: { readonly place: Place; readonly shape: string | undefined; readonly of: readonly UnplacedConflict[] }[];
  readonly refs: { readonly place: Place; readonly ref: Omit<DeferredShapeRef, "path"> }[];
  readonly nodes: { readonly place: Place; readonly node: Omit<WalkedNode, "path"> }[];
  readonly unions: { readonly place: Place; readonly union: Omit<WalkedUnion, "path"> }[];
}

type UnplacedConflict = Omit<EvalModeBranchConflict, "path" | "shape">;

/** How much the walk had found at one moment, of what a named shape's memo and
 *  a union's branches are read from. */
interface Extent {
  readonly eval: number;
  readonly regions: number;
  readonly steps: number;
  readonly contexts: number;
  readonly conflicts: number;
}

const extentOf = (found: Found): Extent => ({
  eval: found.eval.length,
  regions: found.regions.length,
  steps: found.steps.length,
  contexts: found.contexts.length,
  conflicts: found.conflicts.length,
});

/** A node a reference named, while what lies beneath it is read. */
interface Frame {
  readonly node: object;
  /** The reference's place, and the one everything found beneath extends: from
   *  none until the frame is left, then from `entered` past its loops. */
  readonly entered: Place;
  readonly place: Place;
  readonly depth: number;
  /** The segments from here to each reference naming the node again. */
  readonly loops: Set<string>;
  /** The depth of the outermost frame a loop beneath this one closed on: what was
   *  found inside an outer one's depends on where the walk entered, so it is not
   *  remembered. */
  closes: number;
  /** Set where what is found may be remembered: what was found, and asked, before. */
  readonly remembered?: { readonly from: Extent; readonly asked: number };
}

/** What a walk asked its lookup: a named shape and what it answered — none
 *  included — or all that a remembered shape's walk did. */
type Asked = readonly [string, object | undefined] | ShapeMemo;

/** What a named shape's walk found — the walk's own lists, between two moments
 *  of it — and where it entered. */
interface ShapeMemo {
  readonly place: Place;
  readonly loop: string;
  readonly found: Found;
  readonly from: Extent;
  readonly to: Extent;
  readonly asked: readonly Asked[];
}

/** Memo per shape document: a shape reused at many sites is walked once. Only a
 *  shape whose walk closed no loop outside itself is remembered. */
const shapeMemos = new WeakMap<object, ShapeMemo>();

/** What a frozen schema's walk found, and every named shape it asked for with
 *  the lookup's answer. */
interface SchemaMemo {
  found: Collected;
  shapes: ReadonlyArray<readonly [string, object | undefined]>;
}

/** Memo per frozen schema (`frozen-kind-schema.ts`): a kind's canonical schema
 *  cannot change after registration, so its identity says what it holds, and
 *  its walk is reused while every named shape it reached still resolves to what
 *  it did. A schema that is not frozen is walked on every call. */
const schemaMemos = new WeakMap<object, SchemaMemo>();

let walkObserver: ((schema: object) => void) | undefined;

/** Observes every walk {@link collectedOf} makes rather than remembers — for a
 *  test counting them. */
export function observeEvalSiteWalks(observer: ((schema: object) => void) | undefined): void {
  walkObserver = observer;
}

/** What a schema's walk finds. */
function collectedOf(schema: Record<string, any>, shapes: NamedShapeLookup): Collected {
  const frozen = isFrozenSchema(schema);
  if (frozen) {
    const known = schemaMemos.get(schema);
    if (known && known.shapes.every(([id, node]) => shapes(id) === node)) return known.found;
  }
  walkObserver?.(schema);
  const walk = new EvalSiteWalk(shapes);
  walk.readRoot(schema);
  const found = walk.collected();
  if (frozen) schemaMemos.set(schema, { found, shapes: walk.askedShapes() });
  return found;
}

/** A node whose `x-telo-context` declares bindings. One declaring none marks
 *  the field evaluated and leaves the scope enclosing it as it is, so it is no
 *  link of a context chain. */
function isContextNode(schema: Record<string, any>): boolean {
  const context = schema["x-telo-context"];
  return !!context && typeof context === "object" && !declaresNoBinding(context);
}

const BINDING_FREE_KEYS = new Set(["type", "title", "description"]);

function declaresNoBinding(context: Record<string, unknown>): boolean {
  return Object.entries(context).every(
    ([key, value]) =>
      BINDING_FREE_KEYS.has(key) ||
      (key === "properties" && !!value && typeof value === "object" && Object.keys(value).length === 0),
  );
}

/** A schema node to read: where it lies, the document its references resolve
 *  in, the named shape it lies in, and whether an eval site holds it. */
interface NodeAt {
  readonly node: unknown;
  readonly place: Place;
  readonly document: Record<string, any>;
  readonly shape: string | undefined;
  readonly underEval: boolean;
}

/** A union whose branches are being read, and what was found before each. */
interface OpenUnion {
  readonly union: Record<string, any>;
  readonly keyword: "oneOf" | "anyOf";
  readonly at: NodeAt;
  readonly branches: Extent[];
  readonly conflicts: UnplacedConflict[];
}

/** What the walk does next: read a node, leave the innermost frame, meet a union
 *  beneath no eval site, begin its next branch, or judge it, its branches read. */
type WalkStep =
  | NodeAt
  | { readonly leave: Frame }
  | { readonly meet: OpenUnion }
  | { readonly branch: OpenUnion }
  | { readonly judge: OpenUnion };

/** One walk of a schema, depth first and in written order. Its work is a list,
 *  so a chain of references costs no call stack. */
class EvalSiteWalk {
  private readonly found: Found = {
    eval: [],
    regions: [],
    steps: [],
    contexts: [],
    conflicts: [],
    refs: [],
    nodes: [],
    unions: [],
  };
  private readonly pending: WalkStep[] = [];
  private readonly open = new OpenNodes<object, Frame>();
  private readonly frames: Frame[] = [];
  private asked: Asked[] = [];
  /** Whether each remembered shape asked about still is what the lookup answers. */
  private readonly upToDate = new Map<ShapeMemo, boolean>();

  /** `defers` is the deferring walk's: a named shape whose reference the walk
   *  stops at, recording it rather than entering the shape. */
  constructor(
    private readonly lookup: NamedShapeLookup,
    private readonly defers?: (shape: string) => boolean,
  ) {}

  private readonly shapes: NamedShapeLookup = (id) => {
    const node = this.lookup(id);
    this.asked.push([id, node]);
    return node;
  };

  /** Reads `schema` as a kind's root: an `x-telo-eval` there is the `**` wildcard,
   *  read by the caller, and eval sites are reached through its own `properties`
   *  alone. A context there names what every site may read and marks no field as
   *  evaluated, so the root is no region. */
  readRoot(schema: Record<string, any>): void {
    const root: NodeAt = { node: schema, place: { from: undefined, text: "" }, document: schema, shape: undefined, underEval: false };
    if (!this.defers && isContextNode(schema)) {
      this.found.contexts.push({ place: root.place, schema: this.contextOf(schema, schema) });
    }
    const next: WalkStep[] = [];
    this.properties(schema, root, next);
    this.beyondProperties(schema, { ...root, underEval: true }, next);
    this.run(next);
  }

  /** Reads `node`, and what it leads to. */
  read(node: Record<string, any>, document: Record<string, any>, underEval: boolean): void {
    this.run([{ node, place: { from: undefined, text: "" }, document, shape: undefined, underEval }]);
  }

  private run(next: WalkStep[]): void {
    this.queue(next);
    for (let step = this.pending.pop(); step; step = this.pending.pop()) {
      if ("leave" in step) this.leave(step.leave);
      else if ("meet" in step) this.meet(step.meet);
      else if ("branch" in step) step.branch.branches.push(extentOf(this.found));
      else if ("judge" in step) this.judge(step.judge);
      else this.readNode(step);
    }
  }

  /** `next` in order, before all that is pending. */
  private queue(next: WalkStep[]): void {
    for (let i = next.length - 1; i >= 0; i--) this.pending.push(next[i]!);
  }

  private readNode(at: NodeAt): void {
    const { node, place, document } = at;
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const schema = node as Record<string, any>;
    const { found } = this;
    let { underEval } = at;
    const deferred = this.deferredShapeOf(schema);
    if (this.defers && !underEval && deferred === undefined) found.nodes.push({ place, node: { node: schema, document } });
    if (declaresCelRegion(schema)) found.regions.push(place);
    const stepBody = isSharedStepBody(schema);
    if (stepBody) found.steps.push(place);
    if (isContextNode(schema)) found.contexts.push({ place, schema: this.contextOf(schema, document) });
    // A node's own annotation wins over whatever its `$ref` leads to. Below a
    // runtime, accessor or delegated field nothing is an eval site; below a
    // compile one a mark of another mode still carves out its own subtree, as
    // under a root `**` (`celEvalModeAt`). Regions and contexts are read below
    // every annotation.
    const declared = evalAnnotationOf(schema);
    if (declared && !underEval) {
      found.eval.push({ mode: declared, place });
      if (declared !== "compile") underEval = true;
    }
    // Beneath a step body only the step fragments' own annotations decide.
    if (stepBody) underEval = false;
    if (deferred !== undefined) {
      const { pointer } = schemaReferenceParts(schema.$ref);
      found.refs.push({ place, ref: { ref: schema.$ref, target: deferred, pointer, underEval, node: schema } });
      return;
    }
    if (typeof schema.$ref === "string") {
      const target = resolveSchemaReference(schema.$ref, document, this.shapes);
      if (target) this.enter(target, { ...at, underEval });
      return;
    }
    const next: WalkStep[] = [];
    this.properties(schema, { ...at, underEval }, next);
    this.beyondProperties(schema, { ...at, underEval }, next);
    this.queue(next);
  }

  /** A node's `x-telo-context`, a binding naming a withheld node by `$ref` read
   *  as that node — resolved from `document`, where the context is written. */
  private contextOf(schema: Record<string, any>, document: Record<string, any>): Record<string, any> {
    return withWithheldReferencesRead(
      schema["x-telo-context"],
      (ref) => resolveSchemaReference(ref, document, this.shapes)?.node,
    );
  }

  /** The named shape a node's `$ref` names when the deferring walk stops there. */
  private deferredShapeOf(schema: Record<string, any>): string | undefined {
    if (!this.defers || typeof schema.$ref !== "string") return undefined;
    const { shape } = schemaReferenceParts(schema.$ref);
    return shape !== undefined && this.defers(shape) ? shape : undefined;
  }

  private properties(schema: Record<string, any>, at: NodeAt, next: WalkStep[]): void {
    if (!schema.properties || typeof schema.properties !== "object") return;
    for (const [key, node] of Object.entries(schema.properties as Record<string, any>)) {
      next.push({ ...at, node, place: beneath(at.place, keyStep(key)) });
    }
  }

  private beyondProperties(schema: Record<string, any>, at: NodeAt, next: WalkStep[]): void {
    const mapValues = [
      schema.additionalProperties,
      ...Object.values((schema.patternProperties ?? {}) as Record<string, unknown>),
    ];
    for (const node of mapValues) {
      if (node && typeof node === "object") next.push({ ...at, node, place: beneath(at.place, ".*") });
    }
    if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
      next.push({ ...at, node: schema.items, place: beneath(at.place, "[*]") });
    }
    for (const keyword of ["oneOf", "anyOf", "allOf"] as const) {
      if (!Array.isArray(schema[keyword])) continue;
      // A conjunction is not judged: every member holds at once.
      if (keyword === "allOf" || at.underEval) {
        for (const node of schema[keyword]) next.push({ ...at, node });
        continue;
      }
      next.push({ meet: { union: schema, keyword, at, branches: [], conflicts: [] } });
    }
  }

  private meet(open: OpenUnion): void {
    const { union, keyword, at } = open;
    const branches: NodeAt[] = union[keyword].map((node: unknown) => ({ ...at, node }));
    // The deferring walk judges no union itself: it names each, and the
    // shapes its branches stop at, for a judgement over every reading.
    if (this.defers) {
      this.found.unions.push({ place: at.place, union: { union, document: at.document, keyword } });
      this.queue(branches);
      return;
    }
    this.found.conflicts.push({ place: at.place, shape: at.shape, of: open.conflicts });
    this.queue([...branches.flatMap((branch): WalkStep[] => [{ branch: open }, branch]), { judge: open }]);
  }

  /**
   * Enters the node a `$ref` names. One already open closes a loop — the
   * segments between its entry and here repeat.
   */
  private enter(target: SchemaReferenceTarget, at: NodeAt): void {
    const open = this.open.enteredWith(target.node);
    if (open) {
      open.loops.add(this.writtenSince(open, at.place));
      const innermost = this.frames.at(-1)!;
      innermost.closes = Math.min(innermost.closes, open.depth);
      return;
    }
    // The deferring walk enters no named shape, so it remembers none.
    const remembered = target.shape !== undefined && !this.defers && !at.underEval;
    const memo = remembered ? shapeMemos.get(target.node) : undefined;
    if (memo && this.isUpToDate(memo)) {
      this.repeat(memo, at.place);
      return;
    }
    const frame: Frame = {
      node: target.node,
      entered: at.place,
      place: { from: undefined, text: "" },
      depth: this.frames.length,
      loops: new Set(),
      closes: Infinity,
      ...(remembered ? { remembered: { from: extentOf(this.found), asked: this.asked.length } } : {}),
    };
    this.open.enter(target.node, frame);
    this.frames.push(frame);
    this.queue([
      { node: target.node, place: frame.place, document: target.document, shape: target.shape ?? at.shape, underEval: at.underEval },
      { leave: frame },
    ]);
  }

  /** The segments from where `frame` entered to `place`, the loops of the frames
   *  within it, all open, left out. */
  private writtenSince(frame: Frame, place: Place): string {
    const parts: string[] = [];
    let at = place;
    for (let depth = this.frames.length - 1; ; depth--) {
      parts.push(settled(at).text);
      if (depth === frame.depth) return parts.reverse().join("");
      at = this.frames[depth]!.entered;
    }
  }

  private leave(frame: Frame): void {
    this.open.leave(frame.node);
    this.frames.pop();
    const loop = frame.loops.size > 0 ? `(${[...frame.loops].join("|")})*` : "";
    frame.place.from = frame.entered;
    frame.place.text = loop;
    if (frame.closes < frame.depth) {
      const outer = this.frames.at(-1)!;
      outer.closes = Math.min(outer.closes, frame.closes);
    } else if (frame.remembered) {
      const { from, asked } = frame.remembered;
      const memo = { place: frame.place, loop, found: this.found, from, to: extentOf(this.found), asked: this.asked.splice(asked) };
      shapeMemos.set(frame.node, memo);
      this.upToDate.set(memo, true);
      this.asked.push(memo);
    }
  }

  /** Finds at `place` what the walk `memo` remembers found. */
  private repeat(memo: ShapeMemo, place: Place): void {
    const { found } = this;
    const { from, to } = memo;
    this.asked.push(memo);
    const entered = beneath(place, memo.loop);
    const here = (then: Place): Place => beneath(entered, relativeTo(memo.place, then));
    for (let i = from.eval; i < to.eval; i++) {
      const site = memo.found.eval[i]!;
      found.eval.push({ mode: site.mode, place: here(site.place) });
    }
    for (let i = from.regions; i < to.regions; i++) found.regions.push(here(memo.found.regions[i]!));
    for (let i = from.steps; i < to.steps; i++) found.steps.push(here(memo.found.steps[i]!));
    for (let i = from.contexts; i < to.contexts; i++) {
      const context = memo.found.contexts[i]!;
      found.contexts.push({ place: here(context.place), schema: context.schema });
    }
    for (let i = from.conflicts; i < to.conflicts; i++) {
      const conflict = memo.found.conflicts[i]!;
      if (conflict.of.length > 0) found.conflicts.push({ ...conflict, place: here(conflict.place) });
    }
  }

  /** Whether the lookup still answers every shape `memo`'s walk asked for as it
   *  did, each memo within it answered once. */
  private isUpToDate(memo: ShapeMemo): boolean {
    const known = this.upToDate.get(memo);
    if (known !== undefined) return known;
    const reading = [{ memo, next: 0, holds: true }];
    for (let at = reading.at(-1); at; at = reading.at(-1)) {
      const asked = at.memo.asked[at.next];
      if (asked === undefined) {
        this.upToDate.set(at.memo, at.holds);
        reading.pop();
      } else if ("asked" in asked) {
        const holds = this.upToDate.get(asked);
        if (holds === undefined) {
          reading.push({ memo: asked, next: 0, holds: true });
          continue;
        }
        at.holds &&= holds;
        at.next++;
      } else {
        at.holds &&= this.lookup(asked[0]) === asked[1];
        at.next++;
      }
    }
    return this.upToDate.get(memo)!;
  }

  private judge({ union, keyword, at, branches, conflicts }: OpenUnion): void {
    const { eval: sites, contexts } = this.found;
    const found = branches.map((from, i): BranchSites => {
      const to = branches[i + 1] ?? extentOf(this.found);
      return {
        eval: sites.slice(from.eval, to.eval).map((site) => ({ place: relativeTo(at.place, site.place), mode: site.mode })),
        contexts: contexts.slice(from.contexts, to.contexts).map((context) => ({ place: relativeTo(at.place, context.place), schema: context.schema })),
      };
    });
    conflicts.push(...branchConflicts(union, keyword, at.document, found, this.shapes));
  }

  /** All the walk found, its places written out. */
  collected(): Collected {
    const { found } = this;
    const at = (place: Place): { path: string } => ({ path: settled(place).text });
    return {
      eval: found.eval.map((site) => ({ mode: site.mode, ...at(site.place) })),
      regions: found.regions.map((place) => at(place).path),
      steps: found.steps.map((place) => at(place).path),
      contexts: found.contexts.map((context) => ({ ...at(context.place), schema: context.schema })),
      conflicts: found.conflicts.flatMap(({ place, shape, of }) =>
        of.map((conflict) => ({ ...conflict, ...at(place), ...(shape === undefined ? {} : { shape }) })),
      ),
      refs: found.refs.map(({ place, ref }) => ({ ...at(place), ...ref })),
      nodes: found.nodes.map(({ place, node }) => ({ ...at(place), ...node })),
      unions: found.unions.map(({ place, union }) => ({ ...at(place), ...union })),
    };
  }

  /** Every named shape the walk asked for, once, with the lookup's answer. */
  askedShapes(): [string, object | undefined][] {
    const shapes = new Map<string, object | undefined>();
    const read = new Set<ShapeMemo>();
    const pending: Asked[] = [...this.asked];
    for (let asked = pending.pop(); asked; asked = pending.pop()) {
      if (!("asked" in asked)) shapes.set(asked[0], asked[1]);
      else if (!read.has(asked)) {
        read.add(asked);
        for (const inner of asked.asked) pending.push(inner);
      }
    }
    return [...shapes];
  }
}

/** The regions found, by place, each as its canonical text. */
function regionsByPlace(contexts: readonly { path: string; schema: Record<string, any> }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const context of contexts) out.set(context.path, canonicalJson(context.schema));
  return out;
}

/** What the walk found beneath one branch of a union, by place relative to it. */
interface BranchSites {
  readonly eval: readonly { readonly place: string; readonly mode: EvalAnnotation }[];
  readonly contexts: readonly { readonly place: string; readonly schema: Record<string, any> }[];
}

/**
 * The conflicts between a union's branches: a site at the union's own path
 * with another mode (or none) in another branch, and a property two branches
 * declare whose sites at and beneath it differ — an eval site, or an
 * `x-telo-context` region, which is an eval meaning too. Once per property.
 */
function branchConflicts(
  union: Record<string, any>,
  keyword: "oneOf" | "anyOf",
  document: Record<string, any>,
  branches: readonly BranchSites[],
  shapes: NamedShapeLookup,
): UnplacedConflict[] {
  if (branches.length < 2 || branches.every((found) => found.eval.length === 0 && found.contexts.length === 0)) return [];
  const sitesBySegment = branches.map((found) => {
    const bySegment = new Map<string, Map<string, EvalAnnotation>>();
    for (const { place, mode } of found.eval) {
      const segment = firstSegment(place);
      let sites = bySegment.get(segment);
      if (!sites) bySegment.set(segment, (sites = new Map()));
      sites.set(place, mode);
    }
    return bySegment;
  });
  // A region's canonical text is computed only where two branches compare it.
  const regionsBySegment = branches.map((found) => {
    const bySegment = new Map<string, Map<string, Record<string, any>>>();
    for (const { place, schema } of found.contexts) {
      const segment = firstSegment(place);
      let regions = bySegment.get(segment);
      if (!regions) bySegment.set(segment, (regions = new Map()));
      regions.set(place, schema);
    }
    return bySegment;
  });
  const texts = new Map<object, string>();
  const textOf = (region: Record<string, any> | undefined): string | undefined => {
    if (!region) return undefined;
    let text = texts.get(region);
    if (text === undefined) texts.set(region, (text = canonicalJson(region)));
    return text;
  };
  // What a branch declares is read only where the sites of two differ.
  const declaredBy: (Set<string> | undefined)[] = [];
  const declared = (branch: number): Set<string> =>
    (declaredBy[branch] ??= declaredSegments((union[keyword] as unknown[])[branch], document, shapes));
  const conflicts: UnplacedConflict[] = [];
  const judged = new Set<string>();
  const conflict = (i: number, j: number, segment: string, place: string): void => {
    judged.add(segment);
    const a = sitesBySegment[i]!.get(segment)?.get(place);
    const b = sitesBySegment[j]!.get(segment)?.get(place);
    const [branch, other] = a !== undefined && b === undefined ? [i, j] : [j, i];
    conflicts.push({
      union,
      document,
      keyword,
      branch,
      other,
      segment,
      place,
      mode: branch === i ? a : b,
      otherMode: branch === i ? b : a,
    });
  };
  const regionConflict = (i: number, j: number, segment: string, place: string): void => {
    judged.add(segment);
    const a = regionsBySegment[i]!.get(segment)?.has(place) === true;
    const b = regionsBySegment[j]!.get(segment)?.has(place) === true;
    const [branch, other] = a && !b ? [i, j] : !a && b ? [j, i] : [i, j];
    conflicts.push({
      union,
      document,
      keyword,
      branch,
      other,
      segment,
      place,
      mode: undefined,
      otherMode: undefined,
      regions: { branch: branch === i ? a : b, other: branch === i ? b : a },
    });
  };
  const differingRegion = (i: number, j: number, segment: string): string | undefined => {
    const mine = regionsBySegment[i]!.get(segment) ?? new Map<string, Record<string, any>>();
    const yours = regionsBySegment[j]!.get(segment) ?? new Map<string, Record<string, any>>();
    return (
      [...mine].find(([place, region]) => textOf(yours.get(place)) !== textOf(region))?.[0] ??
      [...yours].find(([place, region]) => textOf(mine.get(place)) !== textOf(region))?.[0]
    );
  };
  /** Where the eval sites of two branches beneath `segment` differ. */
  const differingSite = (i: number, j: number, segment: string): string | undefined => {
    const mine = sitesBySegment[i]!.get(segment) ?? new Map<string, EvalAnnotation>();
    const yours = sitesBySegment[j]!.get(segment) ?? new Map<string, EvalAnnotation>();
    return (
      [...mine].find(([place, mode]) => yours.get(place) !== mode)?.[0] ??
      [...yours].find(([place, mode]) => mine.get(place) !== mode)?.[0]
    );
  };
  // A branch with a site or a region beneath a segment declares it.
  const declares = (branch: number, segment: string): boolean =>
    sitesBySegment[branch]!.has(segment) || regionsBySegment[branch]!.has(segment) || declared(branch).has(segment);
  /** Whether both branches declare some segment their sites or regions differ beneath. */
  const disagree = (i: number, j: number): boolean => {
    const segments = new Set([i, j].flatMap((k) => [...sitesBySegment[k]!.keys(), ...regionsBySegment[k]!.keys()]));
    return [...segments].some(
      (segment) =>
        segment !== "" &&
        !judged.has(segment) &&
        (differingSite(i, j, segment) !== undefined || differingRegion(i, j, segment) !== undefined) &&
        declares(i, segment) &&
        declares(j, segment),
    );
  };
  for (let i = 0; i < branches.length; i++) {
    for (let j = i + 1; j < branches.length; j++) {
      const own = sitesBySegment[i]!.get("")?.get("");
      const theirs = sitesBySegment[j]!.get("")?.get("");
      if (!judged.has("") && own !== theirs) conflict(i, j, "", "");
      if (!judged.has("") && textOf(regionsBySegment[i]!.get("")?.get("")) !== textOf(regionsBySegment[j]!.get("")?.get(""))) {
        regionConflict(i, j, "", "");
      }
      if (!disagree(i, j)) continue;
      for (const segment of declared(i)) {
        if (segment === "" || judged.has(segment) || !declared(j).has(segment)) continue;
        const differing = differingSite(i, j, segment);
        if (differing !== undefined) {
          conflict(i, j, segment, differing);
          continue;
        }
        const region = differingRegion(i, j, segment);
        if (region !== undefined) regionConflict(i, j, segment, region);
      }
    }
  }
  return conflicts;
}

/** The first segment of a place beneath a union — past a leading repeated
 *  group, which is read at its zero depth. */
export function firstSegment(place: string): string {
  let rest = place;
  while (rest.startsWith("(")) {
    let depth = 0;
    let end = 0;
    for (; end < rest.length; end++) {
      if (rest[end] === "(") depth++;
      else if (rest[end] === ")" && --depth === 0) break;
    }
    rest = rest.slice(end + 2);
  }
  return /^(\[\*\]|\["(?:[^"\\]|\\.)*"\]|\.[^.[(]+)/.exec(rest)?.[1] ?? "";
}

/** The first segments a branch gives a value — its properties, a map's values
 *  and a list's items — through references and nested unions, as the walk
 *  reads them. */
function declaredSegments(
  branch: unknown,
  document: Record<string, any>,
  shapes: NamedShapeLookup,
  stops?: (shape: string) => boolean,
): Set<string> {
  const out = new Set<string>();
  const seen = new Set<object>();
  const pending: { readonly node: unknown; readonly document: Record<string, any> }[] = [{ node: branch, document }];
  for (let at = pending.pop(); at; at = pending.pop()) {
    const { node, document } = at;
    if (!node || typeof node !== "object" || Array.isArray(node) || seen.has(node)) continue;
    seen.add(node);
    const schema = node as Record<string, any>;
    if (typeof schema.$ref === "string") {
      const { shape } = schemaReferenceParts(schema.$ref);
      const target = shape !== undefined && stops?.(shape) ? undefined : resolveSchemaReference(schema.$ref, document, shapes);
      if (target) pending.push(target);
      continue;
    }
    if (schema.properties && typeof schema.properties === "object") {
      for (const key of Object.keys(schema.properties)) out.add(keyStep(key));
    }
    const mapValues = [
      schema.additionalProperties,
      ...Object.values((schema.patternProperties ?? {}) as Record<string, unknown>),
    ];
    if (mapValues.some((value) => value && typeof value === "object")) out.add(".*");
    if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) out.add("[*]");
    const branches = (["oneOf", "anyOf", "allOf"] as const).flatMap((key) => (Array.isArray(schema[key]) ? (schema[key] as unknown[]) : []));
    for (let i = branches.length - 1; i >= 0; i--) pending.push({ node: branches[i], document });
  }
  return out;
}


/**
 * Returns true when a CEL expression path (from walkCelExpressions, e.g. "routes[0].inputs.q")
 * falls within the scope of a context (e.g. "$.routes[*].inputs").
 *
 * The scope is matched directly (no sibling sharing): a context at "$.routes[*].inputs" only
 * applies to expressions whose path starts with "routes[N].inputs", not to other sibling fields.
 * A scope is `$` followed by an eval path, so a region inside a map value or a recursive shape
 * (`$.content(.children[*])*.when`) matches every place it names.
 */
export function pathMatchesScope(exprPath: string, scope: string): boolean {
  return scopeMatchOf(exprPath, scope) !== undefined;
}

/** Where a scope met an expression path: the concrete `prefix` it matched, and
 *  the end of the last index a `[*]` of the scope matched there (0 when it has
 *  none) — the per-scope item a context's annotations navigate from. */
export interface ScopeMatch {
  prefix: string;
  itemEnd: number;
}

const ROOT_MATCH: ScopeMatch = Object.freeze({ prefix: "", itemEnd: 0 });

export function scopeMatchOf(exprPath: string, scope: string): ScopeMatch | undefined {
  // The schema root's scope covers every site, its item the resource itself.
  if (scope === "$") return ROOT_MATCH;
  const stripped = evalPathOfScope(scope) ?? scope;
  if (!stripped) return undefined;
  if (!isEvalPathPattern(stripped)) {
    return evalPathCovers(stripped, exprPath) ? { prefix: stripped, itemEnd: 0 } : undefined;
  }
  const found = matchPattern(
    stripped,
    exprPath,
    captureRegexes,
    (tail) => new RegExp(`^${patternSource(tail, true)}(?=$|[.[])`, "d"),
  );
  if (!found) return undefined;
  const { literal, match } = found;
  let itemEnd = 0;
  for (const span of match.indices?.slice(1) ?? []) {
    if (span && literal + span[1] > itemEnd) itemEnd = literal + span[1];
  }
  return { prefix: exprPath.slice(0, literal + match[0].length), itemEnd };
}

/** Every place a schema says its values are evaluated: the `x-telo-eval` paths,
 *  by mode, plus the scopes of the regions that cover their contents. */
export interface CelEvalSites {
  compile: readonly string[];
  runtime: readonly string[];
  regions: readonly string[];
  /** The step bodies of the shared grammar, as scopes: each a boundary no
   *  enclosing site reaches into ({@link stepBodyAt}). */
  steps?: readonly string[];
  /** The fields whose value is an accessor: named, never evaluated. */
  accessor?: readonly AccessorSite[];
  /** The fields whose CEL is evaluated by whoever their environment names. */
  delegated?: readonly DelegatedSite[];
  /** Every `x-telo-context` region, which says what an accessor chain at a
   *  concrete place may start at ({@link accessorRootsAt}). */
  contexts?: readonly ContextRegion[];
}

export const NO_CEL_EVAL_SITES: CelEvalSites = { compile: [], runtime: [], regions: [] };

export function celEvalSites(
  schema: Record<string, any> | undefined,
  shapes: NamedShapeLookup = NO_NAMED_SHAPES,
): CelEvalSites {
  if (!schema) return NO_CEL_EVAL_SITES;
  // One walk for all four views.
  const found = collectedOf(schema, shapes);
  const root = evalAnnotationOf(schema);
  const compile: string[] = root === "compile" ? ["**"] : [];
  const runtime: string[] = root === "runtime" ? ["**"] : [];
  const accessor: AccessorSite[] = [];
  const delegated: DelegatedSite[] = [];
  for (const site of found.eval) {
    const path = evalPathOf(site.path);
    if (site.mode === "compile") compile.push(path);
    else if (site.mode === "runtime") runtime.push(path);
    else if (site.mode === "accessor") accessor.push({ path });
    else delegated.push({ path, environment: delegatedEnvironmentOf(site.mode)! });
  }
  const contexts = found.contexts.map((context) => ({ scope: `$${context.path}`, schema: context.schema }));
  return {
    compile,
    runtime,
    regions: found.regions.map((path) => `$${path}`),
    steps: found.steps.map((path) => `$${path}`),
    accessor,
    delegated,
    contexts,
  };
}

/**
 * A BASE-FORM CHILD'S OWN FIELDS ARE COMPILE-EVAL WITHOUT ANNOTATION.
 *
 * A definition with `base:` has no controller of its own: the kernel evaluates
 * the mapping once, at `create()`, against `self` — the instance's config — and
 * hands the result to the inherited controller as the parent's config. The
 * child's own schema fields never reach a controller; they exist to be read by
 * `base:`, and the mapping expands whatever compiled value it reads. So every
 * own field is evaluated exactly once at creation against the startup scope,
 * which is what compile-eval IS. Declared here as the rule rather than left as a
 * property of the mapping walk — the `Telo.Provider` posture, where a
 * construction-time-only surface declares compile-eval once for all its fields
 * rather than per field. Without it the rule was off for every inheritance kind
 * (its role is inherited, so a gate reading the kind's own read `undefined`) and the
 * expressions were never typed either: a `!cel "variables.whoo"` passed `telo
 * check` and failed at boot.
 *
 * Read by the kernel's instance production and the analyzer's coverage decision,
 * so the two cannot disagree about which fields a base child evaluates. An
 * explicitly `runtime` own field still wins, through the same overlap rule a
 * root `x-telo-eval: compile` follows.
 */
export const IMPLICIT_COMPILE_SITES: CelEvalSites = { compile: ["**"], runtime: [], regions: [] };

export function implicitEvalSites(
  definition: { base?: unknown } | undefined,
): CelEvalSites {
  return definition?.base != null ? IMPLICIT_COMPILE_SITES : NO_CEL_EVAL_SITES;
}

/** The union of several schemas' sites — a kind's own and its role's, which is
 *  how a `Telo.Provider`'s implicit compile-eval reaches fields the provider
 *  never annotated. */
export function mergeCelEvalSites(...sites: CelEvalSites[]): CelEvalSites {
  return {
    compile: sites.flatMap((s) => s.compile),
    runtime: sites.flatMap((s) => s.runtime),
    regions: sites.flatMap((s) => s.regions),
    steps: sites.flatMap((s) => s.steps ?? []),
    accessor: sites.flatMap((s) => s.accessor ?? []),
    delegated: sites.flatMap((s) => s.delegated ?? []),
    contexts: sites.flatMap((s) => s.contexts ?? []),
  };
}

/** What a kind means along `extends` — the definition registry's answer. */
export interface KindMeanings {
  effectiveKindOf(
    definition: ResourceDefinition | undefined,
  ): { readonly schema?: Record<string, any>; readonly role?: string } | undefined;
  resolve(kind: string): ResourceDefinition | undefined;
}

/** A definition's effective schema and role; a definition the registry does
 *  not hold, its own schema and the role its chain reaches. */
function meaningOf(
  definition: ResourceDefinition,
  kinds: KindMeanings,
): { readonly schema?: Record<string, any>; readonly role?: string } {
  return (
    kinds.effectiveKindOf(definition) ?? {
      schema: definition.schema as Record<string, any> | undefined,
      role: kindRole(definition, (kind) => kinds.resolve(kind)),
    }
  );
}

/**
 * Every place a RESOURCE OF THIS KIND has its values evaluated: the kind's
 * effective schema (an `extends` child is authored against merge(parent, own),
 * and the kernel expands what the merged schema marks), its role's (a
 * `Telo.Provider`'s implicit root compile-eval — a role folds no schema into its
 * kinds, so its sites are read here), and a base-form child's implicit
 * compile-eval.
 */
export function kindCelEvalSites(
  definition: ResourceDefinition | undefined,
  kinds: KindMeanings,
  shapes: NamedShapeLookup,
): CelEvalSites {
  if (!definition) return NO_CEL_EVAL_SITES;
  const { schema, role } = meaningOf(definition, kinds);
  const roleDefinition = role ? kinds.resolve(role) : undefined;
  return mergeCelEvalSites(
    celEvalSites(schema, shapes),
    celEvalSites(roleDefinition && roleDefinition !== definition ? (roleDefinition.schema as Record<string, any> | undefined) : undefined, shapes),
    implicitEvalSites(definition as { base?: unknown }),
  );
}

/**
 * The CEL field rule's sites for a resource of this kind, or undefined when no
 * such rule governs the kind: no definition or effective schema, no role, or a
 * structural `Telo.Template` kind whose CEL the kernel evaluates by other rules.
 */
export function governedCelEvalSites(
  definition: ResourceDefinition | undefined,
  kinds: KindMeanings,
  shapes: NamedShapeLookup,
): CelEvalSites | undefined {
  if (!definition) return undefined;
  const { schema, role } = meaningOf(definition, kinds);
  if (!schema || role === undefined || role === "Telo.Template") return undefined;
  return kindCelEvalSites(definition, kinds, shapes);
}

/**
 * What the value at `path` is to evaluation: evaluated at load (`compile`),
 * evaluated per invocation (`runtime`), an accessor field's value or a part of
 * one (`accessor` — named for the consumer, never evaluated), a delegated
 * field's value or a part of one (`delegated` — evaluated by whoever consumes
 * the output), or null for a field whose value is read as a literal.
 *
 * An annotated field wins over the region it sits in — a field's own annotation
 * is more specific than an enclosing one, and a region resolves to `runtime`
 * because that is what a region IS, a per-invocation scope naming what its
 * expressions can read.
 *
 * Decided per place: a `runtime` mark covers exactly its own subtree, under
 * every kind of compile path (an explicit `compile`, a provider's implicit
 * `**`, a `base:` child's). A place is `compile` iff some compile path covers
 * it and no runtime path does — a field beside a runtime one, and an
 * expression written ABOVE one (whose result fills it with plain data), are
 * compile. The kernel's creation-time expansion reads the same rule: each
 * runtime place is a hole it leaves as written, everything else a compile path
 * covers is evaluated. An accessor or a delegated field is skipped by itself
 * the same way. Vectors: `analyzer/eval-mode-conformance/`.
 *
 * Inside a step body of the shared grammar ({@link stepBodyAt}) only the sites
 * declared beneath it count: an enclosing region, a region or `x-telo-eval` on
 * the step list itself, an implicit compile root (`**`) all stop there.
 *
 * `path` is the `walkCelExpressions` spelling (`routes[0].returns[1].when`).
 */
export function celEvalModeAt(sites: CelEvalSites, path: string): CelEvalMode | null {
  const body = stepBodyAt(sites, path);
  const own = body === undefined ? sites : sitesInsideStepBody(sites, path, body);
  if (accessorSiteAt(own, path)) return "accessor";
  if (delegatedSiteAt(own, path)) return "delegated";
  if (evalPathsCover(own.runtime, path)) return "runtime";
  if (evalPathsCover(own.compile, path)) return "compile";
  if (own.regions.some((scope) => pathMatchesScope(path, scope))) return "runtime";
  return null;
}

/**
 * THE STEP-BODY BOUNDARY: the concrete place (`steps[0].then`) of the innermost
 * step body of the shared grammar holding `path` — at it or beneath it — or
 * undefined where none does. Nothing evaluated outside a step body reaches into
 * one; beneath it the step fragments' own annotations decide, which
 * {@link celEvalModeAt} reads. The one answer every consumer asks: the
 * analyzer's verdicts, the kernel's expansion and deferral, the editor's offer.
 */
export function stepBodyAt(sites: CelEvalSites, path: string): string | undefined {
  let innermost: string | undefined;
  for (const scope of sites.steps ?? []) {
    const prefix = scopeMatchOf(path, scope)?.prefix;
    if (prefix !== undefined && (innermost === undefined || prefix.length > innermost.length)) innermost = prefix;
  }
  return innermost;
}

/** The sites whose place at `path` lies strictly beneath the step body at
 *  `body`: declared inside a step item, never enclosing the list. */
function sitesInsideStepBody(sites: CelEvalSites, path: string, body: string): CelEvalSites {
  const inside = (scope: string): boolean => scopeMatchOf(path, scope)?.prefix.startsWith(`${body}[`) === true;
  const field = (p: string): boolean => p !== "**" && inside(scopeOfEvalPath(p));
  return {
    compile: sites.compile.filter(field),
    runtime: sites.runtime.filter(field),
    regions: sites.regions.filter(inside),
    accessor: (sites.accessor ?? []).filter((site) => field(site.path)),
    delegated: (sites.delegated ?? []).filter((site) => field(site.path)),
  };
}

/** One region in force at a site. */
export interface MatchedContext {
  scope: string;
  schema: Record<string, any>;
}

/**
 * Every region in `contexts` covering `path`, outermost first: each one adds to
 * those enclosing it, a name it declares shadowing theirs. Ordered by how deep
 * the place it matched lies, so a region declared below another is read after
 * it whatever their scope text. A region withholding every root it does not
 * declare hides the ones enclosing it, so none of them is in force.
 */
export function contextChainAt(
  contexts: ReadonlyArray<{ scope: string; schema: Record<string, any> }>,
  path: string,
): MatchedContext[] {
  const matched: Array<MatchedContext & { depth: number; order: number }> = [];
  contexts.forEach((ctx, order) => {
    const match = scopeMatchOf(path, ctx.scope);
    if (match) matched.push({ scope: ctx.scope, schema: ctx.schema, depth: match.prefix.length, order });
  });
  matched.sort((a, b) => a.depth - b.depth || b.order - a.order);
  return [...withinBarrier(matched.map(({ scope, schema }) => ({ scope, schema })))];
}

/**
 * The roots an accessor chain written at the concrete `path` may start at: what
 * the regions in force there bind at an accessor, and whether any other root a
 * placement may bind is accepted. The one reader of an accessor's roots, so the
 * static verdict, the kernel's refusal and the editor decide alike.
 */
export function accessorRootsAt(sites: CelEvalSites, path: string): RootsInScope {
  return rootsInScope(contextChainAt(sites.contexts ?? [], path), "accessor");
}

/** The roots the regions in force at the concrete `path` put in scope of a
 *  delegated expression, beside what its environment supplies. */
export function delegatedRootsAt(sites: CelEvalSites, path: string): RootsInScope {
  return rootsInScope(contextChainAt(sites.contexts ?? [], path), "delegated");
}

/** The accessor field `path` is, or lies beneath. */
export function accessorSiteAt(sites: CelEvalSites, path: string): AccessorSite | undefined {
  return sites.accessor?.find((site) => evalPathCovers(site.path, path));
}

/** The accessor field `path` IS — not a place beneath one. */
export function accessorFieldAt(sites: CelEvalSites, path: string): AccessorSite | undefined {
  return sites.accessor?.find((site) => evalPathIs(site.path, path));
}

/** The delegated field `path` is, or lies beneath. */
export function delegatedSiteAt(sites: CelEvalSites, path: string): DelegatedSite | undefined {
  return sites.delegated?.find((site) => evalPathCovers(site.path, path));
}

/** The delegated field `path` IS — not a place beneath one. */
export function delegatedFieldAt(sites: CelEvalSites, path: string): DelegatedSite | undefined {
  return sites.delegated?.find((site) => evalPathIs(site.path, path));
}

