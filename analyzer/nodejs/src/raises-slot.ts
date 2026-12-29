/**
 * The single reader of `x-telo-raises` — a field, or an input, whose presence
 * makes the kind raise codes. On a field of its `schema`, into the catch lists
 * around the resource:
 *
 * ```yaml
 * guarded:
 *   $ref: "telo://Self/Guard"
 *   x-telo-raises: [ERR_REFUSED]
 * ```
 *
 * Wherever a resource holds a value at the field, the codes reach every catch
 * list of the object holding it, every list of each resource that object reaches
 * through a `throwsThrough` slot, and every scope list above those — each list
 * receiving only the codes its own `x-telo-catches-for.raises` names. That is
 * what types a catch-all where the codes can arrive, and only there
 * (`CatchLadder.receivedOf`). Each code is named, never restated: its data lives
 * in the kind's own `throws.codes`.
 *
 * On an input — a property of the kind's `inputType` — the call raises them:
 *
 * ```yaml
 * inputType:
 *   properties:
 *     expected: { type: string, x-telo-raises: [ERR_STALE] }
 * ```
 *
 * A code an input names is owed at a call only where one of the inputs naming
 * it is written there, or what the call writes cannot be read
 * (`call-arguments.ts`); a `catches:` entry may name it either way
 * (`ThrowsUnion.unraised`). A code nothing names, or that a field names too, is
 * owed at every call.
 *
 * Lenient here: an unreadable value raises nothing, and {@link raisesProblems}
 * is the strict half (`RAISES_INVALID`). Read only by the analyzer.
 *
 * Browser-safe: no Node built-ins.
 */
import { appendConcreteKey } from "@telorun/sdk";
import { readInputContract } from "./holder-members.js";
import { membersOf } from "./idempotent-input.js";
import { resolveSchemaPointer } from "./manifest-navigation.js";
import type { ReadReporter } from "./read-place.js";
import type { NamedShapeLookup } from "./schema-reference.js";
import { foldTypeExtends } from "./type-field-schema.js";
import { schemaChildren } from "./value-schema-slot.js";

export const RAISES_ANNOTATION = "x-telo-raises";

const CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/;

function isObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The codes a schema node declares raised, or undefined. */
export function readRaises(node: Record<string, any> | undefined): readonly string[] | undefined {
  const raw = node?.[RAISES_ANNOTATION];
  if (!Array.isArray(raw)) return undefined;
  const codes = raw.filter((code): code is string => typeof code === "string" && CODE_PATTERN.test(code));
  return codes.length > 0 ? codes : undefined;
}

/** A field present in a resource that raises codes, and the object holding it. */
export interface RaiseSite {
  /** Concrete path of the object holding the field; `""` for the resource itself. */
  readonly holder: string;
  readonly codes: readonly string[];
}

/** Every annotated field a resource holds a value at, schema and data in tandem. */
export function raiseSites(schema: unknown, data: unknown): RaiseSite[] {
  const out: RaiseSite[] = [];
  if (!isObject(schema)) return out;
  const seen = new Set<object>();
  const deref = (node: Record<string, any>): Record<string, any> => {
    let current = node;
    const visited = new Set<object>();
    while (typeof current.$ref === "string" && current.$ref.startsWith("#") && !visited.has(current)) {
      visited.add(current);
      const target = resolveSchemaPointer(schema, current.$ref);
      if (!isObject(target)) break;
      current = target;
    }
    return current;
  };
  const walk = (node: Record<string, any>, value: unknown, path: string): void => {
    if (!isObject(node) || value === undefined || value === null) return;
    if (isObject(value) && seen.has(value)) return;
    const resolved = deref(node);
    if (Array.isArray(value)) {
      if (isObject(resolved.items)) value.forEach((item, i) => walk(resolved.items, item, `${path}[${i}]`));
      return;
    }
    if (!isObject(value)) return;
    seen.add(value);
    if (isObject(resolved.properties)) {
      for (const [key, child] of Object.entries(resolved.properties as Record<string, unknown>)) {
        if (!isObject(child) || value[key] === undefined) continue;
        const codes = readRaises(child);
        if (codes) out.push({ holder: path, codes });
        walk(child, value[key], appendConcreteKey(path, key));
      }
    }
  };
  walk(schema, data, "");
  return out;
}

/** A kind's input contract with the document its references resolve in, its
 *  `extends` parents folded; undefined where it cannot be read. */
function inputContract(inputType: unknown, shapes: NamedShapeLookup | undefined): { node: Record<string, any>; document: Record<string, any> } | undefined {
  if (!isObject(inputType) || inputType.extends === undefined || !isObject(inputType.schema)) return readInputContract(inputType, shapes);
  const node = foldTypeExtends(inputType.schema, inputType.extends, (parent) =>
    isObject(parent) && typeof parent.$ref === "string" ? shapes?.(parent.$ref) : undefined,
  );
  return { node, document: node };
}

/**
 * Per code, the inputs of a kind raising it: those its input contract
 * (`inputType`, as the kind declares or inherits it) marks. An input with a
 * `default:` is in every call, so a code it names is owed at every one, as a
 * code a field of the kind's `schema` names is.
 */
export function raisingInputs(
  inputType: unknown,
  schema: unknown,
  shapes: NamedShapeLookup | undefined,
): ReadonlyMap<string, readonly string[]> {
  const out = new Map<string, string[]>();
  const contract = inputContract(inputType, shapes);
  if (!contract) return out;
  const always = new Set<string>();
  for (const [input, parts] of membersOf(contract.node, contract.document, shapes)) {
    const codes = new Set(parts.flatMap(({ node }) => readRaises(node) ?? []));
    if (parts.some(({ node }) => node.default !== undefined)) codes.forEach((code) => always.add(code));
    for (const code of codes) out.set(code, [...(out.get(code) ?? []), input]);
  }
  if (out.size === 0) return out;
  if (isObject(schema)) for (const { node } of annotatedNodes(schema, "schema")) readRaises(node)?.forEach((code) => always.add(code));
  for (const code of always) out.delete(code);
  return out;
}

/** The inputs `inputType` declares; none where it cannot be read. */
export function contractInputs(inputType: unknown, shapes: NamedShapeLookup | undefined): ReadonlySet<string> {
  const contract = inputContract(inputType, shapes);
  return new Set(contract ? membersOf(contract.node, contract.document, shapes).keys() : []);
}

/** What `x-telo-raises` reads: whether the field holds a value, which decides
 *  whether the codes are raised. */
export const raisesReads: ReadReporter = ({ at }) => [{ kind: "value", keys: at }];

/** Whether the concrete path `path` lies at or under the object at `holder`. */
export function withinHolder(path: string, holder: string): boolean {
  return holder === "" || path === holder || path.startsWith(`${holder}.`) || path.startsWith(`${holder}[`);
}

export interface RaisesProblem {
  /** Where the annotation is written, from the definition document. */
  readonly path: string;
  readonly message: string;
}

/** Every node of `schema`, written at `at`, holding the annotation. */
function annotatedNodes(schema: Record<string, any>, at: string): { node: Record<string, any>; path: string }[] {
  const out: { node: Record<string, any>; path: string }[] = [];
  const seen = new Set<object>();
  const visit = (node: Record<string, any>, path: string): void => {
    if (seen.has(node)) return;
    seen.add(node);
    if (node[RAISES_ANNOTATION] !== undefined) out.push({ node, path });
    for (const child of schemaChildren(node)) {
      const childPath = child.at === undefined ? `${path}.${child.keyword}` : `${path}.${child.keyword}.${child.at}`;
      if (isObject(child.schema)) visit(child.schema, childPath);
    }
  };
  visit(schema, at);
  return out;
}

/** Where a kind writes its input contract as a schema, or undefined for one
 *  naming a shape. */
function writtenContract(inputType: unknown): { schema: Record<string, any>; at: string } | undefined {
  if (!isObject(inputType)) return undefined;
  if (typeof inputType.kind !== "string") return { schema: inputType, at: "inputType" };
  return isObject(inputType.schema) ? { schema: inputType.schema, at: "inputType.schema" } : undefined;
}

/**
 * Every misuse of `x-telo-raises` in a kind — `RAISES_INVALID` at the
 * annotation: a value that is not a list of error codes, a code the kind's
 * effective `throws.codes` (`declared`) does not declare, which leaves its data
 * untyped and its text unrendered, or, in its `inputType`, a mark anywhere but
 * on an input itself, which no call is read for. A mark a named shape writes is
 * reported at the `inputType` taking the shape, which knows no kind.
 */
export function raisesProblems(
  definition: { metadata?: { name?: unknown }; schema?: unknown; inputType?: unknown },
  declared: ReadonlySet<string>,
  shapes?: NamedShapeLookup,
): RaisesProblem[] {
  const name = String(definition.metadata?.name);
  const problems: RaisesProblem[] = [];
  const undeclared = (code: string, path: string) =>
    `'${name}' raises '${code}' at '${path}', but its \`throws.codes\` declares no such code. ` +
    "Declare it there, with its description, display message and data.";
  const judge = (node: Record<string, any>, path: string): void => {
    const raw = node[RAISES_ANNOTATION];
    const at = `${path}.${RAISES_ANNOTATION}`;
    if (!Array.isArray(raw)) {
      problems.push({ path: at, message: `'${name}' declares \`${RAISES_ANNOTATION}\` at '${at}' as something other than a list of error codes.` });
      return;
    }
    raw.forEach((code, index) => {
      if (typeof code !== "string" || !CODE_PATTERN.test(code)) {
        problems.push({
          path: `${at}[${index}]`,
          message: `'${name}' raises ${JSON.stringify(code)} at '${path}', which is not an error code (UPPER_SNAKE_CASE).`,
        });
      } else if (!declared.has(code)) {
        problems.push({ path: `${at}[${index}]`, message: undeclared(code, path) });
      }
    });
  };
  if (isObject(definition.schema)) {
    for (const { node, path } of annotatedNodes(definition.schema, "schema")) judge(node, path);
  }
  const contract = inputContract(definition.inputType, shapes);
  const inputs = new Set<object>();
  if (contract) {
    for (const parts of membersOf(contract.node, contract.document, shapes).values()) for (const { node } of parts) inputs.add(node);
  }
  const written = writtenContract(definition.inputType);
  const own = new Set<object>();
  for (const { node, path } of written ? annotatedNodes(written.schema, written.at) : []) {
    own.add(node);
    if (inputs.has(node)) judge(node, path);
    else {
      problems.push({
        path: `${path}.${RAISES_ANNOTATION}`,
        message:
          `'${name}' declares \`${RAISES_ANNOTATION}\` at '${path}', which is no input: in an \`inputType\` it belongs on a property of ` +
          "the input object itself, whose presence in a call raises the codes.",
      });
    }
  }
  for (const node of inputs) {
    if (own.has(node)) continue;
    for (const code of readRaises(node as Record<string, any>) ?? []) {
      if (!declared.has(code)) problems.push({ path: "inputType", message: undeclared(code, "inputType") });
    }
  }
  return problems;
}
