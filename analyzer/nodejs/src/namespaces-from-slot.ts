/**
 * `x-telo-namespaces-from: "<JSON Pointer>"` — the annotation's single reader.
 *
 * ```yaml
 * properties:
 *   namespaces: { type: object, additionalProperties: { type: string } }
 *   match: { type: string, format: xslt-pattern, x-telo-namespaces-from: /namespaces }
 * ```
 *
 * Written on a string declaring `format: xpath` or `format: xslt-pattern`. The
 * pointer, from the resource root, names the map whose keys are the namespace
 * prefixes the selector may write; anchoring it at the root lets selectors at
 * any depth of a recursive shape read one map. A prefixed name test whose
 * prefix the map does not hold is `XPATH_PREFIX_UNDECLARED` at the selector;
 * `xml` is bound by XML itself. An omitted map declares nothing; a computed map,
 * and a computed selector, are left alone. A malformed or misplaced annotation
 * is the strict half's `SCHEMA_VIOLATION` at the kind
 * (`annotation-declarations.ts`).
 *
 * It names no kind. Browser-safe: no Node built-ins.
 */
import { isCompiledValue, schemaPattern } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { placeAt, type ReadReporter } from "./read-place.js";
import { resolveRefIn, type ExternalSchemaResolver } from "./schema-compat.js";
import { resolveSchemaReference } from "./schema-reference.js";
import { pointerSegments, renderValuePath, type ValuePath } from "./text-slot.js";
import { readXPath, readXsltPattern, undeclaredPrefixes, type XPathReading } from "./xpath-reading.js";

export const NAMESPACES_FROM_ANNOTATION = "x-telo-namespaces-from";

export const XPATH_PREFIX_UNDECLARED = "XPATH_PREFIX_UNDECLARED";

/** The formats whose values name namespace prefixes, each with its reader. */
const SELECTOR_FORMATS: Readonly<Record<string, (text: string) => XPathReading>> = {
  xpath: readXPath,
  "xslt-pattern": readXsltPattern,
};

type Schema = Record<string, any>;

const isSchema = (node: unknown): node is Schema => !!node && typeof node === "object" && !Array.isArray(node);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

function selectorReader(node: Schema): ((text: string) => XPathReading) | undefined {
  return typeof node.format === "string" && Object.hasOwn(SELECTOR_FORMATS, node.format)
    ? SELECTOR_FORMATS[node.format]
    : undefined;
}

/** The annotation's pointer as segments, or undefined when it is no JSON
 *  Pointer naming a member below the root. */
export function readNamespacesPointer(raw: unknown): string[] | undefined {
  const segments = pointerSegments(raw);
  if (!segments || segments.length === 0 || segments.some((segment) => segment === "")) return undefined;
  return segments;
}

/** A selector naming a prefix its map does not declare. */
export interface NamespacePrefixProblem {
  /** The selector's place in the resource. */
  readonly path: string;
  readonly message: string;
}

interface SelectorSite {
  readonly path: ValuePath;
  readonly text: string;
  readonly read: (text: string) => XPathReading;
  readonly map: readonly string[];
}

/**
 * Every annotated selector `data` holds as a literal string, found by walking
 * `schema` and the value in tandem: through `properties`, `patternProperties`,
 * `additionalProperties`, `items`, every `oneOf` / `anyOf` / `allOf` branch, a
 * document-local `$ref` and a named shape (`external`).
 */
function selectorSites(schema: Schema, data: unknown, external: ExternalSchemaResolver | undefined): SelectorSite[] {
  if (!declaresNamespacesFrom(schema, external)) return [];
  const out = new Map<string, SelectorSite>();
  const seen = new Map<Schema, Set<string>>();
  const walk = (node: unknown, root: Schema, value: unknown, path: ValuePath): void => {
    if (!isSchema(node) || value === undefined) return;
    const key = renderValuePath(path);
    const entered = seen.get(node) ?? new Set<string>();
    if (entered.has(key)) return;
    entered.add(key);
    seen.set(node, entered);

    const map = readNamespacesPointer(node[NAMESPACES_FROM_ANNOTATION]);
    const read = selectorReader(node);
    if (map && read && typeof value === "string" && !out.has(key)) out.set(key, { path, text: value, read, map });

    if (typeof node.$ref === "string") {
      const target = resolveRefIn(node, root, external);
      if (target.schema !== node) walk(target.schema, target.root, value, path);
    }
    for (const union of ["oneOf", "anyOf", "allOf"] as const) {
      if (Array.isArray(node[union])) for (const branch of node[union]) walk(branch, root, value, path);
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        walk(Array.isArray(node.items) ? node.items[index] : node.items, root, item, [...path, index]);
      });
      return;
    }
    if (!isPlainObject(value)) return;
    const properties = isSchema(node.properties) ? node.properties : {};
    for (const [name, child] of Object.entries(value)) {
      if (Object.hasOwn(properties, name)) {
        walk(properties[name], root, child, [...path, name]);
        continue;
      }
      const pattern = Object.entries(isSchema(node.patternProperties) ? node.patternProperties : {}).find(([source]) =>
        schemaPattern(source, "u").test(name),
      );
      if (pattern) walk(pattern[1], root, child, [...path, name]);
      else if (isSchema(node.additionalProperties)) walk(node.additionalProperties, root, child, [...path, name]);
    }
  };
  walk(schema, schema, data, []);
  return [...out.values()];
}

const declaring = new WeakMap<object, boolean>();

/**
 * True when `schema` writes the annotation anywhere it reaches — asked before a
 * resource is walked, since almost no kind does. A node reaching no named shape
 * is memoized; a named shape is resolved each time and memoized as a node.
 */
function declaresNamespacesFrom(schema: Schema, external: ExternalSchemaResolver | undefined): boolean {
  const open = new Set<object>();
  const scan = (node: unknown): { found: boolean; named: boolean } => {
    if (!node || typeof node !== "object") return { found: false, named: false };
    const known = declaring.get(node);
    if (known !== undefined) return { found: known, named: false };
    if (open.has(node)) return { found: false, named: false };
    open.add(node);
    let found = false;
    let named = false;
    if (!Array.isArray(node)) {
      const record = node as Schema;
      if (NAMESPACES_FROM_ANNOTATION in record) found = true;
      if (typeof record.$ref === "string" && !record.$ref.startsWith("#")) {
        named = true;
        const target = resolveSchemaReference(record.$ref, undefined, external)?.node;
        if (target && scan(target).found) found = true;
      }
    }
    for (const child of Object.values(node)) {
      const inner = scan(child);
      found ||= inner.found;
      named ||= inner.named;
    }
    open.delete(node);
    if (found || !named) declaring.set(node, found);
    return { found, named };
  };
  return scan(schema).found;
}

/** The prefixes the map at `segments` of `resource` declares — none when it is
 *  not written — or undefined when what is there is computed or no map. */
function declaredPrefixes(resource: Record<string, unknown>, segments: readonly string[]): ReadonlySet<string> | undefined {
  let value: unknown = resource;
  for (const segment of segments) {
    if (value === undefined) break;
    if (!isPlainObject(value) || isTaggedSentinel(value)) return undefined;
    value = value[segment];
  }
  if (value === undefined) return new Set();
  if (!isPlainObject(value) || isTaggedSentinel(value) || isCompiledValue(value)) return undefined;
  return new Set(Object.keys(value));
}

/**
 * Each prefix an annotated selector of `resource` names that its map does not
 * declare, once per selector and prefix, at the selector. A selector outside
 * its format's grammar is the format's refusal and is not read here.
 */
export function namespacePrefixProblems(
  schema: Schema,
  resource: Record<string, unknown>,
  external?: ExternalSchemaResolver,
): NamespacePrefixProblem[] {
  const out: NamespacePrefixProblem[] = [];
  for (const site of selectorSites(schema, resource, external)) {
    const declared = declaredPrefixes(resource, site.map);
    if (!declared) continue;
    const reading = site.read(site.text);
    if ("invalid" in reading) continue;
    const selector = renderValuePath(site.path);
    const map = renderValuePath(site.map);
    for (const use of undeclaredPrefixes(reading.prefixes, declared)) {
      out.push({
        path: selector,
        message:
          `'${selector}: ${site.text}' names the namespace prefix '${use.prefix}', which '${map}' does not declare. ` +
          `Bind '${use.prefix}' to its namespace URI in '${map}'.`,
      });
    }
  }
  return out;
}

/** The schema nodes a property schema is, through references and unions. */
function alternativesOf(node: unknown, root: Schema, external: ExternalSchemaResolver | undefined): Schema[] {
  const out: Schema[] = [];
  const seen = new Set<object>();
  const visit = (n: unknown, r: Schema) => {
    if (!isSchema(n) || seen.has(n)) return;
    seen.add(n);
    out.push(n);
    if (typeof n.$ref === "string") {
      const target = resolveRefIn(n, r, external);
      if (target.schema !== n) visit(target.schema, target.root);
    }
    for (const union of ["oneOf", "anyOf", "allOf"] as const) {
      if (Array.isArray(n[union])) for (const branch of n[union]) visit(branch, r);
    }
  };
  visit(node, root);
  return out;
}

const holdsNoObject = (node: Schema) =>
  typeof node.type === "string" ? node.type !== "object" : Array.isArray(node.type) && !node.type.includes("object");

/**
 * Why the annotation written on `node` is malformed or misplaced, or undefined
 * when it is not: a JSON Pointer from the root, on a string of a selector
 * format, and — when `root` is a kind's schema (`isResource`) — naming a
 * property the resource declares that may hold a map.
 */
export function namespacesFromAnnotationProblem(
  node: Schema,
  where: string,
  root: Schema,
  isResource: boolean,
  external: ExternalSchemaResolver | undefined,
): string | undefined {
  const raw = node[NAMESPACES_FROM_ANNOTATION];
  const segments = readNamespacesPointer(raw);
  if (!segments) {
    return `'${where}' must be a JSON Pointer from the resource root to the map binding the selector's namespace prefixes ('/namespaces').`;
  }
  if (!selectorReader(node)) {
    return `'${where}' is read only on a string declaring 'format: xpath' or 'format: xslt-pattern', so here it binds nothing.`;
  }
  if (!isResource) return undefined;
  let current: Schema[] = [root];
  for (const segment of segments) {
    current = current.flatMap((holder) =>
      alternativesOf(holder, root, external).flatMap((alternative) =>
        isSchema(alternative.properties) && isSchema(alternative.properties[segment]) ? [alternative.properties[segment]] : [],
      ),
    );
  }
  const targets = current.flatMap((target) => alternativesOf(target, root, external));
  if (targets.length === 0) {
    return `'${where}: ${String(raw)}' names no property the resource declares; point it at the map binding the selector's namespace prefixes.`;
  }
  if (targets.every(holdsNoObject)) {
    return `'${where}: ${String(raw)}' names a property that holds no map; point it at the map binding the selector's namespace prefixes.`;
  }
  return undefined;
}

/** What the annotation reads: the map its pointer names. */
export const namespacesFromReads: ReadReporter = ({ value }) => {
  const segments = readNamespacesPointer(value);
  return segments ? [{ kind: "value", keys: placeAt([], value as string) }] : [];
};
