/**
 * **A declared schema read as the shape it names.**
 *
 * A `$ref` says nothing by itself: a reader that stops at one sees an untyped
 * node, so a nullable or mistyped value behind it is judged as if nothing were
 * declared. Every judgment of the CEL value/slot join reads a schema through
 * this module instead — the slot's at its leaf and in its union branches.
 *
 * Two kinds of reference, two resolutions:
 *
 *  - a NAMED SHAPE (`telo:<module>/<Type>`) through the registry the caller
 *    supplies; what lies beneath it is that shape's own document;
 *  - a DOCUMENT-LOCAL pointer (`#`, `#/$defs/Row`) against the root of the
 *    document that DECLARES it, which every walk here carries beside the node it
 *    is at. The root is never searched for: the caller supplies it, following a
 *    named shape makes that shape the root, and a node recorded with
 *    {@link declaredDocument} is its own. A pointer met where no root is known
 *    names nothing here — it is read as what is written beside it, so it claims
 *    nothing rather than a guess.
 *
 * A reference already being expanded is left as written, which keeps a
 * recursive shape finite and reads as a node that says nothing. What is already
 * being expanded is told by the node AND the document it is reached in, as one
 * object read in two documents names two things.
 */
import { OpenNodes, ROOT_PATH, SharedPaths, resolveSchemaReference, type PathId } from "./schema-reference.js";
import { REFERENCE_KEYS, type ExternalSchemaResolver } from "./schema-compat.js";

type Schema = Record<string, any>;

/** A schema node and the root of the document that declares it — undefined
 *  where nothing says which document that is. */
interface Declared {
  schema: Schema;
  root: Schema | undefined;
}

const SCHEMA_KEYS: ReadonlySet<string> = new Set([
  "items",
  "additionalProperties",
  "not",
  "if",
  "then",
  "else",
  "contains",
  "propertyNames",
]);
const SCHEMA_MAP_KEYS: ReadonlySet<string> = new Set(["properties", "patternProperties"]);
const SCHEMA_LIST_KEYS: ReadonlySet<string> = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
const VALUE_TYPE_KEY = "x-telo-type";

const isSchema = (value: unknown): value is Schema =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const declaredDocuments = new WeakSet<Schema>();

/**
 * Records `root` as the root of a declared document, and returns it.
 *
 * Called where a schema assembled from several declarations embeds one of them
 * whole — a step's `result` is its target's output contract — because only that
 * site knows the node is a document of its own: the pointers beneath it mean
 * that document, whatever it is embedded in.
 */
export function declaredDocument<T extends Schema>(root: T): T {
  declaredDocuments.add(root);
  return root;
}

/** Whether `node` was recorded as the root of a document of its own. */
export function isDeclaredDocument(node: Schema): boolean {
  return declaredDocuments.has(node);
}

/** `node` reached from a document whose root is `root`. */
const declaredAt = (node: Schema, root: Schema | undefined): Declared => ({
  schema: node,
  root: declaredDocuments.has(node) ? node : root,
});

/** The schema nodes directly beneath `node`. A value type's object form carries
 *  its type arguments as schema nodes too. */
function childSchemas(node: Schema): Schema[] {
  const out: Schema[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (SCHEMA_KEYS.has(key)) {
      if (Array.isArray(value)) out.push(...value.filter(isSchema));
      else if (isSchema(value)) out.push(value);
    } else if (SCHEMA_LIST_KEYS.has(key) && Array.isArray(value)) {
      out.push(...value.filter(isSchema));
    } else if ((SCHEMA_MAP_KEYS.has(key) || key === VALUE_TYPE_KEY) && isSchema(value)) {
      out.push(...Object.values(value).filter(isSchema));
    }
  }
  return out;
}

const referenceBeneath = new WeakMap<Schema, boolean>();

/** True when `node`, or any schema beneath it, is a reference. */
function holdsReference(node: Schema): boolean {
  const open: { readonly node: Schema; readonly beneath: Schema[] }[] = [];
  /** What is known of `at`, which is opened where nothing is. */
  const enter = (at: Schema): boolean | undefined => {
    const known = typeof at.$ref === "string" || referenceBeneath.get(at);
    if (known === undefined) open.push({ node: at, beneath: childSchemas(at) });
    return known;
  };
  let holds = enter(node);
  for (let at = open.at(-1); at && !holds; at = open.at(-1)) {
    const next = at.beneath.pop();
    if (next) {
      holds = enter(next);
      continue;
    }
    referenceBeneath.set(at.node, false);
    open.pop();
  }
  for (const at of open) referenceBeneath.set(at.node, true);
  return holds === true;
}

/** What is written beside a reference: the node without the reference itself. */
const besideReference = (node: Schema): Schema =>
  Object.fromEntries(Object.entries(node).filter(([key]) => !REFERENCE_KEYS.has(key)));

/** What the reference at `node` names, in a document whose root is `root` — or
 *  undefined when it names nothing this can resolve. A document-local pointer
 *  with no known root names what is written beside it, and nothing more. */
function referenced(
  node: Schema,
  root: Schema | undefined,
  external: ExternalSchemaResolver | undefined,
): Declared | undefined {
  const ref = node.$ref as string;
  if (ref.startsWith("#") && !root) return { schema: besideReference(node), root };
  const target = resolveSchemaReference(ref, root, external);
  return target ? { schema: target.node, root: target.document } : undefined;
}

/** A node to expand, and the root of the document it is reached in. */
interface Reached {
  readonly node: unknown;
  readonly root: Schema | undefined;
}

interface Expansion extends Reached {
  readonly node: Schema;
  readonly depth: number;
  /** `node` and `root` as one. */
  readonly key: PathId;
  steps: Generator<Reached, unknown, unknown>;
  /** How deep the least deep expansion stands that was met again at or beneath this one. */
  closes: number;
}

/**
 * `schema` with every reference at or beneath it replaced by the shape it
 * names. `root` is the root of the document that declares `schema` — `schema`
 * itself for a whole document, undefined where that is not known; a schema
 * holding no reference is returned as it is.
 *
 * What does not lead back to itself is expanded once and is one object wherever it
 * is reached, so nothing may write into the answer.
 */
export function shapeNamedBy(
  schema: Schema,
  root: Schema | undefined,
  external?: ExternalSchemaResolver,
): Schema {
  const descent: Expansion[] = [];
  /** A node and the document it is reached in, as one key. */
  const keys = new SharedPaths<Schema | undefined>();
  const keyOf = (node: Schema, within: Schema | undefined): PathId => keys.extend(keys.extend(ROOT_PATH, node), within);
  /** What a reference on the way is followed to: met again, it is left as written. */
  const followed = new OpenNodes<PathId, Expansion>();
  const expanding = new OpenNodes<PathId, Expansion>();
  const expanded = new Map<PathId, unknown>();

  function* expand(at: Expansion): Generator<Reached, unknown, unknown> {
    const { node } = at;
    const { root: within } = declaredAt(node, at.root);
    if (typeof node.$ref === "string") {
      const target = referenced(node, within, external);
      if (!target) return node;
      const key = keyOf(target.schema, target.root);
      if (!followed.enter(key, at)) {
        // It stands beneath the reference followed to it, which it does not lead back to.
        at.closes = Math.min(at.closes, followed.enteredWith(key)!.depth + 0.5);
        return node;
      }
      const named = (yield { node: target.schema, root: target.root }) as Schema;
      followed.leave(key);
      // The reference's own keys go; a `title` or `description` beside it stays.
      const siblings = Object.entries(node).filter(([key]) => !REFERENCE_KEYS.has(key));
      return siblings.length === 0 ? named : { ...named, ...Object.fromEntries(siblings) };
    }
    const out: Schema = {};
    for (const [key, value] of Object.entries(node)) {
      if ((SCHEMA_KEYS.has(key) || SCHEMA_LIST_KEYS.has(key)) && Array.isArray(value)) {
        const list: unknown[] = [];
        for (const each of value) list.push(yield { node: each, root: within });
        out[key] = list;
      } else if (SCHEMA_KEYS.has(key)) {
        out[key] = yield { node: value, root: within };
      } else if ((SCHEMA_MAP_KEYS.has(key) || key === VALUE_TYPE_KEY) && isSchema(value)) {
        const map: [string, unknown][] = [];
        for (const [name, each] of Object.entries(value)) map.push([name, yield { node: each, root: within }]);
        out[key] = Object.fromEntries(map);
      } else {
        out[key] = value;
      }
    }
    return out;
  }

  /** The answer for a node where it is known, or its expansion opened. */
  const enter = ({ node, root: enclosing }: Reached): unknown => {
    if (!isSchema(node) || !holdsReference(node)) return node;
    const key = keyOf(node, enclosing);
    const known = expanded.get(key);
    if (known !== undefined) return known;
    const at: Expansion = { node, root: enclosing, key, depth: descent.length, steps: undefined!, closes: Infinity };
    at.steps = expand(at);
    if (!expanding.enter(key, at)) at.closes = expanding.enteredWith(key)!.depth;
    descent.push(at);
    return undefined;
  };

  let answer = enter({ node: schema, root });
  for (let at = descent.at(-1); at; at = descent.at(-1)) {
    const next = at.steps.next(answer);
    if (!next.done) {
      answer = enter(next.value);
      continue;
    }
    answer = next.value;
    descent.pop();
    if (expanding.enteredWith(at.key) === at) expanding.leave(at.key);
    // What was met again beneath it was left as written there, and need not be elsewhere.
    if (at.closes > at.depth) expanded.set(at.key, answer);
    const from = descent.at(-1);
    if (from) from.closes = Math.min(from.closes, at.closes);
  }
  return answer as Schema;
}
