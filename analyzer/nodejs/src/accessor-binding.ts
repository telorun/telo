/**
 * WHAT AN ACCESSOR FIELD HOLDS — the one reader of `x-telo-eval: accessor`
 * values.
 *
 * An accessor field NAMES a value for the resource's consumer to resolve: a
 * `!path` — a plain member chain rooted at one of the field's context bindings
 * (`row.isDone`) — or a literal. It is typed like any CEL chain and never
 * evaluated, so an expression tag (`!cel`, `!interpolate`) there, a source that
 * is no plain chain, or a tag anywhere beneath the field has nothing to run it.
 *
 * The static verdict (`ACCESSOR_NOT_PLAIN_CHAIN`) and the kernel's refusal at
 * creation (`ERR_ACCESSOR_NOT_PLAIN_CHAIN`) both read this file, and
 * {@link withAccessorBindings} is the one writer — what the kernel delivers and
 * what a rule reads — so the positions refused and the value handed over are
 * decided once. Where else a `!path` is written it is {@link misplacedPaths}'s.
 *
 * Browser-safe; re-imported by the kernel.
 */
import { appendConcreteKey } from "@telorun/sdk";
import type { CelEnvironment } from "@telorun/cel";
import { isCompiledValue } from "@telorun/sdk";
import {
  celExpressionsOf,
  defaultRegistry,
  isPathSentinel,
  isRefSentinel,
  isTaggedSentinel,
  PATH_ENGINE,
  pathChainOfSource,
} from "@telorun/templating";
import { accessChains } from "./cel-access-chains.js";
import { buildCelEnvironment } from "./cel-environment.js";
import { admitsRoot, type RootsInScope } from "./context-undeclared-roots.js";
import { setOwnProperty } from "./own-property.js";
import type { DiagnosticFix } from "./types.js";
import {
  accessorFieldAt,
  accessorRootsAt,
  accessorSiteAt,
  type AccessorSite,
  type CelEvalSites,
} from "./eval-paths.js";

/**
 * What a controller receives at an accessor field: a chain as its root binding
 * and the member names below it, or a literal wrapped so that a literal shaped
 * like a chain is never mistaken for one.
 */
export type AccessorBinding = { root: string; path: string[] } | { value: unknown };

/** A value an accessor field cannot hold, at its concrete path. */
export interface AccessorProblem {
  path: string;
  message: string;
  /** Set when the only fault is a chain rooted at a name the field's context
   *  does not declare. */
  unboundRoot?: string;
  /** The repair, where the expression written is itself a plain chain. */
  fix?: DiagnosticFix;
}

/** One accessor field of a resource: where it is, and what was written there. */
export interface AccessorField {
  site: AccessorSite;
  path: string;
  /** The segments reaching `path` from the resource root. */
  keys: (string | number)[];
  value: unknown;
  /** The roots a chain written here may start at, read at `path`. */
  roots: RootsInScope;
}

/** A tag as either half holds one: the analyzer's sentinel, or the compiled
 *  value the loader put in its place. */
function tagOf(value: unknown): { engine: string; source: string } | undefined {
  if (!isTaggedSentinel(value) && !isCompiledValue(value)) return undefined;
  const { engine, source } = value as { engine?: unknown; source?: unknown };
  return typeof engine === "string" && typeof source === "string" ? { engine, source } : undefined;
}

let compileEnv: CelEnvironment | undefined;

/** True for a tag the loader replaces with a plain value (`!literal`): written
 *  as a tag, held as the literal it stands for. Asked of the engine by compiling
 *  the text, as the loader does, never of the tag's name. */
function isLiteralTag(value: unknown, tag: { engine: string; source: string }): boolean {
  if (isCompiledValue(value) || isRefSentinel(value)) return false;
  const engine = defaultRegistry().get(tag.engine);
  if (!engine || engine.expressionRegions) return false;
  compileEnv ??= buildCelEnvironment();
  const compiled = engine.compile(tag.source, { celEnv: compileEnv });
  return !isCompiledValue(compiled) && !isTaggedSentinel(compiled);
}

function describeRoots(roots: RootsInScope): string {
  const named = roots.names.map((name) => `'${name}'`);
  if (roots.inherits) named.push("any root bound where the resource is placed");
  return named.length > 0 ? named.join(", ") : "none — no x-telo-context binding here exists at an accessor";
}

function isPlainObject(node: unknown): node is Record<string, unknown> {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  const prototype = Object.getPrototypeOf(node);
  return prototype === Object.prototype || prototype === null;
}

/** Every accessor field `resource` fills, at its concrete path. */
export function accessorFields(
  resource: Record<string, unknown>,
  sites: CelEvalSites,
): AccessorField[] {
  if (!sites.accessor?.length) return [];
  const out: AccessorField[] = [];
  const walk = (node: unknown, path: string, keys: (string | number)[]): void => {
    if (path !== "") {
      const site = accessorFieldAt(sites, path);
      if (site) {
        if (node !== undefined) out.push({ site, path, keys, value: node, roots: accessorRootsAt(sites, path) });
        return;
      }
    }
    if (!node || typeof node !== "object" || tagOf(node)) return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[${index}]`, [...keys, index]));
      return;
    }
    const prototype = Object.getPrototypeOf(node);
    if (prototype !== Object.prototype && prototype !== null) return;
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      walk(child, appendConcreteKey(path, key), [...keys, key]);
    }
  };
  walk(resource, "", []);
  return out;
}

/**
 * The tags an author may write where an accessor field's value goes, by engine
 * name: `!path` as the field's whole value, and none anywhere beneath that. What
 * an editor offers there, so it offers nothing {@link accessorProblems} then
 * refuses.
 */
export function accessorTagEngines(atField: boolean): readonly string[] {
  return atField ? [PATH_ENGINE] : [];
}

/** A tag as an accessor field's reader sees one. */
export interface AccessorTag {
  engine: string;
  source: string;
}

/**
 * Why the value written at an accessor field cannot stay — empty when it is a
 * plain chain rooted at one of the field's bindings, or a literal holding no
 * tag.
 *
 * `resolvedEarlier` names the tags the host has already replaced with a value
 * by the time the resource is created, which are literals to this rule: a
 * template body's entry is expanded against `self` before its own creation.
 */
export function accessorProblems(
  field: AccessorField,
  resolvedEarlier: (tag: AccessorTag) => boolean = () => false,
): AccessorProblem[] {
  const { path, value, roots } = field;
  const isLiteral = (node: unknown, tag: AccessorTag) =>
    isLiteralTag(node, tag) || resolvedEarlier(tag);
  const tag = tagOf(value);
  if (tag && !isLiteral(value, tag)) {
    const chain = tag.engine === PATH_ENGINE ? pathChainOfSource(tag.source) : undefined;
    if (!chain) {
      const fix = tag.engine === PATH_ENGINE ? undefined : pathFix(tag, roots);
      return [
        {
          path,
          message:
            `'${path}: !${tag.engine} "${tag.source}"' is not a plain chain. An accessor field ` +
            `names a value for its consumer to resolve and is never evaluated, so it holds a ` +
            `'!path' — a name and the members read from it, rooted at one of the field's ` +
            `bindings (${describeRoots(roots)}) — or a literal value. A call, an operator or ` +
            `interpolation has nothing to run it.${fix ? ` Write '!path "${fix.replacement}"'.` : ""}`,
          ...(fix ? { fix } : {}),
        },
      ];
    }
    if (admitsRoot(roots, chain.root, "accessor")) return [];
    return [
      {
        path,
        unboundRoot: chain.root,
        message:
          `'${path}: !path "${tag.source}"' is not a plain chain the field can name: it starts ` +
          `at '${chain.root}', which the field's context does not declare at an accessor (${describeRoots(roots)}). ` +
          `An accessor field is never evaluated, so a chain there starts at one of its own bindings.`,
      },
    ];
  }
  const problems: AccessorProblem[] = [];
  const walk = (node: unknown, at: string): void => {
    const nested = tagOf(node);
    if (nested) {
      if (isLiteral(node, nested)) return;
      problems.push({
        path: at,
        message:
          `'${at}: !${nested.engine} "${nested.source}"' is written beneath the accessor field ` +
          `'${path}', so it is not a plain chain the field names. An accessor field is never ` +
          `evaluated: it holds one plain chain as its whole value, or a literal with no tag ` +
          `inside it.`,
      });
      return;
    }
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${at}[${index}]`));
      return;
    }
    const prototype = Object.getPrototypeOf(node);
    if (prototype !== Object.prototype && prototype !== null) return;
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      walk(child, appendConcreteKey(at, key));
    }
  };
  walk(value, path);
  return problems;
}

/** True when every value a tag's expressions read is rooted at `self` — a tag
 *  a template body has resolved by the time its entry is created. */
export function readsOnlySelf(tag: AccessorTag): boolean {
  const expressions = celExpressionsOf(tag.engine, tag.source);
  return (
    expressions.length > 0 &&
    expressions.every((expression) => {
      const chains = accessChains(expression);
      return chains.length > 0 && chains.every((chain) => chain[0] === "self");
    })
  );
}

/** The expression `tag` is written with as a `!path`, where it holds exactly one
 *  and that one is a plain chain starting at one of `roots`. */
function pathFix(tag: AccessorTag, roots: RootsInScope): DiagnosticFix | undefined {
  const expressions = celExpressionsOf(tag.engine, tag.source);
  const source = expressions.length === 1 ? expressions[0]!.trim() : undefined;
  const chain = source === undefined ? undefined : pathChainOfSource(source);
  if (source === undefined || !chain || !admitsRoot(roots, chain.root, "accessor")) return undefined;
  // Text beside a hole is more than the value the hole names.
  const alone = tag.source.trim();
  if (alone !== source && !(alone.startsWith("${{") && alone.slice(3).trimStart().startsWith(source) && alone.endsWith("}}"))) {
    return undefined;
  }
  return { replacement: source, tag: PATH_ENGINE };
}

/** What a controller receives for a value {@link accessorProblems} accepts. A
 *  tag `resolvedEarlier` names is a literal of a value not yet known, so it is
 *  wrapped as written and never read as a chain. */
export function accessorBindingOf(
  value: unknown,
  resolvedEarlier: (tag: AccessorTag) => boolean = () => false,
): AccessorBinding {
  const tag = tagOf(value);
  const chain = tag?.engine === PATH_ENGINE && !resolvedEarlier(tag) ? pathChainOfSource(tag.source) : undefined;
  return chain ? { root: chain.root, path: [...chain.path] } : { value };
}

/**
 * Every `!path` of `resource` written anywhere but as an accessor field's value —
 * a place an accessor field's own judgement covers aside — at its concrete path:
 * nothing resolves it there. `skip` names the places judged elsewhere.
 */
export function misplacedPaths(
  resource: Record<string, unknown>,
  sites: CelEvalSites,
  skip: (path: string) => boolean = () => false,
): { path: string; source: string; message: string }[] {
  const out: { path: string; source: string; message: string }[] = [];
  const walk = (node: unknown, path: string): void => {
    if (isPathSentinel(node)) {
      if (!skip(path) && !accessorSiteAt(sites, path)) out.push({ path, source: node.source, message: misplacedPathMessage(path, node.source) });
      return;
    }
    if (!node || typeof node !== "object" || tagOf(node)) return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${path}[${index}]`));
      return;
    }
    if (!isPlainObject(node)) return;
    for (const [key, child] of Object.entries(node)) walk(child, appendConcreteKey(path, key));
  };
  walk(resource, "");
  return out;
}

/** Why a `!path` at `path` stands nowhere it is read. */
export function misplacedPathMessage(path: string, source: string): string {
  return (
    `'${path}: !path "${source}"' names a place, and nothing resolves it here: a '!path' is written only as the ` +
    `whole value of a field its kind marks 'x-telo-eval: accessor'. Write '!cel' for a computed value, or a literal.`
  );
}

/**
 * `resource` with each accessor field replaced by its binding — the one writer.
 * Every container on the way to a field is copied, so the resource handed in
 * keeps what its author wrote; with no field it is returned by identity.
 */
export function withAccessorBindings<T extends Record<string, unknown>>(
  resource: T,
  fields: readonly AccessorField[],
  resolvedEarlier?: (tag: AccessorTag) => boolean,
): T {
  if (fields.length === 0) return resource;
  const copied = new Set<object>();
  const copy = (holder: Record<string | number, unknown>, key: string | number) => {
    const child = holder[key] as object;
    if (copied.has(child)) return child as Record<string | number, unknown>;
    const fresh = (Array.isArray(child) ? [...child] : { ...child }) as Record<
      string | number,
      unknown
    >;
    copied.add(fresh);
    setOwnProperty(holder, key, fresh);
    return fresh;
  };
  const root = { ...resource } as Record<string | number, unknown>;
  for (const { keys, value } of fields) {
    let holder = root;
    for (const key of keys.slice(0, -1)) holder = copy(holder, key);
    setOwnProperty(holder, keys[keys.length - 1]!, accessorBindingOf(value, resolvedEarlier));
  }
  return root as T;
}
