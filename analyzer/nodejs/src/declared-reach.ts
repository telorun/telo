/**
 * The declared-slot view of a kind's reach: every reference pattern its schema
 * declares with every slot any branch holds there, and the scope slots placed
 * off a top-level property. Read by the editor's port list and the registry.
 *
 * Browser-safe: no Node built-ins.
 */
import { followSchemaReferences } from "./schema-reference.js";
import { readRefSlot } from "./ref-slot.js";
import { ITEMS, MAP_VALUES, expansionsAt, holdsItems, isWildcard, joinKey, patternKey, patternText, reachOfSchema, refSlotOfEntry, type Pattern, type SchemaFromResolver, type SchemaReach, type ShapeResolver } from "./reference-reach.js";
import type { RefFieldEntry, SchemaFromFieldEntry, ScopeFieldEntry } from "./reference-field-map.js";

/** A reference pattern a kind's schema declares, with every slot any branch
 *  declares there. */
export interface DeclaredReference {
  /** The pattern, relative to the resource root, in its dotted spelling. */
  path: string;
  /** The same pattern as segments — exact for a key holding a dot. */
  fieldKeys: Pattern;
  isArray: boolean;
  /** Every accepted kind, unioned across the entries in declaration order. */
  kinds: string[];
  /** Every entry declared at the pattern; `isArray` is the pattern's. */
  entries: RefFieldEntry[];
}

/** A stop a kind's schema declares at a pattern. */
export interface DeclaredStop {
  path: string;
  scopes: ScopeFieldEntry[];
  schemaFrom: SchemaFromFieldEntry[];
  /** True when a schema-from anchor's schema declares it, not the kind's own
   *  or a named shape the kind's own reaches. */
  viaAnchor: boolean;
}

export interface DeclaredReach {
  references: DeclaredReference[];
  stops: DeclaredStop[];
}

/**
 * The patterns a kind's schema declares. A recursive slot's pattern is its
 * outermost occurrence. With `schemaFrom`, a static schema-from stop also
 * contributes the patterns of its anchor, rooted at the stop's pattern, and
 * with `shapes` a named shape contributes its own the same way; a chain leading
 * back to a reach already being expanded stops there.
 */
export function declaredReach(
  schema: Record<string, any>,
  schemaFrom?: SchemaFromResolver,
  shapes?: ShapeResolver,
): DeclaredReach {
  const references = new Map<string, DeclaredReference>();
  const stops: DeclaredStop[] = [];
  const expanding = new Set<SchemaReach>();

  const collect = (reach: SchemaReach, base: Pattern, anchored: boolean): void => {
    expanding.add(reach);
    for (const at of reach.paths.values()) {
      if (at.refs.length === 0) continue;
      const fieldKeys = [...base, ...at.pattern];
      const key = patternKey(fieldKeys);
      let declared = references.get(key);
      if (!declared) {
        declared = {
          path: patternText(fieldKeys),
          fieldKeys,
          isArray: holdsItems(fieldKeys),
          kinds: [],
          entries: [],
        };
        references.set(key, declared);
      }
      for (const entry of at.refs) {
        declared.entries.push(base.length > 0 ? { ...entry, isArray: declared.isArray } : entry);
        for (const kind of entry.refs) {
          if (!declared.kinds.includes(kind)) declared.kinds.push(kind);
        }
      }
    }
    for (const stop of reach.stops.values()) {
      const path = [...base, ...stop.pattern];
      if (stop.scopes.length > 0 || stop.schemaFrom.length > 0) {
        stops.push({
          path: patternText(path),
          scopes: stop.scopes,
          schemaFrom: stop.schemaFrom,
          viaAnchor: anchored,
        });
      }
      for (const next of expansionsAt(stop, reach, schemaFrom, shapes)) {
        if (!expanding.has(next.reach)) collect(next.reach, path, anchored || next.anchor);
      }
    }
    expanding.delete(reach);
  };
  collect(reachOfSchema(schema), [], false);
  return { references: [...references.values()], stops };
}

/** An `x-telo-scope` annotation a kind's schema writes where no scope can be
 *  stood up: anywhere but a named top-level property of the resource. */
export interface MisplacedScope {
  /** Where the annotation is written in the schema (`properties.a.properties.with`). */
  location: string;
  /** Why the position is not a named top-level property. */
  reason: string;
}

/**
 * Every `x-telo-scope` annotation `schema` writes outside a named top-level
 * property — one in the root's `properties` or a root variant's `properties`,
 * written directly or through a local `$ref`. The kernel stands a scope up at
 * that one concrete site; a nested object, an array item, a map value, a
 * recursive shape, the root itself, or a node the root's reach never gets to
 * (a `$defs` entry reached only through another kind's schema-from) has none.
 */
export function misplacedScopeSlots(schema: Record<string, any>): MisplacedScope[] {
  const reach = reachOfSchema(schema);
  const recursesToRoot = [...reach.paths.values()].some((at) => at.recurse.some((to) => to.length === 0));
  const legal = new Set<object>();
  const out: MisplacedScope[] = [];
  const reported = new Set<string>();
  const report = (location: string, reason: string) => {
    if (reported.has(location)) return;
    reported.add(location);
    out.push({ location, reason });
  };
  for (const { path, node, location } of reach.scopeNodes) {
    const text = patternText(path);
    const reason =
      path.length === 0
        ? "it is the resource root itself"
        : path.some((segment) => isWildcard(segment, "{}"))
          ? `it applies to the values of an open-keyed map ('${text}')`
          : holdsItems(path)
            ? `it applies to the items of an array ('${text}')`
            : path.length > 1
              ? `it is nested under an object ('${text}')`
              : recursesToRoot
                ? "the schema refers back to its own root, so it recurs below the top level"
                : undefined;
    if (reason === undefined) legal.add(node);
    else report(location, reason);
  }
  const seen = new Set<object>();
  const scan = (value: unknown, at: string): void => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item, i) => scan(item, `${at}[${i}]`));
      return;
    }
    const node = value as Record<string, unknown>;
    if ("x-telo-scope" in node && !legal.has(node)) {
      report(at, "no top-level property of the resource reaches it");
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== "x-telo-scope") scan(child, joinKey(at, key));
    }
  };
  scan(schema, "");
  return out;
}

