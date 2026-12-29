import {
  CelEnvironment,
  CelEvaluationError,
  celResultToPlainJson,
  parseExpression,
  registerFunctionCatalog,
  representBySchema,
  rootMemberReads,
  rootReferences,
  type CelNode,
} from "@telorun/cel";
import { clockSeconds, currentLocale } from "./ambient-roots.js";
import { reportFailure } from "./failure-log.js";
import { metaOf, type Roots } from "./scope.js";

/** A place a delegated field names: a root and the members read from it. */
export interface Chain {
  root: string;
  path: string[];
}

/** A delegated value as the page document carries it: an expression the renderer evaluates, a fixed value, or a map or list holding either. */
export type Binding =
  | { expression: string; chain?: Chain }
  | { value: unknown }
  | { map: Record<string, Binding> }
  | { list: Binding[] };

/** What a field that names a place carries: the path, or a fixed value. */
export type PathBinding = Chain | { value: unknown };

/**
 * What evaluating a delegated value comes to: a value, nothing (null, or a plain
 * chain with a missing step or root), or a failure.
 */
export type Outcome =
  | { kind: "value"; value: unknown }
  | { kind: "nothing" }
  | { kind: "failure"; message: string; code?: string; expression: string };

const NOTHING: Outcome = { kind: "nothing" };

/** The libraries the renderer's environment supplies, `Ui.Renderer`'s. */
const LIBRARIES = { base64: 1, json: 1 };

/** The roots the renderer holds itself, bound from its own state wherever an expression reads them. */
const AMBIENT = new Set(["clock", "locale"]);

const text = new TextEncoder();
const utf8 = new TextDecoder();

function base64Encode(value: string): string {
  let binary = "";
  for (const byte of text.encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64Decode(value: string): string {
  const binary = atob(value);
  return utf8.decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

interface Engine {
  environment: CelEnvironment;
  timestamps: (seconds: number) => unknown;
}

let engine: Engine | undefined;

function engineOf(): Engine {
  if (engine) return engine;
  const environment = new CelEnvironment({ unlistedVariablesAreDyn: true });
  registerFunctionCatalog(environment, {
    libraries: LIBRARIES,
    handlers: {
      base64Encode,
      base64Decode,
      json: (value) => JSON.stringify(celResultToPlainJson(value)) ?? "null",
    },
  });
  const stamp = environment.compile("timestamp(at)");
  let last: { seconds: number; value: unknown } | undefined;
  const timestamps = (seconds: number): unknown => {
    if (last?.seconds !== seconds) last = { seconds, value: stamp.evaluate({ at: BigInt(seconds) }) };
    return last.value;
  };
  return (engine = { environment, timestamps });
}

interface Compiled {
  program?: ReturnType<CelEnvironment["compile"]>;
  reads: readonly string[];
  tree?: CelNode;
  /** Why the expression cannot run at all. */
  refusal?: string;
}

const compiled = new Map<string, Compiled>();

/** An expression compiled once per page load, with the roots it reads. */
function compile(expression: string): Compiled {
  const held = compiled.get(expression);
  if (held) return held;
  let made: Compiled;
  try {
    const parsed = parseExpression(expression);
    if (parsed.diagnostics.length > 0) made = { reads: [], refusal: parsed.diagnostics[0]!.message };
    else made = { reads: rootReferences(parsed.root), tree: parsed.root, program: engineOf().environment.compile(expression) };
  } catch (error) {
    made = { reads: [], refusal: error instanceof Error ? error.message : String(error) };
  }
  compiled.set(expression, made);
  return made;
}

/** Every expression in the value, as compiled. */
function* expressionsOf(binding: Binding | null | undefined): Generator<Compiled> {
  if (!binding) return;
  if ("expression" in binding) yield compile(binding.expression);
  else if ("map" in binding) for (const member of Object.values(binding.map)) yield* expressionsOf(member);
  else if ("list" in binding) for (const member of binding.list) yield* expressionsOf(member);
}

/** The roots an expression reads anywhere in the value, from the engine's tree query. */
function rootsRead(binding: Binding | null | undefined): ReadonlySet<string> {
  const found = new Set<string>();
  for (const { reads } of expressionsOf(binding)) for (const name of reads) found.add(name);
  return found;
}

/** The roots the expressions of all the values read. */
export function readsAny(bindings: readonly Binding[]): ReadonlySet<string> {
  return new Set(bindings.flatMap((binding) => [...rootsRead(binding)]));
}

/** Whether any expression in the value reads the root. */
export const readsRoot = (binding: Binding | null | undefined, root: string): boolean => rootsRead(binding).has(root);

/** The members of a root the value reads by name, or `all` where an expression reads the root as a whole. */
export function membersRead(binding: Binding | null | undefined, root: string): ReadonlySet<string> | "all" {
  const found = new Set<string>();
  for (const { tree } of expressionsOf(binding)) {
    for (const read of tree === undefined ? [] : rootMemberReads(tree, root)) {
      if (read.whole) return "all";
      found.add(String(read.steps[0]!.key));
    }
  }
  return found;
}

const bound = new WeakMap<object, WeakMap<object, unknown>>();

/** A root's value in the representation its schema declares: an integer is an int64. */
function represented(value: unknown, schema: unknown): unknown {
  if (schema === undefined || value === null || typeof value !== "object" || typeof schema !== "object" || schema === null) {
    return schema === undefined ? value : representBySchema(value, schema);
  }
  let bySchema = bound.get(value);
  if (!bySchema) bound.set(value, (bySchema = new WeakMap()));
  if (!bySchema.has(schema)) bySchema.set(schema, representBySchema(value, schema));
  return bySchema.get(schema);
}

/** The value of a root the renderer holds itself. */
function ambient(name: string): unknown {
  if (name === "clock") return { now: engineOf().timestamps(clockSeconds()) };
  const { lang, timeZone } = currentLocale();
  return { lang, timeZone };
}

/** The plain walk of a chain over plain roots: nothing where a step or the root is missing. */
function walk(roots: Roots, chain: Chain): unknown {
  if (!Object.hasOwn(roots, chain.root)) return undefined;
  let at: unknown = roots[chain.root];
  for (const key of chain.path) {
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, key)) return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}

/** Why an expression does not evaluate, as the engine words it. */
function failed(expression: string, error: unknown, roots: Roots): Outcome {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof CelEvaluationError ? error.code : undefined;
  reportFailure(metaOf(roots).document, expression, message);
  return { kind: "failure", message, ...(code === undefined ? {} : { code }), expression };
}

function evaluateExpression(expression: string, chain: Chain | undefined, roots: Roots, site: "any" | "boolean"): Outcome {
  if (chain && !AMBIENT.has(chain.root)) {
    const read = walk(roots, chain);
    return usable(read === undefined || read === null ? NOTHING : { kind: "value", value: read }, expression, site, roots);
  }
  const made = compile(expression);
  if (made.refusal !== undefined || made.program === undefined) return failed(expression, new Error(made.refusal), roots);
  const schemas = metaOf(roots).schemas;
  const activation: Record<string, unknown> = {};
  for (const name of made.reads) {
    if (AMBIENT.has(name)) activation[name] = ambient(name);
    else if (Object.hasOwn(roots, name) && roots[name] !== undefined) activation[name] = represented(roots[name], schemas[name]);
  }
  let plain: unknown;
  try {
    plain = celResultToPlainJson(made.program.evaluate(activation));
  } catch (error) {
    return failed(expression, error, roots);
  }
  return usable(plain === null || plain === undefined ? NOTHING : { kind: "value", value: plain }, expression, site, roots);
}

function usable(outcome: Outcome, expression: string, site: "any" | "boolean", roots: Roots): Outcome {
  if (site === "boolean" && outcome.kind === "value" && typeof outcome.value !== "boolean") {
    return failed(expression, new Error("the expression must answer true or false"), roots);
  }
  return outcome;
}

/**
 * The outcome of a delegated value over the roots in scope. A fixed value is
 * used as written, null included. A map or list is a value whose members
 * left out are the ones holding nothing; any member that fails fails it.
 * `site: "boolean"` is where only a boolean is usable.
 */
export function evaluate(binding: Binding, roots: Roots, site: "any" | "boolean" = "any"): Outcome {
  if ("value" in binding) return { kind: "value", value: binding.value };
  if ("expression" in binding) return evaluateExpression(binding.expression, binding.chain, roots, site);
  if ("map" in binding) {
    const value: Record<string, unknown> = {};
    for (const [name, member] of Object.entries(binding.map)) {
      const outcome = evaluate(member, roots);
      if (outcome.kind === "failure") return outcome;
      if (outcome.kind === "value") value[name] = outcome.value;
    }
    return { kind: "value", value };
  }
  const value: unknown[] = [];
  for (const member of binding.list) {
    const outcome = evaluate(member, roots);
    if (outcome.kind === "failure") return outcome;
    if (outcome.kind === "value") value.push(outcome.value);
  }
  return { kind: "value", value };
}

/** Reports a value a site cannot use as the failure it is, as a failed expression is. */
export function reportUnusable(binding: Binding, roots: Roots, message: string): void {
  if ("expression" in binding) reportFailure(metaOf(roots).document, binding.expression, message);
}

/** The value a binding names: undefined for nothing and for a failure alike. */
export function valueOf(binding: Binding | null | undefined, roots: Roots): unknown {
  if (!binding) return undefined;
  const outcome = evaluate(binding, roots);
  return outcome.kind === "value" ? outcome.value : undefined;
}

/** Whether a delegated boolean holds: only an expression that answers `true` does. */
export function holds(binding: Binding | null | undefined, roots: Roots): boolean {
  if (!binding) return true;
  const outcome = evaluate(binding, roots, "boolean");
  return outcome.kind === "value" && outcome.value === true;
}

/** The value a field naming a place reads: nothing where a step or the root is missing. */
export function readPath(binding: PathBinding, roots: Roots): unknown {
  if ("value" in binding) return binding.value;
  const read = walk(roots, binding);
  return read === null ? undefined : read;
}

/** The place a delegated value names, when it is exactly a plain member chain. */
export const chainOf = (binding: Binding | null | undefined): Chain | undefined => (binding && "expression" in binding ? binding.chain : undefined);

/** The property of `row` a value names when it is exactly `row.<property>`: what a relation or a sort belongs to. */
export function rowProperty(binding: Binding | null | undefined): string | undefined {
  const chain = chainOf(binding);
  return chain?.root === "row" && chain.path.length === 1 ? chain.path[0] : undefined;
}

