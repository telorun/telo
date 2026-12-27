/**
 * WHAT A DELEGATED FIELD HOLDS — the one reader of
 * `x-telo-eval: { mode: delegated, environment }` values.
 *
 * A delegated field's CEL is evaluated by whoever consumes the resource's
 * output, under the environment the field names. Its value is a literal, an
 * expression (`!cel`, or an `!interpolate`, which is the CEL it means), or a map
 * or list holding expressions at any depth.
 *
 * {@link delegatedProblems} is the judgement the kernel makes of a value when it
 * creates the resource — that every root is in scope and every function is
 * supplied, what `telo check` decides over the typed environment — and
 * {@link withDelegatedBindings} the one writer: what the kernel delivers, with
 * what each `variables` read — and each read of a loop binding the expression
 * closes over — reaches written in as a literal, and what a rule reads.
 *
 * Browser-safe; re-imported by the kernel.
 */
import {
  parseExpression,
  plainMemberChain,
  rootReferences,
  serializeTree,
  substituteRootMembers,
  walkTree,
  type CelNode,
} from "@telorun/cel";
import { appendConcreteKey } from "@telorun/sdk";
import { isCompiledValue } from "@telorun/sdk";
import { CEL_ENGINE, interpolateEngine, isTaggedSentinel, literalFragments, readInterpolationHoles } from "@telorun/templating";
import type { AccessorTag } from "./accessor-binding.js";
import { parseCelSource } from "./cel-environment.js";
import { KERNEL_ROOTS } from "./kernel-roots.js";
import { unsuppliedFunctionReason, type CelEnvironmentShape } from "./cel-environment-document.js";
import { admitsRoot, type RootsInScope } from "./context-undeclared-roots.js";
import { delegatedFieldAt, delegatedRootsAt, type CelEvalSites, type DelegatedSite } from "./eval-paths.js";
import { setOwnProperty } from "./own-property.js";

/** Where an expression was written, the same on every host: the module's own
 *  name, the file relative to the module's root, and a one-based position. */
export interface DelegatedLocation {
  readonly module: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

/**
 * What a controller receives at a delegated field: an expression as canonical
 * source — where it was written, and its chain exactly when it is a plain member
 * chain — a value holding no expression whole, or the map or list holding one.
 */
export type DelegatedBinding =
  | { expression: string; location?: DelegatedLocation; chain?: { root: string; path: string[] } }
  | { value: unknown }
  | { map: Record<string, DelegatedBinding> }
  | { list: DelegatedBinding[] };

/** One delegated field of a resource: where it is, and what was written there. */
export interface DelegatedField {
  readonly site: DelegatedSite;
  readonly path: string;
  /** The segments reaching `path` from the resource root. */
  readonly keys: (string | number)[];
  readonly value: unknown;
  /** The roots the field's regions put in scope there. */
  readonly roots: RootsInScope;
}

/** Why an expression of a delegated field cannot be handed on, at its path. */
export interface DelegatedProblem {
  readonly path: string;
  readonly code: "FUNCTION_CALL_UNBOUND" | "CEL_UNKNOWN_IDENTIFIER" | "CEL_SYNTAX_ERROR";
  readonly message: string;
}

/** How a delegated value is written as what a controller receives. */
export interface DelegatedWriting {
  /** What `variables` holds in the declaring module; absent, a read of it is
   *  left in the expression — a rule's view, judged before any value exists. */
  readonly variables?: Readonly<Record<string, unknown>>;
  /** The names the declaring module declares as `variables:`, held or not; absent, the names
   *  `variables` holds. */
  readonly declaredVariables?: ReadonlySet<string>;
  /** Where the expression at a concrete path was written. */
  readonly locate?: (path: string) => DelegatedLocation | undefined;
  /** The tags a host has replaced with a value by the time the resource is
   *  created: literals of values not yet known, kept as written. */
  readonly resolvedEarlier?: (tag: AccessorTag) => boolean;
  /** The names a call's receiver may be in the declaring module, as every other
   *  expression of it is read with. */
  readonly moduleNames?: ReadonlySet<string>;
  /** The bindings of the loops the expression at a leaf closes over — an emitted
   *  item's — each by its name as its `key`, `index` and `value`, written into it
   *  as `variables` is; absent, nothing. */
  readonly loopBindings?: (leaf: unknown) => Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined;
}

/** A tag as either half holds one: the analyzer's sentinel, or the compiled
 *  value the loader put in its place. */
function tagOf(value: unknown): AccessorTag | undefined {
  if (!isTaggedSentinel(value) && !isCompiledValue(value)) return undefined;
  const { engine, source } = value as { engine?: unknown; source?: unknown };
  return typeof engine === "string" && typeof source === "string" ? { engine, source } : undefined;
}

/** True for a tag whose value an evaluator computes: `!cel` and `!interpolate`.
 *  Any other holds a value the kernel puts there when it creates the resource. */
export function isDelegatedExpression(tag: AccessorTag): boolean {
  return tag.engine === CEL_ENGINE || tag.engine === interpolateEngine.name;
}

/** The tree of the CEL a tag means — an `!interpolate` its text joined with
 *  `string(<hole>)` for each hole — or undefined where it does not read. */
export function delegatedTree(tag: AccessorTag, moduleNames?: ReadonlySet<string>): CelNode | undefined {
  const read = (source: string): CelNode | undefined => {
    const parsed = moduleNames ? parseCelSource(source, moduleNames) : parseExpression(source);
    return parsed && parsed.diagnostics.length === 0 ? parsed.root : undefined;
  };
  if (tag.engine === CEL_ENGINE) return read(tag.source);
  if (tag.engine !== interpolateEngine.name) return undefined;
  const reading = readInterpolationHoles(tag.source);
  if (!reading.ok) return undefined;
  const fragments = literalFragments(tag.source, reading.holes);
  const range: [number, number] = [0, tag.source.length];
  const text = (value: string): CelNode => ({ kind: "literal", literal: { type: "string", value }, range });
  const parts: CelNode[] = fragments[0] === "" ? [] : [text(fragments[0]!)];
  for (const [index, hole] of reading.holes.entries()) {
    const value = read(hole.expr);
    if (!value) return undefined;
    parts.push({ kind: "call", name: "string", nameRange: range, args: [value], range });
    if (fragments[index + 1] !== "") parts.push(text(fragments[index + 1]!));
  }
  if (parts.length === 0) return text("");
  return parts.reduce((left, right) => ({ kind: "binary", operator: "+", left, right, range }) as unknown as CelNode);
}

function isPlainObject(node: unknown): node is Record<string, unknown> {
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  const prototype = Object.getPrototypeOf(node);
  return prototype === Object.prototype || prototype === null;
}

/** Every delegated field `resource` fills, at its concrete path. */
export function delegatedFields(resource: Record<string, unknown>, sites: CelEvalSites): DelegatedField[] {
  if (!sites.delegated?.length) return [];
  const out: DelegatedField[] = [];
  const walk = (node: unknown, path: string, keys: (string | number)[]): void => {
    if (path !== "") {
      const site = delegatedFieldAt(sites, path);
      if (site) {
        if (node !== undefined) out.push({ site, path, keys, value: node, roots: delegatedRootsAt(sites, path) });
        return;
      }
    }
    if (tagOf(node)) return;
    if (Array.isArray(node)) node.forEach((item, index) => walk(item, `${path}[${index}]`, [...keys, index]));
    else if (isPlainObject(node)) {
      for (const [key, child] of Object.entries(node)) walk(child, appendConcreteKey(path, key), [...keys, key]);
    }
  };
  walk(resource, "", []);
  return out;
}

/** Every expression written in a delegated field, at its concrete path. */
function expressionsIn(
  field: Pick<DelegatedField, "path" | "value">,
  resolvedEarlier: (tag: AccessorTag) => boolean,
): { path: string; tag: AccessorTag; leaf: unknown }[] {
  const out: { path: string; tag: AccessorTag; leaf: unknown }[] = [];
  const walk = (node: unknown, path: string): void => {
    const tag = tagOf(node);
    if (tag) {
      if (isDelegatedExpression(tag) && !resolvedEarlier(tag)) out.push({ path, tag, leaf: node });
      return;
    }
    if (Array.isArray(node)) node.forEach((item, index) => walk(item, `${path}[${index}]`));
    else if (isPlainObject(node)) for (const [key, child] of Object.entries(node)) walk(child, appendConcreteKey(path, key));
  };
  walk(field.value, field.path);
  return out;
}

/**
 * Why an expression of `field` cannot be handed to `environment` — a root
 * nothing puts in scope there, a `variables` read no literal can be written for,
 * a module's function, or a catalog function the environment does not supply —
 * each distinct finding once per expression. Empty when every one can.
 */
export function delegatedProblems(
  field: DelegatedField,
  environment: CelEnvironmentShape,
  writing: DelegatedWriting = {},
): DelegatedProblem[] {
  const problems: DelegatedProblem[] = [];
  for (const { path, tag, leaf } of expressionsIn(field, writing.resolvedEarlier ?? (() => false))) {
    const loops = writtenLoops(writing, leaf);
    const inScope = new Set(
      [...Object.keys(environment.context), ...field.roots.names, ...loops.map(([name]) => name)].filter((name) => !KERNEL_ROOTS.includes(name)),
    );
    const at = `'${path}: !${tag.engine} "${tag.source}"'`;
    const report = (code: DelegatedProblem["code"], message: string): void => {
      problems.push({ path, code, message: `${at} ${message}` });
    };
    const tree = delegatedTree(tag, writing.moduleNames);
    if (!tree) {
      report("CEL_SYNTAX_ERROR", "does not read as CEL.");
      continue;
    }
    for (const root of rootReferences(tree)) {
      if (root === "variables" || inScope.has(root) || admitsRoot(field.roots, root, "delegated")) continue;
      report(
        "CEL_UNKNOWN_IDENTIFIER",
        `reads '${root}', which is not in scope: the expression is delegated to '${environment.name}', which evaluates it ` +
          `over ${[...inScope].sort().map((name) => `'${name}'`).join(", ") || "nothing"} and the module's variables` +
          `${field.roots.inherits ? ", and every root bound where the resource is placed" : ""}.`,
      );
    }
    const substituted = writing.variables
      ? substituteRootMembers(tree, "variables", writing.variables, writing.declaredVariables)
      : undefined;
    if (substituted && !substituted.ok) {
      report(
        "CEL_UNKNOWN_IDENTIFIER",
        substituted.whole
          ? `reads \`variables\` as a whole; every value an expression delegated to '${environment.name}' reads is written ` +
              `into what it is handed, so name the variable (\`variables.<name>\`).`
          : `reads '${substituted.at}', which cannot be written into an expression delegated to '${environment.name}': ${substituted.reason}.`,
      );
    }
    for (const [name, record] of loops) {
      const written = substituteRootMembers(tree, name, record);
      if (written.ok) continue;
      report(
        "CEL_UNKNOWN_IDENTIFIER",
        written.whole
          ? `reads \`${name}\` as a whole; every value an expression delegated to '${environment.name}' reads is written ` +
              `into what it is handed, so name the member it reads (\`${name}.<member>\`).`
          : `reads '${written.at}', which cannot be written into an expression delegated to '${environment.name}': ${written.reason}.`,
      );
    }
    const called = new Set<string>();
    for (const node of walkTree(tree)) {
      if (node.kind === "qcall") {
        const name = `${node.namespace}.${node.name}`;
        if (called.has(name)) continue;
        called.add(name);
        report(
          "FUNCTION_CALL_UNBOUND",
          `calls '${name}', and no module function is bound here: the expression is delegated to '${environment.name}', ` +
            `which evaluates it where no module's functions are.`,
        );
      } else if (node.kind === "call" || node.kind === "receiverCall") {
        if (called.has(node.name)) continue;
        called.add(node.name);
        const reason = unsuppliedFunctionReason(node.name, environment);
        if (reason !== undefined) report("FUNCTION_CALL_UNBOUND", `cannot be evaluated: ${reason}.`);
      }
    }
  }
  return problems;
}

/** The loop bindings written into the expression at `leaf`, a kernel root's name never among them. */
function writtenLoops(writing: DelegatedWriting, leaf: unknown): [string, Readonly<Record<string, unknown>>][] {
  return Object.entries(writing.loopBindings?.(leaf) ?? {}).filter(([name]) => !KERNEL_ROOTS.includes(name));
}

/** What a controller receives for a value {@link delegatedProblems} accepts,
 *  written at `path`. */
export function delegatedBindingOf(value: unknown, path: string, writing: DelegatedWriting = {}): DelegatedBinding {
  const expressionOf = (node: unknown): AccessorTag | undefined => {
    const tag = tagOf(node);
    return tag && isDelegatedExpression(tag) && !writing.resolvedEarlier?.(tag) ? tag : undefined;
  };
  const holdsExpression = (node: unknown): boolean => {
    if (tagOf(node)) return expressionOf(node) !== undefined;
    if (Array.isArray(node)) return node.some(holdsExpression);
    return isPlainObject(node) && Object.values(node).some(holdsExpression);
  };
  const bind = (node: unknown, at: string): DelegatedBinding => {
    const tag = expressionOf(node);
    if (tag) {
      const read = delegatedTree(tag, writing.moduleNames);
      if (!read) return { value: node };
      const substituted = writing.variables
        ? substituteRootMembers(read, "variables", writing.variables, writing.declaredVariables)
        : undefined;
      let tree = substituted?.ok ? substituted.tree : read;
      for (const [name, record] of writtenLoops(writing, node)) {
        const written = substituteRootMembers(tree, name, record);
        if (written.ok) tree = written.tree;
      }
      const chain = plainMemberChain(tree);
      const location = writing.locate?.(at);
      return {
        expression: serializeTree(tree),
        ...(location ? { location } : {}),
        // A variable still unread names nothing its evaluator holds.
        ...(chain && chain.root !== "variables" ? { chain: { root: chain.root, path: [...chain.path] } } : {}),
      };
    }
    if (!holdsExpression(node)) return { value: node };
    if (Array.isArray(node)) return { list: node.map((item, index) => bind(item, `${at}[${index}]`)) };
    const map: Record<string, DelegatedBinding> = {};
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) setOwnProperty(map, key, bind(child, appendConcreteKey(at, key)));
    return { map };
  };
  return bind(value, path);
}

/**
 * `resource` with each delegated field replaced by what a controller receives
 * for it — the one writer. Every container on the way to a field is copied, so
 * the resource handed in keeps what its author wrote; with no field it is
 * returned by identity.
 */
export function withDelegatedBindings<T extends Record<string, unknown>>(
  resource: T,
  fields: readonly DelegatedField[],
  writing: DelegatedWriting = {},
): T {
  if (fields.length === 0) return resource;
  const copied = new Set<object>();
  const copy = (holder: Record<string | number, unknown>, key: string | number) => {
    const child = holder[key] as object;
    if (copied.has(child)) return child as Record<string | number, unknown>;
    const fresh = (Array.isArray(child) ? [...child] : { ...child }) as Record<string | number, unknown>;
    copied.add(fresh);
    setOwnProperty(holder, key, fresh);
    return fresh;
  };
  const root = { ...resource } as Record<string | number, unknown>;
  for (const { keys, value, path } of fields) {
    let holder = root;
    for (const key of keys.slice(0, -1)) holder = copy(holder, key);
    setOwnProperty(holder, keys[keys.length - 1]!, delegatedBindingOf(value, path, writing));
  }
  return root as T;
}
