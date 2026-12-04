/**
 * `x-telo-text-values: { <name>: <schema> }` — the one reader of the annotation's
 * placement (`TEXT_VALUES_INVALID` statically, at the kind or the `imports:` entry
 * reaching a dependency's; `ERR_TEXT_VALUES_INVALID` when the kernel registers the
 * definition) and of what it declares.
 *
 * Written on a `Text` / `Message` node, it states the values whoever reads the text
 * formats it with — a renderer formatting a label in the browser, a controller
 * formatting a message itself — so a placeholder or a plural selector no reader
 * binds is refused where the text is written, as a values pairing
 * (`x-telo-text-values-for`) refuses one its values do not bind. `{}` declares that
 * the text is formatted with no values.
 *
 * Browser-safe: no Node built-ins.
 */
import { parseCanonicalTypeSchemaId } from "@telorun/sdk";
import { resolveSchemaReference, schemaReferenceParts } from "./schema-reference.js";
import {
  judgeValues,
  schemaValueKind,
  type KnownValues,
  type MessageValueKind,
  type TextProblem,
} from "./text-judgement.js";
import {
  pointerSegments,
  renderValuePath,
  textValuesSourcesOf,
  TEXT_VALUES_ANNOTATION,
  TEXT_VALUES_FOR_ANNOTATION,
  TEXT_VALUES_FROM_ANNOTATION,
  textFragmentOf,
  type ValuePath,
} from "./text-slot.js";
import { enclosingKeys, placeAt, type ReadReporter } from "./read-place.js";

type Schema = Record<string, any>;

const CONTEXT_ANNOTATION = "x-telo-context";

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

/** The declared values, as the kinds a message judges values by. */
export function declaredValueKinds(declared: Readonly<Record<string, unknown>>): KnownValues {
  return new Map(Object.entries(declared).map(([name, schema]) => [name, schemaValueKind(schema)]));
}

export interface TextValuesProblem {
  /** Where the annotation is written, from the kind document. */
  readonly path: string;
  readonly message: string;
}

/** Why one declared value cannot be formatted into a message — its schema
 *  admits something other than a string or a number, or declares nothing —
 *  or undefined when it can. The rule of every place a text's values are
 *  declared. */
export function declaredValueRefusal(name: string, schema: unknown): string | undefined {
  const { kind } = schemaValueKind(schema);
  if (kind === "string" || kind === "number") return undefined;
  return (
    `'${name}' typed as neither a string nor a number: a message formats only those. Declare it 'type: string', ` +
    "'integer' or 'number', or an 'enum', 'const' or union of strings and numbers."
  );
}

/** The text fragment a node is, or reaches through a `$ref`. */
function fragmentAt(node: Schema, root: Schema, resolveRef: ((ref: string) => Schema | undefined) | undefined) {
  const own = textFragmentOf(node);
  if (own !== undefined) return own;
  if (typeof node.$ref !== "string") return undefined;
  const target = resolveSchemaReference(node.$ref, root, resolveRef);
  return target ? textFragmentOf(target.node) : undefined;
}

/** The objects a value sits in, from a named shape's root to where a `$ref`'s
 * pointer into it lands — undefined where the pointer passes through a node
 * whose position in a value is not known (a `$defs` entry). */
export function holdersAlong(ref: string): number | undefined {
  const segments = schemaReferenceParts(ref).pointer.slice(1).split("/").filter((segment) => segment !== "");
  let holders = 0;
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment === "properties" || segment === "patternProperties") {
      holders++;
      i++;
    } else if (segment === "additionalProperties") holders++;
    else if (!["items", "then", "else", "allOf", "anyOf", "oneOf"].includes(segment!) && !/^\d+$/.test(segment!)) {
      return undefined;
    }
  }
  return holders;
}

/** One misplaced annotation a walk found: where it is reported (`path`, the
 *  kind's field naming the shape when it is inside one), the named shape and
 *  the place in it, and why. */
export interface TextValuesEntry {
  readonly path: ValuePath;
  readonly shape?: string;
  readonly inner: ValuePath;
  readonly reason: string;
  readonly annotation: string;
}

/** An entry's finding, reported at `path` of the kind `kind`. */
export function textValuesProblemOf(kind: string, entry: TextValuesEntry, path: ValuePath = entry.path): TextValuesProblem {
  const where = renderValuePath(entry.shape ? path : [...path, entry.annotation]);
  const place = entry.shape
    ? `'${where}', which reaches '${renderValuePath([...entry.inner, entry.annotation])}' in the named shape '${entry.shape}' it names,`
    : `'${where}'`;
  return { path: where, message: `'${kind}' declares ${place} ${entry.reason}` };
}

/** Where a walk starts: a node of `root`, reported at `path`, inside the
 *  named shape `shape` at `inner` when it is in one. */
export interface TextValuesStart {
  readonly node: unknown;
  readonly root: Schema;
  readonly path: ValuePath;
  readonly shape?: string;
  readonly inner: ValuePath;
  /** The objects a value at `node` sits in, out to the walk's root. */
  readonly holders: number | undefined;
  /** The bindings the `x-telo-context` regions covering `node` declare;
   *  undefined where the walk does not start at a kind's schema, so which
   *  regions cover the node is not known. */
  readonly bindings?: ReadonlySet<string>;
}

/** A walk that stops at a reference `stops` answers, naming it to `met`. */
export interface TextValuesStop {
  stops(ref: string): boolean;
  met(ref: string, path: ValuePath): void;
}

/**
 * Every misplaced `x-telo-text-values` / `x-telo-text-values-from` a kind's
 * schema reaches — through properties, map values, list items, unions,
 * document-local references and named shapes: not on a `Text` / `Message` node, a
 * declared value whose schema is neither a string nor a number, a text a values
 * pairing already binds, a values-from that is no relative pointer, sits beside a
 * declared value map, or names a sibling the holding object does not declare.
 */
export function textValuesProblems(
  kind: string,
  schema: unknown,
  resolveRef?: (ref: string) => Schema | undefined,
  at: ValuePath = ["schema"],
): TextValuesProblem[] {
  if (!isSchema(schema)) return [];
  return walkTextValues({ node: schema, root: schema, path: at, inner: [], holders: 0, bindings: new Set() }, resolveRef).map((entry) =>
    textValuesProblemOf(kind, entry),
  );
}

/** The walk {@link textValuesProblems} makes, from `start`; a reference
 *  `stop` answers is not followed. */
export function walkTextValues(
  start: TextValuesStart,
  resolveRef?: (ref: string) => Schema | undefined,
  stop?: TextValuesStop,
): TextValuesEntry[] {
  const problems: TextValuesEntry[] = [];
  const visited = new Set<object>();
  const report = (
    path: ValuePath,
    shape: string | undefined,
    inner: ValuePath,
    reason: string,
    annotation: string = TEXT_VALUES_ANNOTATION,
  ) => {
    problems.push({ path, ...(shape ? { shape } : {}), inner, reason, annotation });
  };
  // `holders`: the objects a value here sits in, out to the walk's root — the
  // kind's or the named shape's — or undefined where the position is not known
  // (a `$defs` entry).
  const visit = (
    node: unknown,
    root: Schema,
    path: ValuePath,
    shape: string | undefined,
    inner: ValuePath,
    holders: number | undefined,
    inherited: ReadonlySet<string> | undefined,
  ): void => {
    if (!isSchema(node) || visited.has(node)) return;
    visited.add(node);
    const region = isSchema(node[CONTEXT_ANNOTATION]) ? node[CONTEXT_ANNOTATION].properties : undefined;
    const bindings = inherited && isSchema(region) ? new Set([...inherited, ...Object.keys(region)]) : inherited;
    const step = (key: ValuePath): [ValuePath, ValuePath] => (shape ? [path, [...inner, ...key]] : [[...path, ...key], inner]);
    if (TEXT_VALUES_ANNOTATION in node) {
      const declared = node[TEXT_VALUES_ANNOTATION];
      const fragment = fragmentAt(node, root, resolveRef);
      if (fragment !== "Text" && fragment !== "Message") {
        report(path, shape, inner, "on a node that is no text: it declares the values a Text or a Message is formatted with, so write it beside the text's `$ref: telo://manifest#/$defs/Text`.");
      } else if (!isSchema(declared)) {
        report(path, shape, inner, "as something other than a map of value names to their schemas. Write `{}` for a text formatted with no values.");
      } else {
        for (const [name, value] of Object.entries(declared)) {
          const refusal = declaredValueRefusal(name, value);
          if (refusal) report(path, shape, inner, `with ${refusal}`);
        }
      }
    }
    if (TEXT_VALUES_FROM_ANNOTATION in node) {
      const fragment = fragmentAt(node, root, resolveRef);
      const from = (why: string) => report(path, shape, inner, why, TEXT_VALUES_FROM_ANNOTATION);
      if (fragment !== "Text" && fragment !== "Message") {
        from("on a node that is no text: it names the schema whose required properties a Text or a Message is formatted with, so write it beside the text's `$ref: telo://manifest#/$defs/Text`.");
      } else {
        const sources = textValuesSourcesOf(node[TEXT_VALUES_FROM_ANNOTATION]);
        if (!sources) {
          from(
            "as neither a source nor a non-empty list of them: a source is a relative JSON pointer (`0/data` names the sibling `data`) or a scope path naming a binding in scope at the text and its members (`sample/labels`).",
          );
        } else if (TEXT_VALUES_ANNOTATION in node) {
          from(`beside ${TEXT_VALUES_ANNOTATION}: a text's values are declared one way. Remove one of the two.`);
        } else {
          for (const source of sources) {
            if ("relative" in source) {
              const up = source.relative.up;
              if (holders === undefined || up < holders) continue;
              from(
                shape
                  ? `climbing ${up} level${up === 1 ? "" : "s"} from the object holding the text, above the named shape: a relative pointer inside a named shape stays within it.`
                  : `climbing ${up} level${up === 1 ? "" : "s"} from the object holding the text, above the resource.`,
              );
            } else if (bindings && !bindings.has(source.scope[0]!)) {
              from(
                `naming '${source.scope.join("/")}', whose binding '${source.scope[0]}' no ${CONTEXT_ANNOTATION} region covering the text declares` +
                  (bindings.size > 0 ? ` (in scope: ${[...bindings].map((b) => `'${b}'`).join(", ")}).` : " — none covers it."),
              );
            }
          }
        }
      }
    }
    if (isSchema(node.properties)) {
      // A text naming a sibling for its values must name one this object declares.
      for (const [key, child] of Object.entries(node.properties)) {
        for (const source of textValuesSourcesOf(isSchema(child) ? child[TEXT_VALUES_FROM_ANNOTATION] : undefined) ?? []) {
          if (!("relative" in source)) continue;
          const relative = source.relative;
          if (relative.up !== 0 || relative.segments.length === 0) continue;
          if (!Object.hasOwn(node.properties, relative.segments[0]!)) {
            const [p, i] = step(["properties", key]);
            report(p, shape, i, `naming '${relative.segments[0]}', which the object holding the text does not declare.`, TEXT_VALUES_FROM_ANNOTATION);
          }
        }
      }
      // A text a sibling pairs values with is formatted with those values.
      for (const [key, child] of Object.entries(node.properties)) {
        const segments = pointerSegments(isSchema(child) ? child[TEXT_VALUES_FOR_ANNOTATION] : undefined);
        if (!segments) continue;
        let target: unknown = node;
        for (const segment of segments) target = isSchema(target) && isSchema(target.properties) ? target.properties[segment] : undefined;
        if (isSchema(target) && TEXT_VALUES_ANNOTATION in target) {
          const [p, i] = step(["properties", ...segments.flatMap((segment, n) => (n === 0 ? [segment] : ["properties", segment]))]);
          report(p, shape, i, `on a text '${key}' already pairs with values through x-telo-text-values-for: the text is formatted with those. Remove one of the two.`);
        }
      }
      for (const [key, child] of Object.entries(node.properties)) {
        const [p, i] = step(["properties", key]);
        visit(child, root, p, shape, i, holders === undefined ? undefined : holders + 1, bindings);
      }
    }
    for (const mapKey of ["patternProperties", "$defs", "definitions"] as const) {
      if (!isSchema(node[mapKey])) continue;
      for (const [key, child] of Object.entries(node[mapKey])) {
        const [p, i] = step([mapKey, key]);
        visit(child, root, p, shape, i, mapKey === "patternProperties" && holders !== undefined ? holders + 1 : undefined, mapKey === "patternProperties" ? bindings : undefined);
      }
    }
    for (const single of ["additionalProperties", "items", "then", "else"] as const) {
      if (isSchema(node[single])) {
        const [p, i] = step([single]);
        visit(node[single], root, p, shape, i, single === "additionalProperties" && holders !== undefined ? holders + 1 : holders, bindings);
      }
    }
    for (const union of ["oneOf", "anyOf", "allOf"] as const) {
      if (Array.isArray(node[union])) {
        node[union].forEach((branch: unknown, index: number) => {
          const [p, i] = step([union, index]);
          visit(branch, root, p, shape, i, holders, bindings);
        });
      }
    }
    if (typeof node.$ref === "string" && !node.$ref.startsWith("#")) {
      if (stop?.stops(node.$ref)) {
        stop.met(node.$ref, path);
        return;
      }
      const named = resolveSchemaReference(node.$ref, root, resolveRef);
      const id = named?.shape ?? node.$ref;
      const name = parseCanonicalTypeSchemaId(id)?.typeName ?? id;
      if (named) visit(named.node, named.document, path, shape ?? name, shape ? inner : [], holdersAlong(node.$ref), bindings);
    }
  };
  visit(start.node, start.root, start.path, start.shape, start.inner, start.holders, start.bindings);
  return problems;
}

/** What a property schema admits as a message value, read strictly: a value
 *  that declares nothing is refused rather than trusted. */
function dataValueKind(schema: unknown): { kind: MessageValueKind; describe: string } {
  const read = schemaValueKind(schema);
  return read.kind === "unknown" ? { kind: "refused", describe: "a value of no declared type" } : read;
}

/** The values a text naming `x-telo-text-values-from` is formatted with: each
 *  REQUIRED property of the data schema, as what it is declared to be. A
 *  property the data may lack is no value, since an error may arrive without it. */
export function dataTextValues(schema: unknown): KnownValues {
  if (!isSchema(schema)) return new Map();
  const properties = isSchema(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required.filter((n): n is string => typeof n === "string") : [];
  const values = new Map(required.map((name) => [name, dataValueKind(properties[name])]));
  // Every part of an `allOf` holds, so what each requires is a value too.
  for (const part of Array.isArray(schema.allOf) ? schema.allOf : []) {
    for (const [name, kind] of dataTextValues(part)) {
      const known = values.get(name);
      if (!known || known.kind === "refused") values.set(name, kind);
    }
  }
  return values;
}

/** A text judged against the values its sibling data schema guarantees. */
export function judgeDataValues(
  message: Parameters<typeof judgeValues>[0],
  schema: unknown,
  dataPath: ValuePath,
): TextProblem[] {
  return judgeSourcedValues(message, [{ label: `'${renderValuePath(dataPath)}'`, values: dataTextValues(schema), data: true }]);
}

/** What one source of `x-telo-text-values-from` supplies: its values, or
 *  `undefined` where its type is not known. */
export interface SourcedValues {
  /** How the source is named in advice (`'data'`, `'sample/labels'`). */
  readonly label: string;
  readonly values: KnownValues | undefined;
  /** Set for a relative pointer's data schema, whose values are its required
   *  properties. */
  readonly data?: true;
}

/** The values a scope-path source supplies from the schema it types to: an
 *  object's required properties, or one value named by the path's last segment. */
export function scopeSourceValues(segments: readonly string[], schema: Schema): KnownValues {
  const isObject = schema.type === "object" || (schema.type === undefined && isSchema(schema.properties));
  if (isObject) return dataTextValues(schema);
  return new Map([[segments[segments.length - 1]!, dataValueKind(schema)]]);
}

/**
 * A text judged against the values its sources supply, merged in written order
 * — a later name replacing an earlier one. A source whose type is not known
 * leaves the text's placeholders unjudged.
 */
export function judgeSourcedValues(
  message: Parameters<typeof judgeValues>[0],
  sources: readonly SourcedValues[],
): TextProblem[] {
  if (sources.some((source) => source.values === undefined)) return [];
  const merged = new Map<string, ReturnType<KnownValues["get"]> & {}>();
  for (const source of sources) for (const [name, kind] of source.values!) merged.set(name, kind);
  const known: KnownValues = merged;
  const each = sources.map((source) => {
    const names = [...source.values!.keys()];
    return `${source.label} ${names.length === 0 ? "gives none" : `gives ${names.map((name) => `{$${name}}`).join(", ")}`}`;
  });
  const advice =
    sources.length === 1 && sources[0]!.data
      ? `this text is formatted with the required properties of ${sources[0]!.label}` +
        (known.size === 0 ? ", which declares none" : `: ${[...known.keys()].map((name) => `{$${name}}`).join(", ")}`) +
        " — name only those, or declare the property and list it under required"
      : `this text is formatted with the values its sources give — ${each.join("; ")} — name only those`;
  return judgeValues(message, known).map((problem) =>
    problem.code === "MESSAGE_PLACEHOLDER_UNBOUND" ? { ...problem, message: `${problem.message}, but ${advice}` } : problem,
  );
}

/**
 * A text judged against the values its reader declares it is formatted with:
 * every placeholder and selector must be one of them (`MESSAGE_PLACEHOLDER_UNBOUND`)
 * and a selector must be a number (`MESSAGE_PLACEHOLDER_VALUE_UNSUPPORTED`).
 */
export function judgeDeclaredValues(
  message: Parameters<typeof judgeValues>[0],
  declared: Readonly<Record<string, unknown>>,
): TextProblem[] {
  const names = Object.keys(declared);
  const advice =
    names.length === 0
      ? "whoever shows this text formats it with no values — write it without placeholders"
      : `whoever shows this text formats it with ${names.map((name) => `{$${name}}`).join(", ")} — write only those placeholders`;
  return judgeValues(message, declaredValueKinds(declared)).map((problem) =>
    problem.code === "MESSAGE_PLACEHOLDER_UNBOUND" ? { ...problem, message: `${problem.message}, but ${advice}` } : problem,
  );
}

/** What `x-telo-text-values-for` reads: the text the values bind, from the
 *  enclosing value. */
export const textValuesForReads: ReadReporter = ({ value, at }) =>
  typeof value === "string" ? [{ kind: "value", keys: placeAt(enclosingKeys(at), value) }] : [];
