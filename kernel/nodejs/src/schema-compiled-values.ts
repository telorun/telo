import { getRefIdentity, isCelRecord, isCompiledValue } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import {
  celPlaceholderForSchema,
  composeStoodIn,
  memberSlotSchemas,
  membersSlotOf,
  type ExternalSchemaResolver,
  producedPlaceholder,
  readStandIn,
  resolveRefIn,
  selectUnionBranch,
  type StandIns,
  undeclaredKeySchema,
} from "@telorun/analyzer";

/**
 * Resolve a `$ref` — document-local against `root`, everything else through the
 * schema store when the caller supplies one.
 *
 * Without the store a named shape (`telo:<module>/<Type>`) stops the walk: the
 * node reads as undescribed, so every CEL leaf beneath it collapses to `""` and
 * is then rejected by the very schema that describes it. A kind referencing a
 * shape declared elsewhere is exactly the case, and the failure surfaces as a
 * violation of a value the author never wrote.
 */
function resolveSchemaRef(
  schema: Record<string, unknown>,
  root: Record<string, unknown>,
  external?: ExternalSchemaResolver,
): { schema: Record<string, unknown>; root: Record<string, unknown> } {
  return resolveRefIn(schema as Record<string, any>, root as Record<string, any>, external) as {
    schema: Record<string, unknown>;
    root: Record<string, unknown>;
  };
}

/** Collect property schemas from top-level `properties` and all `oneOf`/`anyOf` sub-schemas. */
function collectSchemaProperties(
  schema: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const props: Record<string, Record<string, unknown>> = {
    ...((schema.properties ?? {}) as Record<string, Record<string, unknown>>),
  };
  for (const sub of (schema.oneOf ?? schema.anyOf ?? []) as Record<string, unknown>[]) {
    if (sub && typeof sub === "object" && sub.properties) {
      for (const [k, v] of Object.entries(
        sub.properties as Record<string, Record<string, unknown>>,
      )) {
        if (!(k in props)) props[k] = v;
      }
    }
  }
  return props;
}

/** True when a ref slot is holding CONFIG rather than a reference.
 *
 *  A slot annotated `x-telo-ref` is normally handed back whole, but the
 *  annotation can sit on a node that is a reference AND a config carrier at
 *  once: `targets:` puts it on the array ITEM so a bare `!ref Foo` is accepted,
 *  while the same item may be a step object (`{ref, when}` /
 *  `{invoke, inputs, when}`) whose `when` is a CEL guard that must be stripped
 *  like any other. Told apart by what the value IS, three ways:
 *
 *  - a reference carries a `kind` — `resolveRefSentinels` rewrites a `!ref` to
 *    `{kind, name, alias?}`, and the only other object a ref slot admits is an
 *    inline definition (`{kind, …config}`);
 *  - a live instance is not a plain object, carries its identity, or exposes a
 *    method (a controller's `create()` may return an object literal — a schema
 *    assertion does). Copying one is what the walk exists to avoid, and its graph is
 *    routinely cyclic;
 *  - what is left came from YAML, where a function cannot appear. */
function isConfigAtRefSlot(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if ((proto !== Object.prototype && proto !== null) || getRefIdentity(value)) return false;
  const obj = value as Record<string, unknown>;
  if ("kind" in obj) return false;
  for (const member of Object.values(obj)) {
    if (typeof member === "function") return false;
  }
  return true;
}

/** Replaces CompiledValue wrappers with schema-appropriate placeholders for schema validation.
 *  Template strings were compiled from YAML at load time; this restores a shape
 *  that AJV can validate without evaluating expressions, with the stand-in
 *  `telo check` substitutes at the same slot.
 *
 *  The walk stops short of anything that is not plain config, mirroring
 *  `buildResolvedProperties`: by the time a resource reaches validation its ref
 *  slots may already hold LIVE resource instances (a template passing the
 *  caller's client down with `client: !cel "self.client"` hands the child the
 *  injected instance, not a ref), and a controller's object graph is
 *  arbitrarily deep and routinely cyclic — walking one overflows the stack
 *  instead of producing a diagnostic, and there is nothing inside it to strip.
 *
 *  `standIns`, when given, receives each stand-in by JSON Pointer, with its
 *  class and identity as the analyzer's one reader gives them — the record
 *  `withoutStandInFindings` judges a failure against. */
export function stripCompiledValues(
  v: unknown,
  schema: Record<string, unknown> = {},
  rootSchema?: Record<string, unknown>,
  external?: ExternalSchemaResolver,
  standIns?: StandIns,
): unknown {
  const root = rootSchema ?? schema;
  // Ancestors on the current path, so a genuine cycle stops while a sub-object
  // that merely appears twice is still stripped both times.
  const ancestors = new Set<object>();

  const walk = (
    value: unknown,
    rawNodeSchema: Record<string, unknown>,
    base: Record<string, unknown>,
    pointer: string,
  ): unknown => {
    // A UNION carries no `type` / `items` / `properties` of its own, so descending
    // through one hands every CEL leaf underneath the schema-unaware `""`
    // placeholder — which the branches then reject, reporting violations against
    // a value the author never wrote (`/success/1 must be integer` for a `!cel`
    // inside a list). Resolving the branch first is what lets the leaves be
    // placed. Shared with the analyzer rather than reimplemented: the static and
    // dispatch halves must choose the same branch, or one reports what the other
    // accepts.
    const entered = resolveSchemaRef(rawNodeSchema, base, external);
    const nodeSchema = selectUnionBranch(
      entered.schema,
      value,
      entered.root as Record<string, any>,
      external,
    ) as Record<string, unknown>;
    const here = resolveSchemaRef(nodeSchema, entered.root, external);
    const resolved = here.schema;
    const nodeRoot = here.root;

    // The analyzer's stand-in and its class, so a value `telo check` accepts is
    // one the kernel accepts: two builders drift (a `minLength` the other
    // ignores). It is given the resolver and the document this node sits in, so
    // a slot whose items or required members name a shape stands in as that
    // shape. A tag whose produced type is a constant of the tag
    // (`!interpolate` is always a string) stands in as THAT type, so
    // `!interpolate` at an integer slot is refused here as it is statically.
    const reading = isCompiledValue(value) || isTaggedSentinel(value) ? readStandIn(value) : undefined;
    if (reading?.kind === "stand-in") {
      standIns?.set(pointer, reading);
      const references = { root: nodeRoot as Record<string, any>, external };
      return reading.class === "produced"
        ? producedPlaceholder(reading.produced, resolved as Record<string, any>, references)
        : celPlaceholderForSchema(resolved as Record<string, any>, references);
    }
    // A slot the schema declares as a reference is never config when it HOLDS a
    // reference: a `{kind, name}` ref or the live instance Phase 5 replaced it
    // with, and the schema declares no shape to validate against either way. A
    // ref slot carrying config beside the ref keeps walking — bailing there left
    // a boot target's `when: !cel` a CompiledValue for AJV to reject as
    // "must be string", which is the whole gated-target form.
    if (resolved["x-telo-ref"] !== undefined && !isConfigAtRefSlot(value)) return value;

    if (Array.isArray(value)) {
      const item = resolveSchemaRef((resolved.items ?? {}) as Record<string, unknown>, nodeRoot, external);
      return walkGuarded(value, () =>
        value.map((element, i) => walk(element, item.schema, item.root, `${pointer}/${i}`)),
      );
    }
    if (value !== null && typeof value === "object") {
      // A class instance (a client, a pool, a stream) carries no CompiledValues
      // and is not described by the schema — copying it is pure risk. Asked of the
      // value DOMAIN, never of the prototype: a branded CEL value (a decoded
      // timestamp, a duration, a uint) is a PLAIN object, and rebuilding one from
      // its entries drops the symbol its brand lives under, so the stripped copy
      // AJV validates would fail the very value type the slot declares.
      // A live resource its controller built as a plain object is not described either.
      if (!isCelRecord(value) || getRefIdentity(value)) return value;

      // An object of a value type's members holding an expression stands in as the
      // value its members build, each expression standing in as its member — the
      // analyzer's own reading (`substituteCelFields`).
      const members = membersSlotOf(resolved);
      const props = members ? memberSlotSchemas(members) : collectSchemaProperties(resolved);
      return walkGuarded(value, () => {
        const out: Record<string, unknown> = {};
        for (const [k, val] of Object.entries(value as Record<string, unknown>)) {
          const child = props[k] ?? undeclaredKeySchema(resolved, k) ?? {};
          out[k] = walk(
            val,
            child,
            members ? child : nodeRoot,
            `${pointer}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`,
          );
        }
        if (members) {
          const stoodIn = new Set(
            Object.entries(value as Record<string, unknown>)
              .filter(([, val]) => (isCompiledValue(val) || isTaggedSentinel(val)) && readStandIn(val)?.kind === "stand-in")
              .map(([k]) => k),
          );
          const built = composeStoodIn(members, out, stoodIn);
          return "value" in built ? built.value : out;
        }
        return out;
      });
    }
    return value;
  };

  /** Runs `fn` with `node` marked as an ancestor; a node already on the path is
   *  a cycle and is returned as-is rather than recursed into. */
  const walkGuarded = (node: object, fn: () => unknown): unknown => {
    if (ancestors.has(node)) return node;
    ancestors.add(node);
    try {
      return fn();
    } finally {
      ancestors.delete(node);
    }
  };

  return walk(v, schema, root, "");
}
