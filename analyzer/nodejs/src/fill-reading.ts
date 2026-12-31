/**
 * What a holder's keywords read of a boundary's fill (`schema-carve.ts`).
 *
 * A boundary's fill is what its class fills on the value it is handed; the
 * holder reading it is judged on that fill only at the places its own keywords
 * evaluate: a place a keyword other than an applicator or an annotation sits at
 * or beneath (a `default` included, since a filled member keeps the holder's
 * own default out), a member of an object whose members a keyword reads as a
 * set (`required`, `additionalProperties: false`, `minProperties`, …), and the
 * whole subtree beneath a `const`, an `enum`, `uniqueItems` or another
 * boundary's stand-in. Every applicator is followed, composites included, and
 * the boundary's own stand-in reads nothing. A fill is projected onto what is
 * read: the holder's verdict is the same for two fills agreeing there, so a key
 * holding the projection splits only where the holder's verdict can differ.
 *
 * Browser-safe.
 */
import { schemaPattern } from "@telorun/sdk";
import { boundaryCarveOf, SCHEMA_CARVE_KEYWORD, type BoundaryFill, type FillEntry } from "./schema-carve.js";
import { ROOT_PATH, SharedPaths, resolveSchemaReference, schemaReferenceParts, type PathId } from "./schema-reference.js";

type Schema = Record<string, any>;
type Keys = readonly (string | number)[];

/** What a holder reads at one place: whether its presence or value is read
 *  (`here`), and whether everything beneath it is (`whole`). */
export interface PlaceRead {
  readonly here: boolean;
  readonly whole: boolean;
}

/** What a holder reads beneath one boundary's data position, places relative
 *  to it. `text` names it: two readings of one text read alike. */
export interface FillReading {
  readonly text: string;
  read(place: Keys): PlaceRead;
}

/** A reading at the boundary's own position: also whether the holder reads
 *  anything there beyond the boundary's presence — a `const`, an `enum`,
 *  `uniqueItems` or another boundary's stand-in on the way, a keyword at the
 *  position that is no applicator or annotation (a `type` beside the `$ref`,
 *  an `x-telo-*` annotation), anything beneath it, or its members as a set.
 *  Where it reads nothing more, what is written beneath the position is no
 *  input of the holder's verdict. */
export interface PositionReading extends FillReading {
  readonly beyondPresence: boolean;
}

const APPLICATORS = new Set([
  "$ref", "allOf", "anyOf", "oneOf", "not", "if", "then", "else", "properties", "patternProperties",
  "additionalProperties", "items", "prefixItems", "additionalItems", "contains", "dependentSchemas", SCHEMA_CARVE_KEYWORD,
]);
const ANNOTATIONS = new Set([
  "title", "description", "examples", "$comment", "$id", "$schema", "$anchor", "$dynamicAnchor", "$defs", "definitions",
  "readOnly", "writeOnly", "deprecated",
]);
const WHOLE = new Set(["const", "enum", "uniqueItems"]);
const MEMBER_SET = new Set([
  "required", "propertyNames", "minProperties", "maxProperties", "dependencies", "dependentRequired", "dependentSchemas",
  "unevaluatedProperties", "minItems", "maxItems", "contains", "minContains", "maxContains", "unevaluatedItems",
]);

const isSchema = (value: unknown): value is Schema => !!value && typeof value === "object" && !Array.isArray(value);

/** `read`, asked at most once. */
function lazily<T>(read: () => T): () => T {
  let held: { readonly value: T } | undefined;
  return () => (held ??= { value: read() }).value;
}

interface Entered {
  readonly node: Schema;
  readonly doc: Schema | undefined;
}

const escapeSegment = (key: string | number): string => String(key).replace(/~/g, "~0").replace(/\//g, "~1");
const pointerOf = (keys: Keys): string => keys.map((key) => `/${escapeSegment(key)}`).join("");

/** The segments of a relative JSON Pointer. */
export function placeSegments(place: string): string[] {
  return place === "" ? [] : place.split("/").slice(1).map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/**
 * The reading of the holder `schema` — a node of `document`, references to
 * named shapes resolved through `lookup` — beneath the data position `at`,
 * where the boundary standing as carve `own` is.
 */
export function fillReadingAt(
  schema: Schema,
  document: Schema | undefined,
  lookup: (id: string) => Schema | undefined,
  at: Keys,
  own: string,
): PositionReading {
  // Every named shape the holder reaches, read now: the layer holding them
  // closes before the reading is asked.
  const documents = new Map<string, Schema>();
  // Each stand-in's carve, read now: a door's own tokens answer only in it.
  const carves = new Map<unknown, string>();
  const collect = (start: object): void => {
    const seen = new Set<object>();
    const pending: unknown[] = [start];
    while (pending.length > 0) {
      const node = pending.pop();
      if (!node || typeof node !== "object" || seen.has(node)) continue;
      seen.add(node);
      if (Array.isArray(node)) {
        for (const item of node) pending.push(item);
        continue;
      }
      const { $ref: ref, [SCHEMA_CARVE_KEYWORD]: token } = node as Schema;
      if (typeof ref === "string") {
        const { shape } = schemaReferenceParts(ref);
        if (shape !== undefined && !documents.has(shape)) {
          const found = lookup(shape);
          if (isSchema(found)) {
            documents.set(shape, found);
            pending.push(found);
          }
        }
      }
      const carve = token === undefined ? undefined : boundaryCarveOf(token);
      if (carve !== undefined) carves.set(token, carve);
      for (const [key, value] of Object.entries(node)) if (key !== SCHEMA_CARVE_KEYWORD) pending.push(value);
    }
  };
  collect(schema);
  if (document && document !== schema) collect(document);
  const resolve = (id: string) => documents.get(id);

  /** A node in a document: a shape and one extending it share objects, which say something else in each. */
  const nodes = new SharedPaths<unknown>();
  const placeOf = ({ node, doc }: Entered): PathId => nodes.extend(nodes.extend(ROOT_PATH, node), doc);
  /** What reads the value a node reads beside it: what its `$ref` names, its compositions and conditions. */
  const besides = ({ node, doc }: Entered): Entered[] => {
    const target = typeof node.$ref === "string" ? resolveSchemaReference(node.$ref, doc, resolve) : undefined;
    return [
      ...(target ? [{ node: target.node, doc: target.document }] : []),
      ...[
        ...["allOf", "anyOf", "oneOf"].flatMap((keyword) => (Array.isArray(node[keyword]) ? (node[keyword] as unknown[]) : [])),
        ...["not", "if", "then", "else"].map((keyword) => node[keyword] as unknown),
        ...["dependentSchemas", "dependencies"].flatMap((keyword) => (isSchema(node[keyword]) ? Object.values(node[keyword]) : [])),
      ].flatMap((each) => (isSchema(each) ? [{ node: each, doc }] : [])),
    ];
  };
  /** What reads the members and items of the value a node reads. */
  const beneath = ({ node, doc }: Entered): Entered[] =>
    [
      ...(isSchema(node.properties) ? Object.values(node.properties) : []),
      ...(isSchema(node.patternProperties) ? Object.values(node.patternProperties) : []),
      node.additionalProperties,
      ...(Array.isArray(node.items) ? node.items : [node.items]),
      ...(Array.isArray(node.prefixItems) ? node.prefixItems : []),
      node.additionalItems,
      node.contains,
    ].flatMap((each: unknown) => (isSchema(each) ? [{ node: each, doc }] : []));

  const expand = (entries: readonly Entered[]): Entered[] => {
    const seen = new Set<PathId>();
    // The next to read is the last.
    const pending = [...entries].reverse();
    const out: Entered[] = [];
    for (let entry = pending.pop(); entry; entry = pending.pop()) {
      if (!isSchema(entry.node)) continue;
      const place = placeOf(entry);
      if (seen.has(place)) continue;
      seen.add(place);
      out.push(entry);
      pending.push(...besides(entry).reverse());
    }
    return out;
  };
  const descend = (entries: readonly Entered[], key: string | number): Entered[] => {
    const out: Entered[] = [];
    const text = String(key);
    for (const { node, doc } of entries) {
      let matched = false;
      if (isSchema(node.properties) && Object.hasOwn(node.properties, text)) {
        matched = true;
        out.push({ node: node.properties[text], doc });
      }
      if (isSchema(node.patternProperties)) {
        for (const [pattern, member] of Object.entries(node.patternProperties)) {
          let test: { test(text: string): boolean };
          try {
            test = schemaPattern(pattern, "u");
          } catch {
            // A pattern RE2 cannot read reads every member.
            out.push({ node: member as Schema, doc });
            continue;
          }
          if (test.test(text)) {
            matched = true;
            out.push({ node: member as Schema, doc });
          }
        }
      }
      if (!matched && isSchema(node.additionalProperties)) out.push({ node: node.additionalProperties, doc });
      if (/^\d+$/.test(text)) {
        const index = Number(text);
        if (isSchema(node.items)) out.push({ node: node.items, doc });
        if (Array.isArray(node.items)) {
          if (index < node.items.length) out.push({ node: node.items[index], doc });
          else if (isSchema(node.additionalItems)) out.push({ node: node.additionalItems, doc });
        }
        if (Array.isArray(node.prefixItems) && index < node.prefixItems.length) out.push({ node: node.prefixItems[index], doc });
        if (isSchema(node.contains)) out.push({ node: node.contains, doc });
      }
    }
    return expand(out);
  };
  /** Whether a stand-in of a boundary other than `skip` is among `entries`. */
  const otherBoundary = (entries: readonly Entered[], skip: string | undefined) =>
    entries.some(({ node }) => {
      const carve = carves.get(node[SCHEMA_CARVE_KEYWORD]);
      return carve !== undefined && carve !== skip;
    });
  const readsWhole = (entries: readonly Entered[]) =>
    entries.some(({ node }) => Object.keys(node).some((key) => WHOLE.has(key) && (key !== "uniqueItems" || node[key] === true)));
  const readsMembers = (entries: readonly Entered[]) =>
    entries.some(
      ({ node }) =>
        Object.keys(node).some((key) => MEMBER_SET.has(key)) ||
        node.additionalProperties === false ||
        node.additionalItems === false ||
        node.items === false,
    );
  const readsItself = (entries: readonly Entered[]) =>
    entries.some(({ node }) => Object.keys(node).some((key) => !APPLICATORS.has(key) && !ANNOTATIONS.has(key)));
  /** Every node of the holder at or beneath which something reads. */
  const readers = lazily((): ReadonlySet<PathId> => {
    const entries = [...rootSet];
    const heldBy = new Map<PathId, PathId[]>(entries.map((entry) => [placeOf(entry), []]));
    for (const entry of entries) {
      for (const next of [...besides(entry), ...beneath(entry)]) {
        const place = placeOf(next);
        let holders = heldBy.get(place);
        if (!holders) {
          heldBy.set(place, (holders = []));
          entries.push(next);
        }
        holders.push(placeOf(entry));
      }
    }
    const reading = entries.filter((entry) => readsItself([entry]) || otherBoundary([entry], undefined)).map(placeOf);
    const found = new Set(reading);
    for (const place of reading) {
      for (const holder of heldBy.get(place)!) {
        if (found.has(holder)) continue;
        found.add(holder);
        reading.push(holder);
      }
    }
    return found;
  });
  /** Whether anything at or beneath a node reads. */
  const readsBeneath = (entries: readonly Entered[], skip: string | undefined): boolean =>
    readsItself(entries) ||
    otherBoundary(entries, skip) ||
    entries.some((entry) => beneath(entry).some((each) => readers().has(placeOf(each))));

  const rootSet = expand([{ node: schema, doc: document }]);
  // The path to the boundary: what reads above it, and the schema at it.
  let set = rootSet;
  let above = false;
  let parentMembers = false;
  for (let depth = 0; depth < at.length; depth++) {
    if (readsWhole(set) || otherBoundary(set, undefined)) above = true;
    if (depth === at.length - 1) parentMembers = readsMembers(set);
    set = descend(set, at[depth]!);
  }
  const atBoundary = set;
  const memo = new Map<string, PlaceRead>();
  const read = (place: Keys): PlaceRead => {
    const text = pointerOf(place);
    const known = memo.get(text);
    if (known) return known;
    let out: PlaceRead;
    if (above) out = { here: true, whole: true };
    else {
      let entries = atBoundary;
      let presence = place.length === 0 && parentMembers;
      out = { here: false, whole: false };
      for (let depth = 0; ; depth++) {
        if (readsWhole(entries) || otherBoundary(entries, depth === 0 ? own : undefined)) {
          out = { here: true, whole: true };
          break;
        }
        if (depth === place.length) {
          out = { here: presence || readsBeneath(entries, depth === 0 ? own : undefined) || readsMembers(entries), whole: false };
          break;
        }
        presence = depth === place.length - 1 && readsMembers(entries);
        entries = descend(entries, place[depth]!);
      }
    }
    memo.set(text, out);
    return out;
  };
  const replacer = (key: string, value: unknown) => (key === SCHEMA_CARVE_KEYWORD ? `carve:${carves.get(value) ?? ""}` : value);
  const text = JSON.stringify([
    above,
    parentMembers,
    own,
    atBoundary.map((entry) => entry.node),
    [...documents].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  ], replacer);
  const beyondPresence = above || readsBeneath(atBoundary, own) || readsMembers(atBoundary);
  return { text, read, beyondPresence };
}

/** A reading moved beneath `prefix` of the position it reads at. */
export function relocatedReading(reading: FillReading, prefix: Keys): FillReading {
  if (prefix.length === 0) return reading;
  return { text: JSON.stringify([reading.text, prefix]), read: (place) => reading.read([...prefix, ...place]) };
}

/** Whether `reading` reads nothing at or beneath its position. */
export function readsNothing(reading: FillReading): boolean {
  const at = reading.read([]);
  return !at.here && !at.whole;
}

const NOTHING = Symbol("nothing read");

const isRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** `fill` projected onto what `reading` reads: each entry kept as far as it is
 *  read, an entry nothing reads dropped. */
export function projectedFill(fill: BoundaryFill, reading: FillReading): FillEntry[] {
  const project = (keys: Keys, value: unknown): unknown => {
    const at = reading.read(keys);
    if (at.whole) return value;
    if (!at.here) return NOTHING;
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(value)) {
      const kept = project([...keys, key], member);
      if (kept !== NOTHING) out[key] = kept;
    }
    return out;
  };
  const out: FillEntry[] = [];
  for (const entry of fill) {
    const value = project(placeSegments(entry.place), entry.value);
    if (value !== NOTHING) out.push({ place: entry.place, value });
  }
  return out;
}

const mergedValue = (first: unknown, second: unknown): unknown => {
  if (!isRecord(first) || !isRecord(second)) return first;
  const out: Record<string, unknown> = { ...first };
  for (const [key, member] of Object.entries(second)) out[key] = key in out ? mergedValue(out[key], member) : member;
  return out;
};

const placedBeneath = (value: unknown, keys: readonly string[], member: unknown): unknown => {
  if (keys.length === 0) return mergedValue(value, member);
  if (!isRecord(value)) return value;
  const [head, ...rest] = keys as [string, ...string[]];
  return { ...value, [head]: head in value ? placedBeneath(value[head], rest, member) : rest.length === 0 ? member : nested(rest, member) };
};

const nested = (keys: readonly string[], member: unknown): unknown =>
  keys.reduceRight<unknown>((inner, key) => ({ [key]: inner }), member);

/** Two fills of one position as one, the first's value kept where both fill
 *  one place, shortest place first. */
export function mergedFill(first: BoundaryFill, second: BoundaryFill): FillEntry[] {
  let out: FillEntry[] = [...first];
  for (const entry of second) {
    const segments = placeSegments(entry.place);
    const holder = out.findIndex((each) => {
      const at = placeSegments(each.place);
      return at.length <= segments.length && at.every((key, i) => key === segments[i]);
    });
    if (holder >= 0) {
      const at = placeSegments(out[holder]!.place);
      out[holder] = { place: out[holder]!.place, value: placedBeneath(out[holder]!.value, segments.slice(at.length), entry.value) };
      continue;
    }
    // Entries beneath it fold into it.
    let value = entry.value;
    out = out.filter((each) => {
      const at = placeSegments(each.place);
      const beneath = at.length > segments.length && segments.every((key, i) => key === at[i]);
      if (beneath) value = placedBeneath(value, at.slice(segments.length), each.value);
      return !beneath;
    });
    out.push({ place: entry.place, value });
  }
  return out.sort((a, b) => (a.place < b.place ? -1 : a.place > b.place ? 1 : 0));
}

/** `fill` with each place moved beneath `prefix`. */
export function relocatedFill(fill: BoundaryFill, prefix: Keys): FillEntry[] {
  const head = pointerOf(prefix);
  return fill.map((entry) => ({ place: `${head}${entry.place}`, value: entry.value }));
}
