/**
 * **Which schema `default:` fills a value, and with what — the one rule.**
 *
 * A default fills a member the value leaves out exactly where resource
 * validation's filling configuration (`useDefaults`) fills one:
 *
 * 1. `properties` — the member's own `default`, and everything beneath it;
 * 2. `items`, object form — beneath each item;
 * 3. `items`, tuple form — each position's own `default` where that index holds
 *    nothing (one past a hole leaves the hole), and beneath each position;
 * 4. `additionalItems` — beneath each item past the tuple;
 * 5. `additionalProperties` — beneath each member `properties` does not name and
 *    no `patternProperties` pattern matches (a member a `properties` default
 *    has just filled is named);
 * 6. `patternProperties` — beneath each member a pattern matches, every
 *    matching pattern in order, read through the schema pattern seam (RE2);
 * 7. `dependencies`, schema form — beneath the object when the trigger key is
 *    present (the array form fills nothing);
 * 8. `then` when `if` passes, `else` when it fails, neither without an `if`.
 *
 * Throughout: through `$ref` and `allOf`; never inside a composite rule —
 * `anyOf`, `oneOf`, `not`, `if` itself, `contains`, `propertyNames` — nor
 * anything nested below one; beneath a member the value writes as beneath one a
 * default filled; each default read as its literal would be
 * (`decodedSchemaDefault`, unless the caller reads the written literal).
 *
 * Parts are visited in the validator's order: on one node, its `$ref`, its
 * `allOf` members, its `if` / `then` / `else`, then — on an object — its own
 * `properties` defaults, `additionalProperties`, `dependencies`, `properties`
 * and `patternProperties`, or — on a list — its tuple defaults,
 * `additionalItems` and `items`. So the first of two parts declaring a default
 * for one member fills it, and an `if` sees the value as filled when the
 * validator evaluates it: after `$ref` and `allOf`, before the node's own
 * `properties` defaults. A node the caller names ({@link SchemaDefaultsOptions.reaches},
 * a boundary's stand-in) is written into right after its `$ref`.
 *
 * **How `if` is judged.** By a validation that fills nothing (the validator
 * evaluates `if` as a composite rule), asked through {@link SchemaDefaultsOptions.decide},
 * a seam the caller supplies so this reader depends on no host. A value not yet
 * known (an expression, a value a choice decides) is a stand-in there: `if`
 * passing with no finding fills `then`, failing with a finding no stand-in
 * excuses fills `else`, and anything else is undecided — neither branch fills,
 * or, where the caller answers that the value will be known when it is created
 * (`held`), every member either branch would fill holds
 * {@link SchemaDefaultsOptions.held}.
 *
 * The kernel's template `self`, the instance-type default filler the validators
 * run, and every read of `self` a consumer's forward view makes go through it.
 * Pinned against the validator by `analyzer/schema-default-conformance/`.
 * Browser-safe.
 */
import { isCelRecord, isCompiledValue, schemaPattern } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import { decodePlainLiterals } from "./plain-literal-decoding.js";
import { isResolvedReference } from "./resolved-reference.js";
import { resolveRefIn, type ExternalSchemaResolver } from "./schema-compat.js";
import { isValidationOverflow } from "./schema-validation.js";

/** A schema node with the document its local references resolve against. */
export interface SchemaPart {
  readonly schema: Record<string, any>;
  readonly root: Record<string, any>;
}

type Key = string | number;

/** How an `if` decides a value: `true` fills `then`, `false` fills `else`,
 *  `undefined` fills neither, `held` holds what either would fill. */
export type SchemaIfVerdict = boolean | "held" | undefined;

export interface SchemaDefaultsOptions {
  readonly external?: ExternalSchemaResolver;
  /** Which defaults are filled; every one when absent. */
  readonly admits?: (part: SchemaPart) => boolean;
  /** What a default stands for: decoded as its literal would be when absent. */
  readonly read?: (part: SchemaPart) => unknown;
  /** A value the caller's domain holds that nothing is filled beneath, beside
   *  an expression, a reference and an embed. */
  readonly leaf?: (value: unknown) => boolean;
  /** Fill `value` itself rather than a copy along what changes. */
  readonly inPlace?: boolean;
  /** A value that is neither a plain record nor a list, nor a leaf every reader
   *  leaves alone: answered by the caller — `fill` fills what it holds, `missing`
   *  is what the position holds where it holds nothing. Left as it is when absent. */
  readonly other?: (value: unknown, fill: (held: unknown) => unknown, missing: () => unknown) => unknown;
  /** Told each default filled, with the keys of the member it fills. */
  readonly filled?: (keys: readonly Key[], part: SchemaPart) => void;
  /** Each container copied, beside the one it copies. */
  readonly copied?: (copy: object, original: object) => void;
  /** How the `if` of `part` decides `value`, which stands at `keys` of the
   *  instance — judged by a validation that fills nothing. Absent: no `if`
   *  decides, so neither branch fills. */
  readonly decide?: (part: SchemaPart, value: unknown, keys: readonly Key[]) => SchemaIfVerdict;
  /** What a member a `held` verdict would fill holds: a leaf to this reader. */
  readonly held?: unknown;
  /** Nodes where the caller writes into the value as the walk reaches them,
   *  right after the node's `$ref` and before its `allOf` and its own
   *  defaults: `at` says whether `part` is one, `reach` answers the value the
   *  walk goes on with, the value standing at `keys` of the instance. */
  readonly reaches?: {
    at(part: SchemaPart): boolean;
    reach(part: SchemaPart, value: unknown, keys: readonly Key[]): unknown;
  };
}

export interface SchemaDefaults {
  /** True when some default could be filled anywhere. */
  readonly fillsAny: boolean;
  /**
   * `value`, standing at `keys` of the schema's root, with every default
   * beneath it filled. `path[i]` is what the instance holds at
   * `keys.slice(0, i)`: what decides an `if`, a `dependencies` entry or the
   * members `additionalProperties` reaches above `value`. A prefix it does not
   * give is a value not yet known.
   */
  fill(value: unknown, keys?: readonly Key[], path?: readonly unknown[]): unknown;
  /** What the instance holds at `[...missing, ...rest]` where its value leaves
   *  out the last member of `missing` (its holder present, `path` as for
   *  {@link fill}, its last entry the holder): the default there, filled, read
   *  along `rest`. Undefined when nothing fills it. */
  missingAt(missing: readonly Key[], rest?: readonly Key[], path?: readonly unknown[]): unknown;
}

/** What `fill` answers, or `otherwise` where filling never ends: a default whose
 *  own members fill it again, which the validation of the resource refuses. */
export function finishedFill<T>(fill: () => T, otherwise: T): T {
  try {
    return fill();
  } catch (error) {
    if (isValidationOverflow(error)) return otherwise;
    throw error;
  }
}

/** A schema `default:` as a fresh value: a copy of what is written, its plain-encoded
 *  literals decoded against the node declaring it. */
export function decodedSchemaDefault(
  node: Record<string, any>,
  external?: ExternalSchemaResolver,
  root: Record<string, any> = node,
): unknown {
  return decodePlainLiterals(structuredClone(node.default), node, external, root);
}

const isSchemaObject = (node: unknown): node is Record<string, any> =>
  !!node && typeof node === "object" && !Array.isArray(node);

const isPart = (part: SchemaPart | undefined): part is SchemaPart => part !== undefined;

/** A value no reader fills beneath: an expression, a reference, an embed. */
function isLeaf(value: unknown): boolean {
  return isCompiledValue(value) || isTaggedSentinel(value) || isResolvedReference(value);
}

/** The schema nodes whose visits of one value are under way, innermost first. */
interface OpenNodes {
  readonly schema: object;
  readonly above: OpenNodes | undefined;
}

const isOpen = (schema: object, open: OpenNodes | undefined): boolean => {
  for (let at = open; at; at = at.above) if (at.schema === schema) return true;
  return false;
};

/** Where one visit stands. */
interface Visit {
  /** The nodes this value is being visited against. One met again beneath itself
   *  closes an in-place cycle, refused where it is declared, and fills nothing. */
  readonly open?: OpenNodes;
  /** Defaults being filled inside their own default, which never ends. */
  readonly filling: ReadonlySet<object>;
  /** Members a branch would fill hold `held`. */
  readonly holding: boolean;
  /** Where the value stands in the instance. */
  readonly keys: readonly Key[];
  readonly inPlace: boolean;
  /** Told each member subschema applied to the visited value itself. */
  readonly trace?: (key: Key, part: SchemaPart, holding: boolean) => void;
}

export function schemaDefaults(schema: Record<string, any>, options: SchemaDefaultsOptions = {}): SchemaDefaults {
  const { external, admits = () => true, inPlace = false, other, filled, copied, decide, reaches } = options;
  const holds = "held" in options;
  const held = options.held;
  const leaf = (value: unknown): boolean =>
    (holds && value === held) || isLeaf(value) || (options.leaf?.(value) ?? false);
  const read = options.read ?? ((part: SchemaPart) => decodedSchemaDefault(part.schema, external, part.root));
  // A boolean schema (`true` / `false`) describes no member and holds no default.
  const top: SchemaPart = { schema: isSchemaObject(schema) ? schema : {}, root: schema };
  const sub = (node: unknown, part: SchemaPart): SchemaPart | undefined =>
    isSchemaObject(node) ? { schema: node, root: part.root } : undefined;
  const fillsHere = (part: SchemaPart): boolean => "default" in part.schema && admits(part);

  const referenced = (part: SchemaPart): SchemaPart | undefined => {
    if (typeof part.schema.$ref !== "string") return undefined;
    const target = resolveRefIn(part.schema, part.root, external);
    return target.schema !== part.schema ? target : undefined;
  };
  const ownProperties = (part: SchemaPart): [string, SchemaPart][] =>
    isSchemaObject(part.schema.properties)
      ? Object.entries(part.schema.properties).flatMap(([key, child]) => {
          const at = sub(child, part);
          return at ? [[key, at] as [string, SchemaPart]] : [];
        })
      : [];
  const patterns = (part: SchemaPart): [string, SchemaPart][] =>
    isSchemaObject(part.schema.patternProperties)
      ? Object.entries(part.schema.patternProperties).flatMap(([pattern, child]) => {
          const at = sub(child, part);
          return at ? [[pattern, at] as [string, SchemaPart]] : [];
        })
      : [];
  const matchers = new Map<string, { test(text: string): boolean }>();
  const matches = (pattern: string, key: string): boolean => {
    let matcher = matchers.get(pattern);
    if (!matcher) matchers.set(pattern, (matcher = schemaPattern(pattern, "u")));
    return matcher.test(key);
  };
  /** Whether `additionalProperties` reaches `key` of an object `part` describes. */
  const isAdditional = (part: SchemaPart, key: string): boolean =>
    !(isSchemaObject(part.schema.properties) && Object.hasOwn(part.schema.properties, key)) &&
    !patterns(part).some(([pattern]) => matches(pattern, key));
  const tuple = (part: SchemaPart): SchemaPart[] | undefined =>
    Array.isArray(part.schema.items)
      ? part.schema.items.map((item: unknown) => sub(item, part) ?? { schema: {}, root: part.root })
      : undefined;
  const dependencySchemas = (part: SchemaPart): [string, SchemaPart][] =>
    isSchemaObject(part.schema.dependencies)
      ? Object.entries(part.schema.dependencies).flatMap(([key, dependency]) => {
          const at = sub(dependency, part);
          return at ? [[key, at] as [string, SchemaPart]] : [];
        })
      : [];
  const branches = (part: SchemaPart): SchemaPart[] =>
    "if" in part.schema ? [sub(part.schema.then, part), sub(part.schema.else, part)].filter(isPart) : [];

  /** The parts describing the same value as `part`, in the validator's order. */
  const sameValue = (part: SchemaPart): SchemaPart[] => [
    ...[referenced(part)].filter(isPart),
    ...(Array.isArray(part.schema.allOf) ? part.schema.allOf.flatMap((m: unknown) => [sub(m, part)].filter(isPart)) : []),
    ...branches(part),
    ...dependencySchemas(part).map(([, p]) => p),
  ];
  /** The parts describing a member of a value `part` describes. */
  const memberParts = (part: SchemaPart): SchemaPart[] => [
    ...ownProperties(part).map(([, p]) => p),
    ...patterns(part).map(([, p]) => p),
    ...[sub(part.schema.additionalProperties, part), sub(part.schema.additionalItems, part)].filter(isPart),
    ...(isSchemaObject(part.schema.items) ? [sub(part.schema.items, part)!] : (tuple(part) ?? [])),
  ];

  // Whether filling beneath a part can write a default, remembered per node so a
  // recursive schema is answered rather than cut at its cycle.
  const beneath = new Map<object, boolean>();
  const fillsBeneath = (start: SchemaPart): boolean => {
    const known = beneath.get(start.schema);
    if (known !== undefined) return known;
    const seen = new Set<object>();
    const pending: SchemaPart[] = [start];
    let reached = false;
    while (pending.length > 0 && !reached) {
      const next = pending.pop()!;
      if (seen.has(next.schema)) continue;
      seen.add(next.schema);
      const answered = beneath.get(next.schema);
      if (answered !== undefined) {
        reached = answered;
        continue;
      }
      if (reaches?.at(next)) {
        reached = true;
        continue;
      }
      pending.push(...sameValue(next));
      for (const child of memberParts(next)) {
        if (fillsHere(child)) reached = true;
        pending.push(child);
      }
    }
    beneath.set(start.schema, reached);
    return reached;
  };

  const isContainer = (value: unknown): value is Record<Key, unknown> =>
    Array.isArray(value) || isCelRecord(value);
  const isOther = (value: unknown): boolean =>
    value !== null && typeof value === "object" && !leaf(value) && !isContainer(value);

  /** `value` filled against `part`, in the validator's order. */
  const visit = (value: unknown, part: SchemaPart, at: Visit): unknown => {
    if (value === null || typeof value !== "object" || leaf(value) || isOpen(part.schema, at.open)) return value;
    if (!at.trace && !fillsBeneath(part)) return value;
    if (!isContainer(value)) {
      return other
        ? other(value, (inner) => visit(inner, part, { ...at, open: undefined, inPlace: false, trace: undefined }), () => undefined)
        : value;
    }
    const open: OpenNodes = { schema: part.schema, above: at.open };
    let out = value as Record<Key, unknown>;
    let owned = at.inPlace;
    const set = (key: Key, next: unknown) => {
      if (next === out[key]) return;
      if (!owned) {
        const copy = (Array.isArray(out) ? [...out] : { ...out }) as Record<Key, unknown>;
        copied?.(copy, out);
        out = copy;
        owned = true;
      }
      out[key] = next;
    };
    const same = (p: SchemaPart, holding = at.holding) => {
      const next = visit(out, p, { ...at, open, holding, inPlace: owned });
      if (next !== out) {
        out = next as Record<Key, unknown>;
        owned = true;
      }
    };
    /** Beneath the member at `key`, against `child`. */
    const member = (key: Key, child: SchemaPart) => {
      at.trace?.(key, child, at.holding);
      const held = out[key];
      if (held === undefined) return;
      const within = fillsHere(child) ? new Set([...at.filling, child.schema]) : at.filling;
      set(key, visit(held, child, { filling: within, holding: at.holding, keys: [...at.keys, key], inPlace: false }));
    };
    /** The default `child` declares, where the member at `key` holds nothing. */
    const assign = (key: Key, child: SchemaPart) => {
      if (!fillsHere(child) || at.filling.has(child.schema)) return;
      const missing = () => (at.holding ? held : read(child));
      if (out[key] === undefined) {
        set(key, missing());
        if (!at.holding) filled?.([...at.keys, key], child);
      } else if (other && isOther(out[key])) set(key, other(out[key], (inner) => inner, missing));
    };

    const target = referenced(part);
    if (target) same(target);
    if (reaches?.at(part)) {
      const next = reaches.reach(part, out, at.keys);
      if (next !== out) {
        out = next as Record<Key, unknown>;
        owned = true;
      }
    }
    for (const m of Array.isArray(part.schema.allOf) ? part.schema.allOf : []) {
      const p = sub(m, part);
      if (p) same(p);
    }
    if ("if" in part.schema && (isSchemaObject(part.schema.then) || isSchemaObject(part.schema.else))) {
      const condition = part.schema.if;
      const verdict: SchemaIfVerdict =
        typeof condition === "boolean"
          ? condition
          : isSchemaObject(condition) && decide
            ? decide({ schema: condition, root: part.root }, out, at.keys)
            : undefined;
      if (verdict === "held" && holds) {
        for (const branch of branches(part)) same(branch, true);
      } else if (verdict === true || verdict === false) {
        const branch = sub(verdict ? part.schema.then : part.schema.else, part);
        if (branch) same(branch);
      }
    }
    if (Array.isArray(out)) {
      const positions = tuple(part);
      positions?.forEach((position, i) => assign(i, position));
      const additional = sub(part.schema.additionalItems, part);
      if (positions && additional) {
        for (let i = positions.length; i < (out as unknown as unknown[]).length; i++) member(i, additional);
      }
      if (positions) positions.forEach((position, i) => i < (out as unknown as unknown[]).length && member(i, position));
      else {
        const items = sub(part.schema.items, part);
        if (items) for (let i = 0; i < (out as unknown as unknown[]).length; i++) member(i, items);
      }
      return out;
    }
    const properties = ownProperties(part);
    for (const [key, child] of properties) assign(key, child);
    const additional = sub(part.schema.additionalProperties, part);
    if (additional) {
      for (const key of Object.keys(out)) if (isAdditional(part, key)) member(key, additional);
    }
    for (const [key, dependency] of dependencySchemas(part)) {
      if (out[key] !== undefined) same(dependency);
    }
    for (const [key, child] of properties) member(key, child);
    for (const [pattern, child] of patterns(part)) {
      for (const key of Object.keys(out)) if (matches(pattern, key)) member(key, child);
    }
    return out;
  };

  /** The parts of a member at `key` of a value nothing says, `part` describing
   *  the value: what the schema alone reaches — a branch or a dependency only
   *  as held, since nothing decides it. */
  const schemaMembers = (part: SchemaPart, key: Key, holding: boolean, out: { part: SchemaPart; holding: boolean }[], seen: Set<object>) => {
    if (seen.has(part.schema)) return;
    seen.add(part.schema);
    const target = referenced(part);
    if (target) schemaMembers(target, key, holding, out, seen);
    for (const m of Array.isArray(part.schema.allOf) ? part.schema.allOf : []) {
      const p = sub(m, part);
      if (p) schemaMembers(p, key, holding, out, seen);
    }
    if (holds) {
      for (const branch of branches(part)) schemaMembers(branch, key, true, out, seen);
      for (const [, dependency] of dependencySchemas(part)) schemaMembers(dependency, key, true, out, seen);
    }
    if (typeof key === "number") {
      const positions = tuple(part);
      const items = positions ? (key < positions.length ? positions[key] : sub(part.schema.additionalItems, part)) : sub(part.schema.items, part);
      if (items) out.push({ part: items, holding });
      return;
    }
    const additional = sub(part.schema.additionalProperties, part);
    if (additional && isAdditional(part, key)) out.push({ part: additional, holding });
    const named = ownProperties(part).find(([name]) => name === key);
    if (named) out.push({ part: named[1], holding });
    for (const [pattern, child] of patterns(part)) if (matches(pattern, key)) out.push({ part: child, holding });
  };

  /** The parts a value at `keys` is filled against, in order, each with whether
   *  a held branch reached it. */
  const partsAt = (keys: readonly Key[], path: readonly unknown[] | undefined): { part: SchemaPart; holding: boolean }[] => {
    let parts = [{ part: top, holding: false }];
    keys.forEach((key, i) => {
      const next: { part: SchemaPart; holding: boolean }[] = [];
      const parent = path?.[i];
      if (isContainer(parent)) {
        // The parent as the validator fills it, its parts in order, each member
        // subschema applied to the member at `key` noted.
        let value: unknown = parent;
        for (const { part, holding } of parts) {
          value = visit(value, part, {
            filling: new Set(),
            holding,
            keys: keys.slice(0, i),
            inPlace: false,
            trace: (k, child, h) => {
              if (k === key) next.push({ part: child, holding: h });
            },
          });
        }
      } else {
        for (const { part, holding } of parts) schemaMembers(part, key, holding, next, new Set());
      }
      parts = next;
    });
    return parts;
  };

  const fill = (value: unknown, keys: readonly Key[] = [], path?: readonly unknown[]): unknown => {
    let out = value;
    for (const { part, holding } of partsAt(keys, path)) {
      out = visit(out, part, { filling: new Set(), holding, keys, inPlace });
    }
    return out;
  };

  let any: boolean | undefined;
  return {
    get fillsAny() {
      return (any ??= fillsBeneath(top));
    },
    fill,
    missingAt: (missing, rest = [], path) => {
      if (missing.length === 0) return undefined;
      const key = missing[missing.length - 1]!;
      const written = path?.[missing.length - 1];
      // The holder as the validator fills it, read at the member — which it
      // leaves out, whatever the written holder holds there (a choice's absent
      // option reads one that holds it in another).
      const holder = (
        Array.isArray(written) ? [...written] : isContainer(written) ? { ...written } : typeof key === "number" ? [] : {}
      ) as Record<Key, unknown>;
      delete holder[key];
      let node: unknown = (fill(holder, missing.slice(0, -1), path?.slice(0, missing.length - 1)) as Record<Key, unknown>)[key];
      for (const segment of rest) {
        if (holds && node === held) return held;
        if (node === null || typeof node !== "object") return undefined;
        node = (node as Record<Key, unknown>)[segment];
      }
      return node;
    },
  };
}
