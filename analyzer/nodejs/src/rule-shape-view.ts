/**
 * **A JSON Schema as a rule reads it**: a node written as a reference keeps its
 * `$ref`, and the keywords of the shape it names stand beside it, a keyword
 * written beside the reference winning — so a rule reading a property's `type`
 * reads it whether the property is written in place or names a shape.
 *
 * A view holds one node's own keywords. A schema beneath it is viewed when a
 * condition reads it, and a node read twice is one view, so a shape is never
 * copied, what is followed grows with what is read, and a shape leading back to
 * itself is a view leading back to itself. A reference that names nothing, or
 * leads only to itself, adds no keyword.
 *
 * Nothing that takes a value whole may walk a view: it stands for the node as
 * written ({@link writtenSchemaOf}), which is what an equality, the search for
 * values known only at creation, and a value handed on whole read.
 *
 * Browser-safe: no Node built-ins.
 */
import { celMapFromEntries, celSome, isCelMap, isCelOptional, isCelRecord, type CelValue } from "@telorun/cel";
import { plainSchemaNode, plainSchemaOf, plainSchemaOfValue } from "@telorun/sdk";
import { isTaggedSentinel, namespaceDispatchOf, type ModuleCallDispatch } from "@telorun/templating";
import { carryDeclarationMarks, isBoundDeclaration } from "./rule-binding-marks.js";
import { carryKindTest } from "./rule-kinds.js";
import type { DeclarationTyping } from "./rule-failing-read.js";
import { resolveSchemaReference } from "./schema-reference.js";
import { pointerSegments } from "./text-slot.js";
import { schemaChildren } from "./value-schema-slot.js";

type Schema = Record<string, any>;

/** Where a node is written: the document its local references resolve in, and
 *  the module whose names its other references are read in. */
interface Place {
  readonly document: Schema;
  readonly module: string | undefined;
}

interface ViewOrigin {
  readonly node: Schema;
  readonly place: Place;
  readonly views: RuleShapeViews;
  readonly plain: boolean;
}

const origins = new WeakMap<object, ViewOrigin>();

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** The schema node `value` is a view of, as written — its plain form for a view
 *  of one — or `value` itself for anything else. */
export function writtenSchemaOf(value: unknown): unknown {
  const origin = isObject(value) ? origins.get(value) : undefined;
  return origin ? (origin.plain ? plainSchemaOf(origin.node) : origin.node) : value;
}

/** `value` with every view in it as written, by identity where it holds none. */
export function writtenValueOf(value: unknown): unknown {
  return mapped(value, writtenSchemaOf);
}

/** What the catalog's `plainSchema` answers, a view's as a view: each node
 *  beneath it is put in its plain form when it is read. */
export function plainSchemaOver(value: unknown): unknown {
  const origin = isObject(value) ? origins.get(value) : undefined;
  return origin ? origin.views.view(origin.node, origin.place, true) : plainSchemaOfValue(writtenValueOf(value));
}

/** A view crossing to a module function: what carries a call's arguments over
 *  walks each one whole, and leaves an instance as it is. */
class HeldView {
  constructor(readonly view: object) {}
}

/** `value` with `replace` asked of each value in it, by identity where none moved. */
function mapped(value: unknown, replace: (value: unknown) => unknown): unknown {
  const own = replace(value);
  if (own !== value || own instanceof HeldView) return own;
  if (Array.isArray(value)) {
    const items = value.map((item) => mapped(item, replace));
    return items.some((item, i) => !Object.is(item, value[i])) ? items : value;
  }
  if (isCelOptional(value)) {
    if (!value.present) return value;
    const held = mapped(value.held, replace);
    return Object.is(held, value.held) ? value : celSome(held as CelValue);
  }
  if (isCelMap(value)) {
    let moved = false;
    const entries = [...value.entries.values()].flatMap((entry) => {
      const held = mapped(entry.value, replace);
      moved ||= !Object.is(held, entry.value);
      return [entry.key, held as CelValue];
    });
    return moved ? celMapFromEntries(entries) : value;
  }
  if (!isCelRecord(value)) return value;
  let copy: Record<string, unknown> | undefined;
  for (const [key, held] of Object.entries(value)) {
    const read = mapped(held, replace);
    if (!Object.is(read, held)) (copy ??= { ...value })[key] = read;
  }
  return copy ?? value;
}

/** The dispatch of a rule's module calls, each argument's views carried over
 *  whole; {@link receivedValue} is what the function reads of one. */
export function dispatchOverViews(table: ModuleCallDispatch | undefined): ReturnType<typeof namespaceDispatchOf> {
  const dispatch = namespaceDispatchOf(table);
  if (!dispatch) return undefined;
  const hold = (value: unknown) => (isObject(value) && origins.has(value) ? new HeldView(value) : value);
  return (namespace, name) => {
    const bound = dispatch(namespace, name);
    return bound && ((args, context) => bound(args.map((arg) => mapped(arg, hold)) as never, context));
  };
}

/** An argument of a call {@link dispatchOverViews} dispatched. */
export const receivedValue = (value: unknown): unknown => mapped(value, (held) => (held instanceof HeldView ? held.view : held));

/** The pointers of a rule, joined where they share a way. */
interface Reached {
  readonly below: Map<string, Reached>;
  ends: boolean;
}

export class RuleShapeViews {
  private readonly made = new WeakMap<object, Map<Schema, { view?: Schema; plain?: Schema }>>();

  constructor(private readonly typing: Pick<DeclarationTyping, "shapeOf" | "isType">) {}

  /** The schema document `schema`, written in `module`. */
  document(schema: Schema, module: string | undefined): Schema {
    return this.view(schema, { document: schema, module }, false);
  }

  /** A declaration a rule bound with its schema read so, where it declares one;
   *  `module` is the one that wrote it. */
  private declaration(value: Record<string, unknown>, module: string | undefined): Record<string, unknown> {
    const { schema } = value;
    if (!isObject(schema) || typeof value.kind !== "string" || !this.typing.isType(value.kind)) return value;
    const copy = { ...value, schema: this.document(schema, module) };
    carryDeclarationMarks(value, copy);
    carryKindTest(value, copy);
    return copy;
  }

  /** `bound`, a resource with the declarations `pointers` name in place of its
   *  references, with the schema of each one declaring a shape read so. */
  along(bound: Record<string, unknown>, pointers: readonly string[]): Record<string, unknown> {
    const root: Reached = { below: new Map(), ends: false };
    for (const pointer of pointers) {
      let at = root;
      for (const segment of pointerSegments(pointer) ?? []) {
        let next = at.below.get(segment);
        if (!next) at.below.set(segment, (next = { below: new Map(), ends: false }));
        at = next;
      }
      at.ends = true;
    }
    return this.reached(bound, [root], moduleOf(bound, undefined), 0) as Record<string, unknown>;
  }

  /** `beyond`: how far past the end of a pointer the value stands. A slot's
   *  declaration is at its end, a collection's one below, and one an entry holds
   *  two. */
  private reached(value: unknown, at: readonly Reached[], module: string | undefined, beyond: number): unknown {
    if (!value || typeof value !== "object" || isTaggedSentinel(value)) return value;
    const ends = at.some((each) => each.ends);
    if (at.length === 0 && beyond > 2) return value;
    const within = moduleOf(value, module);
    let out = value as Record<string, unknown>;
    if ((ends || beyond > 0) && !Array.isArray(value)) {
      out = this.declaration(out, within);
      // What a declaration holds is reached only by a pointer going on into it.
      if ((out !== value || isBoundDeclaration(value)) && at.every((each) => each.below.size === 0)) return out;
    }
    let copy: Record<string, unknown> | unknown[] | undefined;
    for (const key of Object.keys(value)) {
      const below = at.flatMap((each) => [each.below.get(key), each.below.get("*")].filter((next): next is Reached => next !== undefined));
      if (below.length === 0 && !ends && beyond === 0) continue;
      const held = (value as Record<string, unknown>)[key];
      const read = this.reached(held, below, within, ends ? 1 : beyond > 0 ? beyond + 1 : 0);
      if (read === held) continue;
      copy ??= Array.isArray(value) ? [...value] : { ...out };
      (copy as Record<string, unknown>)[key] = read;
    }
    if (!copy) return out;
    if (!Array.isArray(value)) {
      carryDeclarationMarks(value, copy);
      carryKindTest(value, copy);
    }
    return copy;
  }

  /** One node, read in `place`. */
  view(node: Schema, place: Place, plain: boolean): Schema {
    if (!isCelRecord(node) || isTaggedSentinel(node)) return node;
    let byDocument = this.made.get(node);
    if (!byDocument) this.made.set(node, (byDocument = new Map()));
    let made = byDocument.get(place.document);
    if (!made) byDocument.set(place.document, (made = {}));
    const known = plain ? made.plain : made.view;
    if (known) return known;

    const { keywords, placeOf } = this.followed(node, place);
    const own = plain ? plainSchemaNode(keywords, (child) => child) : keywords;
    const out: Schema = {};
    const beneath = new Map<string, ReturnType<typeof schemaChildren>>();
    for (const child of schemaChildren(own)) {
      const known = beneath.get(child.keyword);
      if (known) known.push(child);
      else beneath.set(child.keyword, [child]);
    }
    for (const [keyword, value] of Object.entries(own)) {
      const children = beneath.get(keyword);
      const within = value === keywords[keyword] ? placeOf.get(keyword) : undefined;
      if (!children || !within) {
        out[keyword] = value;
        continue;
      }
      lazily(out, keyword, () => {
        if (children.length === 1 && children[0]!.at === undefined) return this.view(children[0]!.schema, within, plain);
        const held = (Array.isArray(value) ? [...value] : { ...value }) as Record<string | number, unknown>;
        for (const { at, schema } of children) {
          if (Array.isArray(value)) held[at!] = this.view(schema, within, plain);
          else lazily(held as Record<string, unknown>, String(at), () => this.view(schema, within, plain));
        }
        return held;
      });
    }
    origins.set(out, { node, place, views: this, plain });
    if (plain) made.plain = out;
    else made.view = out;
    return out;
  }

  /** A node's keywords and those of every node its reference leads to, the
   *  nearest written winning, each with where it is written. */
  private followed(node: Schema, place: Place): { keywords: Schema; placeOf: ReadonlyMap<string, Place> } {
    if (typeof node.$ref !== "string") return { keywords: node, placeOf: new Map(Object.keys(node).map((key) => [key, place])) };
    const keywords: Schema = {};
    const placeOf = new Map<string, Place>();
    const seen = new Set<Schema>();
    let at: { node: Schema; place: Place } | undefined = { node, place };
    while (at && !seen.has(at.node)) {
      seen.add(at.node);
      for (const [key, value] of Object.entries(at.node)) {
        if (Object.hasOwn(keywords, key)) continue;
        keywords[key] = value;
        placeOf.set(key, at.place);
      }
      at = typeof at.node.$ref === "string" ? this.named(at.node.$ref, at.place) : undefined;
    }
    return { keywords, placeOf };
  }

  /** The node a reference written in `place` names. */
  private named(ref: string, place: Place): { node: Schema; place: Place } | undefined {
    let { module } = place;
    const target = resolveSchemaReference(ref, place.document, (id) => {
      const shape = this.typing.shapeOf(id, place.module);
      if (shape) module = shape.module;
      return shape?.schema;
    });
    return target && { node: target.node, place: target.document === place.document ? place : { document: target.document, module } };
  }
}

/** The module a declaration was written in, else the one holding it. */
function moduleOf(value: unknown, holder: string | undefined): string | undefined {
  const module = isObject(value) && isObject(value.metadata) ? value.metadata.module : undefined;
  return typeof module === "string" ? module : holder;
}

/** The module that wrote what stands at the end of `segments` in `view`. */
export function writingModuleAt(view: Record<string, unknown>, segments: readonly string[]): string | undefined {
  let module = moduleOf(view, undefined);
  let at: unknown = view;
  for (const segment of segments) {
    at = at && typeof at === "object" ? (at as Record<string, unknown>)[segment] : undefined;
    module = moduleOf(at, module);
  }
  return module;
}

/** A member of `holder` computed once, when it is first read. */
function lazily(holder: Record<string, unknown>, key: string, read: () => unknown): void {
  let settled: { readonly value: unknown } | undefined;
  Object.defineProperty(holder, key, {
    enumerable: true,
    configurable: true,
    get: () => (settled ??= { value: read() }).value,
  });
}
