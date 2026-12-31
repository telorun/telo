/**
 * `x-telo-span-attribute: "<name>"` — the one reader of the annotation, shared by
 * `telo check` and the kernel.
 *
 * Written on a scalar property of an `inputType` / `outputType`, it puts that
 * property's value on the resource's dispatch span under `<name>` — the only way
 * a dispatch's data reaches an exported span, since a span otherwise never
 * carries inputs or outputs (`kernel/specs/tracing.md`).
 *
 * A mark is well-formed when its name follows the attribute grammar and is not
 * one the runtime sets itself, and it is well-PLACED when it names ONE value per
 * dispatch: a scalar property reached from the contract's root through
 * `properties` alone (a union branch at the same position counts, and a `$ref`
 * is followed), never through `items` / `additionalProperties` /
 * `patternProperties`, never the root itself, and never beside
 * `x-telo-sensitive: true` — a value marked as auth material does not go to a
 * trace backend.
 *
 * Browser-safe: no Node built-ins.
 */

import { isLiveSlot } from "@telorun/sdk";
import { resolveRefIn, type ExternalSchemaResolver } from "./schema-compat.js";
import { chainNodes, followToMark, markReach, type NodeReading, type NodeReadings } from "./schema-mark-reach.js";
import { ROOT_PATH, SharedPaths, walkDepthFirst, type NodeVisit, type PathId } from "./schema-reference.js";

export const X_TELO_SPAN_ATTRIBUTE = "x-telo-span-attribute";

/** Dotted lowercase segments, the OpenTelemetry attribute-name convention
 *  (`gen_ai.usage.input_tokens`, `telo.check.exit_code`). */
const SPAN_ATTRIBUTE_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
const MAX_NAME_LENGTH = 255;

/** Names the runtime sets on a span itself, which a mark would collide with. */
export const RUNTIME_SPAN_ATTRIBUTES: readonly string[] = [
  "error.type",
  "telo.cancellation.reason",
  "telo.resource.kind",
  "telo.resource.name",
];

/** The keywords describing any number of values. */
const COLLECTIONS = ["additionalProperties", "patternProperties", "items"] as const;

const SCALAR_TYPES = new Set(["string", "integer", "number", "boolean", "null"]);

export interface SpanAttributePath {
  /** Property names from the contract's root to the marked value. */
  path: string[];
  name: string;
}

/** Why a mark's VALUE is not a usable attribute name, or `undefined`. */
export function spanAttributeNameProblem(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return `'${X_TELO_SPAN_ATTRIBUTE}' must be an attribute name; got ${JSON.stringify(value)}`;
  }
  if (value.length > MAX_NAME_LENGTH || !SPAN_ATTRIBUTE_NAME.test(value)) {
    return (
      `'${X_TELO_SPAN_ATTRIBUTE}: ${JSON.stringify(value)}' is not an attribute name: write ` +
      `dot-separated lowercase segments of letters, digits and underscores, each starting ` +
      `with a letter (e.g. 'telo.check.exit_code'), at most ${MAX_NAME_LENGTH} characters`
    );
  }
  if (RUNTIME_SPAN_ATTRIBUTES.includes(value)) {
    return (
      `'${X_TELO_SPAN_ATTRIBUTE}: ${value}' names an attribute the runtime sets on every ` +
      `span itself (${RUNTIME_SPAN_ATTRIBUTES.join(", ")}); choose another name`
    );
  }
  return undefined;
}

/** Why the marked schema NODE cannot carry an attribute, or `undefined`. */
export function spanAttributeNodeProblem(node: Record<string, unknown>): string | undefined {
  if (node["x-telo-sensitive"] === true) {
    return (
      `'${X_TELO_SPAN_ATTRIBUTE}' sits beside 'x-telo-sensitive: true': a value marked as auth ` +
      `material is never exported to a trace backend. Remove one of the two marks`
    );
  }
  if (!isScalarNode(node)) {
    return (
      `'${X_TELO_SPAN_ATTRIBUTE}' must mark a scalar property (type string, integer, number or ` +
      `boolean); this node is ${describeNode(node)}`
    );
  }
  return undefined;
}

function isScalarNode(node: Record<string, unknown>): boolean {
  const type = node.type;
  if (typeof type === "string") return SCALAR_TYPES.has(type) && type !== "null";
  if (Array.isArray(type)) {
    return (
      type.length > 0 &&
      type.every((t) => typeof t === "string" && SCALAR_TYPES.has(t)) &&
      type.some((t) => t !== "null")
    );
  }
  if (type !== undefined) return false;
  const values = Array.isArray(node.enum) ? node.enum : "const" in node ? [node.const] : undefined;
  return (
    values !== undefined &&
    values.length > 0 &&
    values.every((v) => v === null || ["string", "number", "boolean"].includes(typeof v))
  );
}

function describeNode(node: Record<string, unknown>): string {
  if (node.type !== undefined) return `declared type ${JSON.stringify(node.type)}`;
  if (typeof node.$ref === "string") return `a reference ('${node.$ref}'), whose shape is not fixed here`;
  return "declared with no scalar type";
}

/** The problem of a mark a contract reaches at its root, or through an array
 *  item or a map value. */
export function spanAttributeReachProblem(reason: "root" | "collection"): string {
  return reason === "root"
    ? `'${X_TELO_SPAN_ATTRIBUTE}' marks the contract's whole value; mark one of its properties`
    : `the contract reaches an '${X_TELO_SPAN_ATTRIBUTE}' mark through this property's array ` +
        `item or map value, which holds any number of values per dispatch; a span attribute ` +
        `is one value — mark a property reached through 'properties' alone`;
}

export interface SpanAttributeProblem {
  code: "SPAN_ATTRIBUTE_INVALID" | "SPAN_ATTRIBUTE_MISPLACED";
  /** A problem of the mark itself, or of how the contract reaches it. */
  at: "mark" | "reach";
  /** The schema node the problem belongs to, as written: the mark's own node,
   *  or — for a mark the contract reaches at its root or through an array item
   *  or a map value — the property through which it does (the contract root
   *  for the root). */
  node: object;
  /** That node's property path from the contract root; empty for the root. */
  path: string[];
  message: string;
}

export interface SpanAttributeReading {
  attributes: SpanAttributePath[];
  problems: SpanAttributeProblem[];
  /** Every schema node, as written, whose own mark the walk reached. */
  reached: Set<object>;
}

/** `at 'turnId': …` — how the kernel names a problem in its refusal. */
export function describeSpanAttributeProblem(problem: SpanAttributeProblem): string {
  const at = problem.path.length === 0 ? "the contract root" : `'${problem.path.join(".")}'`;
  return `at ${at}: ${problem.message}`;
}

/**
 * Every mark a contract reaches, read by the kernel off the contract it binds
 * and by `telo check` off the same contract, so the two find the same problems.
 *
 * A mark is reached through `properties` alone — a union branch at the same
 * position counts — following `$ref` wherever it leads: a document-local
 * `$defs` entry (resolved against the document the reference sits in) or a named
 * shape (through `resolveRef`, whose target becomes the document). A `$ref` and the
 * keywords beside it hold together, each read in the document it is written in: of
 * what they say of the node itself the nearest wins, but a sensitive mark on either
 * holds, and what lies beneath is what both write. A live value is not walked. Problems with the mark itself — its name, a non-scalar node, a node
 * beside `x-telo-sensitive: true` — belong to the mark; a mark reached at the
 * contract root or through an array item or a map value is a problem of the
 * property that reaches it, reported once per such property.
 *
 * An attribute is listed once per path and name, where the walk last meets it — of
 * two paths carrying one name, the last holding a value is the one a span shows —
 * and a problem once per node, path and message, where it is first met.
 */
export function spanAttributePaths(
  schema: Record<string, any>,
  resolveRef?: ExternalSchemaResolver,
): SpanAttributeReading {
  const paths = new SharedPaths<unknown>();
  const problems: SpanAttributeProblem[] = [];
  const problemsAt = new Map<object, Set<string>>();
  const attributes = new Map<PathId, { readonly path: PathId; readonly name: string }>();
  const reached = new Set<object>();
  const reachReported = new Set<object>();
  const readings: NodeReadings = new Map();
  const told = new Set<NodeReading>();

  interface Reach {
    readonly node: object;
    readonly path: PathId;
  }
  interface MarkVisit extends NodeVisit, Reach {
    readonly document: Record<string, any>;
    /** The property a collection was entered through, once one has been. */
    readonly collection: Reach | undefined;
    /** Set where the node is what a `$ref` names, its marks read where that is written:
     *  the node writing it, or {@link anyReferrer} where nothing beneath asks which. */
    readonly referrer: Reach | undefined;
  }
  const anyReferrer: Reach = { node: {}, path: ROOT_PATH };

  const written = (path: PathId): string[] => paths.segments(path) as string[];
  const markProblem = (code: SpanAttributeProblem["code"], node: object, path: PathId, message: string): void => {
    let reported = problemsAt.get(node);
    if (!reported) problemsAt.set(node, (reported = new Set()));
    const key = `${path} ${message}`;
    if (reported.has(key)) return;
    reported.add(key);
    problems.push({ code, at: "mark", node, path: written(path), message });
  };
  const reachProblem = (reach: Reach, reason: "root" | "collection"): void => {
    if (reachReported.has(reach.node)) return;
    reachReported.add(reach.node);
    problems.push({
      code: "SPAN_ATTRIBUTE_MISPLACED",
      at: "reach",
      node: reach.node,
      path: written(reach.path),
      message: spanAttributeReachProblem(reason),
    });
  };

  const reach = markReach(schema, resolveRef, X_TELO_SPAN_ATTRIBUTE);
  const visits = (
    node: unknown,
    path: PathId,
    document: Record<string, any>,
    collection: Reach | undefined,
    referrer?: Reach,
  ): MarkVisit[] =>
    node && typeof node === "object" && !Array.isArray(node) && reach(node, document)
      ? [
          {
            node,
            path,
            document,
            value: document,
            collection,
            referrer,
            place: paths.extend(paths.extend(paths.extend(path, document), collection?.node), referrer?.node),
          },
        ]
      : [];

  /** What `visit`'s node says of itself, unless its marks are read where it is referenced. */
  const read = ({ node, document, referrer }: MarkVisit): NodeReading | undefined =>
    referrer ? undefined : followToMark(node, document, resolveRef, readings);

  const beneath = (visit: MarkVisit): MarkVisit[] => {
    const { node, path, document, collection } = visit;
    const said = read(visit)?.said;
    if (said && isLiveSlot(said)) return [];
    const s = node as Record<string, any>;
    const target = resolveRefIn(s, document, resolveRef);
    const referrer = visit.referrer ?? (!collection && COLLECTIONS.some((key) => Object.hasOwn(said!, key)) ? { node, path } : anyReferrer);
    const entered = collection ?? visit.referrer ?? { node, path };
    const { properties, additionalProperties, patternProperties } = s;
    return [
      ...(target.schema === s && target.root === document ? [] : visits(target.schema, path, target.root, collection, referrer)),
      ...(properties && typeof properties === "object"
        ? Object.entries(properties).flatMap(([key, child]) => visits(child, paths.extend(path, key), document, collection))
        : []),
      ...(["allOf", "anyOf", "oneOf"] as const).flatMap((branch) =>
        Array.isArray(s[branch]) ? (s[branch] as unknown[]).flatMap((child) => visits(child, path, document, collection)) : [],
      ),
      ...visits(additionalProperties, paths.extend(path, "{}"), document, entered),
      ...(patternProperties && typeof patternProperties === "object"
        ? Object.values(patternProperties).flatMap((child) => visits(child, paths.extend(path, "{}"), document, entered))
        : []),
      ...[s.items].flat().flatMap((child) => visits(child, paths.extend(path, "[]"), document, entered)),
    ];
  };

  /** The nearest node of a marked chain writing the mark, whose name is the one read. */
  const ownerOf = (reading: NodeReading): object => {
    let at = reading;
    while (!Object.hasOwn(at.node, X_TELO_SPAN_ATTRIBUTE)) at = at.next!;
    return at.node;
  };

  const tellProblems = (visit: MarkVisit): void => {
    const reading = read(visit);
    if (!reading || !Object.hasOwn(reading.said, X_TELO_SPAN_ATTRIBUTE) || isLiveSlot(reading.said)) return;
    for (const o of chainNodes(reading, told)) if (Object.hasOwn(o, X_TELO_SPAN_ATTRIBUTE)) reached.add(o);
    const { path, collection } = visit;
    const nameProblem = spanAttributeNameProblem(reading.said[X_TELO_SPAN_ATTRIBUTE]);
    if (nameProblem) markProblem("SPAN_ATTRIBUTE_INVALID", ownerOf(reading), path, nameProblem);
    if (collection) reachProblem(collection, "collection");
    else if (path === ROOT_PATH) reachProblem(visit, "root");
    else {
      const nodeProblem = spanAttributeNodeProblem(reading.said);
      if (nodeProblem) markProblem("SPAN_ATTRIBUTE_MISPLACED", ownerOf(reading), path, nodeProblem);
    }
  };

  const listAttribute = (visit: MarkVisit): void => {
    const said = read(visit)?.said;
    if (!said || visit.collection || visit.path === ROOT_PATH || isLiveSlot(said)) return;
    const name = said[X_TELO_SPAN_ATTRIBUTE];
    if (spanAttributeNameProblem(name) !== undefined || spanAttributeNodeProblem(said) !== undefined) return;
    attributes.set(paths.extend(visit.path, name), { path: visit.path, name });
  };

  const [start] = visits(schema, ROOT_PATH, schema, undefined);
  if (!start) return { attributes: [], problems, reached };
  walkDepthFirst(
    start,
    (visit) => {
      tellProblems(visit);
      return beneath(visit);
    },
    tellProblems,
  );
  // Read backwards, a node after what it leads to and that from its end: what is met
  // first is what the walk above meets last.
  walkDepthFirst(
    start,
    function* (visit) {
      yield* beneath(visit).reverse();
      listAttribute(visit);
    },
    listAttribute,
  );
  return {
    attributes: [...attributes.values()].reverse().map(({ path, name }) => ({ path: written(path), name })),
    problems,
    reached,
  };
}
