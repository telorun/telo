/**
 * Kind ancestry: the `extends:` chain, and the one acceptance rule over it. A
 * kind is accepted wherever a kind on its chain is named; roles are kinds, so a
 * slot naming a role accepts what extends it like any other. A kind's ROLE is
 * the nearest role along that chain. Also the effective kind — what a kind
 * means once its `extends` chain is folded. `DefinitionRegistry` delegates to it.
 */
import type { ResourceDefinition } from "@telorun/sdk";
import { frozenSchemaCopy } from "./frozen-kind-schema.js";
import { isRole } from "./role-roster.js";
import { authorSchemaChain, effectiveAuthorSchema, effectiveStatusSchema, kindRole, publishedOwnFields, type DefResolver } from "./extends-resolution.js";
import { kindProjectionDeclarer } from "./schema-projection.js";
import { retryableCodes, unretryableCodes } from "./retryable-codes.js";
import { declaredDisplayMessageEntries, effectiveThrows, type DeclaredDisplayMessageEntry, type ThrowsBlock } from "./throws-ceiling.js";
import type { DefinitionKindMap } from "./definition-kind-map.js";
/**
 * Everything a kind means once its `extends` chain is folded, as one answer —
 * the definition itself stays as its author wrote it. Each field is the same
 * object on every read until a registration changes what it is built from.
 */
export interface EffectiveKind {
  /** The author-facing schema: a merge-form child's parent's merged with its
   *  own, a `base:` child's own. Undefined when nothing folded declares one. */
  readonly schema: Record<string, any> | undefined;
  /** The observed state the kind reports, `status:` folded along `extends`. */
  readonly status: Record<string, any> | undefined;
  /** The `throws:` block governing the kind, nearest along `extends`. */
  readonly throws: ThrowsBlock | undefined;
  /** The fields a merge-form delegating child publishes over its parent's reading. */
  readonly publishedOwnFields: readonly string[];
  /** Per code, the display message the nearest declaration gives it. */
  readonly displayMessages: Readonly<Record<string, DeclaredDisplayMessageEntry>>;
  /** The codes after which nothing took effect, so a retry may call again: those
   *  marked `retryable: true` along `extends`, none on a kind that declares no
   *  `repeated` violation. */
  readonly retryableCodes: ReadonlySet<string>;
  /** The codes a repeat of the same call fails with again, so a retry raises them
   *  at once: those marked `retryable: false` along `extends`. */
  readonly unretryableCodes: ReadonlySet<string>;
  /** The role: the nearest role along `extends`, self first; undefined when
   *  the chain reaches none. */
  readonly role: string | undefined;
  /** The definition declaring the kind's projection (`x-telo-schema-projection`
   *  or `-from`), nearest along merge-form `extends`; undefined for none. */
  readonly projectionDeclarer: ResourceDefinition | undefined;
  /** How a shared named shape `schema` references is read. */
  readonly shapes: (id: string) => Record<string, any> | undefined;
}

export class DefinitionAncestry {
  /** Subtype index: parent kind → direct child kinds, `extends:` edges only. */
  private readonly extendedBy = new Map<string, string[]>();
  /** Each kind's {@link EffectiveKind}, until a registration. */
  private readonly effectiveKinds = new Map<string, EffectiveKind>();
  /** Each constraint's assignable kinds, until a registration. */
  private readonly assignable = new Map<string, ReadonlySet<string>>();
  /** Named shape id → the kinds whose own schema root is `$ref` to it. */
  private readonly rootShapeKinds = new Map<string, string[]>();
  /** The shared named shape registered under an id, once registered. */
  private shapeOf: (id: string) => Record<string, any> | undefined = () => undefined;

  constructor(private readonly kinds: DefinitionKindMap) {}

  /** Drops every answer derived from the registered set: a registration changed
   *  what each is built from. */
  clearDerivedAnswers(): void {
    this.effectiveKinds.clear();
    this.assignable.clear();
  }

  /** Indexes what a definition adds: the `extends:` edge to its parent, and the
   *  named shape its schema root is a `$ref` to. */
  indexDefinition(definition: ResourceDefinition, key: string): void {
    // `extends` arrives canonical: the analyzer resolves the alias before
    // registering (`registerDefinition`). One it could not resolve stays as
    // written and is reported by `validateExtends`.
    if (definition.extends) addEdge(this.extendedBy, definition.extends, key);
    const root = rootShapeRef(definition.schema);
    if (root) addEdge(this.rootShapeKinds, root, key);
  }

  /** Where a kind's schema root names a named shape, the shape is read: once
   *  registered, `shapeOf` answers it. */
  readShapesFrom(shapeOf: (id: string) => Record<string, any> | undefined): void {
    this.shapeOf = shapeOf;
  }

  /** The kinds whose effective schema reads the shape `id` — each written with
   *  its root `$ref` to it, and every kind extending one. */
  kindsReadingShape(id: string): string[] {
    const roots = this.rootShapeKinds.get(id) ?? [];
    return [...new Set(roots.flatMap((key) => [key, ...this.descendantKeys(key)]))];
  }

  /** The keys of every kind extending `key`, to any depth — its subtypes. */
  descendantKeys(key: string): string[] {
    const out: string[] = [];
    const queue = [key];
    const seen = new Set(queue);
    while (queue.length > 0) {
      for (const child of this.extendedBy.get(queue.shift()!) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        out.push(child);
        queue.push(child);
      }
    }
    return out;
  }

  /**
   * What the registered kind means along `extends` — the one answer every
   * reader interpreting an instance, or treating the kind as a slot or a
   * target, reads. A reader judging the declaration itself reads the
   * definition as written.
   *
   * Resolved through this registry's own definitions, whose `extends` names the
   * canonical kind. Lazy, so a child registered before its parent sees the
   * inherited half once both are present; the same object until a registration.
   */
  effectiveKind(kind: string): EffectiveKind | undefined {
    const cached = this.effectiveKinds.get(kind);
    if (cached) return cached;
    const def = this.kinds.defs.get(kind);
    if (!def) return undefined;
    const resolve: DefResolver = (k) => this.kinds.defs.get(k);
    const declaresSchema = authorSchemaChain(def, resolve).some((d) => d.schema !== undefined);
    const schema = declaresSchema ? this.withRootShape(effectiveAuthorSchema(def, resolve)) : undefined;
    const effective: EffectiveKind = {
      // Frozen as the kind's own schema is.
      schema: schema && frozenSchemaCopy(schema),
      status: effectiveStatusSchema(def, resolve),
      throws: effectiveThrows(def, resolve),
      publishedOwnFields: publishedOwnFields(def, resolve),
      displayMessages: declaredDisplayMessageEntries(def, resolve),
      retryableCodes: new Set(retryableCodes(def, resolve)),
      unretryableCodes: new Set(unretryableCodes(def, resolve)),
      role: kindRole(def, resolve),
      projectionDeclarer: kindProjectionDeclarer(def, (k) => this.kinds.defs.get(k)),
      shapes: (id) => this.shapeOf(id),
    };
    this.effectiveKinds.set(kind, effective);
    return effective;
  }

  /**
   * A schema whose root is a `$ref` to a named shape, read as the shape written
   * in place — its properties, annotations and rules the kind's own, so a
   * kind's author fields (`kind`, `metadata`) join them and every reader of the
   * kind's schema sees what the shape declares. The root's other keys join it
   * ({@link besideRootShape}). Any other schema as it is.
   */
  private withRootShape(schema: Record<string, any>): Record<string, any> {
    const id = rootShapeRef(schema);
    const shape = id ? this.shapeOf(id) : undefined;
    if (!shape) return schema;
    return besideRootShape(shape, schema);
  }

  /** {@link effectiveKind} for a definition, by the kind it is registered
   *  under. Undefined for one this registry does not hold. */
  effectiveKindOf(definition: ResourceDefinition | undefined): EffectiveKind | undefined {
    if (!definition) return undefined;
    const { name, module: mod } = definition.metadata;
    return this.effectiveKind(mod ? `${mod}.${name}` : name);
  }

  /** The kind's effective author schema ({@link EffectiveKind.schema}). */
  effectiveSchema(kind: string): Record<string, unknown> | undefined {
    return this.effectiveKind(kind)?.schema;
  }

  /** The effective author schema of a definition, by the kind it is registered
   *  under; for one this registry does not hold (a synthesized kind), its own. */
  effectiveSchemaOf(definition: ResourceDefinition | undefined): Record<string, unknown> | undefined {
    if (!definition) return undefined;
    const effective = this.effectiveKindOf(definition);
    return effective ? effective.schema : (definition.schema as Record<string, unknown> | undefined);
  }

  /** Whether every kind on this one's `extends:` chain is registered.
   *
   *  When it is, the kind's place is FULLY KNOWN: a constraint it does not
   *  reach is one it genuinely does not satisfy, so a mismatch is a verdict.
   *  When a hop is missing — an unimported abstract, an alias the declaring file
   *  could not resolve — a mismatch cannot be told from a missing dependency,
   *  which is the partial context every reference check stays lenient in. */
  ancestryResolved(kind: string): boolean {
    const seen = new Set<string>();
    for (let current: string | undefined = kind; current !== undefined && !seen.has(current); ) {
      seen.add(current);
      const def = this.kinds.defs.get(current);
      if (!def) return false;
      current = typeof def.extends === "string" && def.extends.length > 0 ? def.extends : undefined;
    }
    return true;
  }

  /** Where `kind`'s `extends:` chain ends when it is whole — every hop
   *  registered, no cycle — and reaches no role: `KIND_ROLE_MISSING`, the
   *  kind declaring no `extends:` (`kind` itself when it declares none).
   *  Undefined otherwise; a missing hop or a cycle is its own finding, so it is
   *  never this one too. */
  roleMissingEnd(kind: string): string | undefined {
    const seen = new Set<string>();
    for (let current = kind; ; ) {
      if (seen.has(current)) return undefined;
      seen.add(current);
      const def = this.kinds.defs.get(current);
      if (!def || isRole(current)) return undefined;
      if (typeof def.extends !== "string" || def.extends.length === 0) return current;
      current = def.extends;
    }
  }

  /** Every registered kind extending `kind`, to any depth — nominal subtyping. */
  subtypes(kind: string): ResourceDefinition[] {
    return this.definitionsOf(this.descendantKeys(kind));
  }

  /** Every registered kind assignable to `constraint` ({@link isAssignable}
   *  without the leniency), the constraint itself included when it is concrete. */
  assignableKinds(constraint: string): ResourceDefinition[] {
    return this.definitionsOf(this.assignableKeys(constraint));
  }

  private assignableKeys(constraint: string): ReadonlySet<string> {
    const cached = this.assignable.get(constraint);
    if (cached) return cached;
    const out = new Set(this.descendantKeys(constraint));
    const target = this.kinds.defs.get(constraint);
    if (target && target.kind !== "Telo.Abstract") out.add(constraint);
    this.assignable.set(constraint, out);
    return out;
  }

  /**
   * THE acceptance rule: is `candidate` (canonical) accepted where `constraint`
   * (canonical) is required? Every reader asking it reads this.
   *
   * The constraint is on the candidate's `extends:` chain, or the candidate is
   * the constraint itself and that is concrete. Roles are kinds on the chain
   * like any other.
   *
   * `isDeclaration` — the candidate is a library's `resources:` stand-in, which
   * satisfies an abstract slot by identity. Lenient where the analysis cannot
   * decide: a constraint or a candidate the registry never saw is accepted, and
   * so is a candidate whose `extends:` chain is unresolved.
   */
  isAssignable(candidate: string, constraint: string, isDeclaration = false): boolean {
    const target = this.kinds.defs.get(constraint);
    if (!target) return true;
    if (candidate === constraint) return target.kind !== "Telo.Abstract" || isDeclaration;
    if (this.assignableKeys(constraint).has(candidate)) return true;
    if (!this.kinds.defs.has(candidate)) return true;
    return !this.ancestryResolved(candidate);
  }

  private definitionsOf(keys: Iterable<string>): ResourceDefinition[] {
    const out: ResourceDefinition[] = [];
    for (const key of keys) {
      const def = this.kinds.defs.get(key);
      if (def) out.push(def);
    }
    return out;
  }
}

function addEdge(index: Map<string, string[]>, from: string, to: string): void {
  const entries = index.get(from);
  if (entries) {
    if (!entries.includes(to)) entries.push(to);
  } else {
    index.set(from, [to]);
  }
}

/** `shape` with the keys `schema` writes beside its root `$ref` to it: both
 *  sides' fields, definitions, required names and compositions hold, and where
 *  both write one field, or any other key, `schema` wins. */
function besideRootShape(shape: Record<string, any>, schema: Record<string, any>): Record<string, any> {
  const folded: Record<string, any> = { ...shape };
  delete folded.$id;
  delete folded.$schema;
  for (const [key, own] of Object.entries(schema)) {
    if (key === "$ref") continue;
    const inherited = folded[key];
    if (inherited === undefined) folded[key] = own;
    else if (key === "properties" || key === "$defs" || key === "definitions") folded[key] = { ...inherited, ...own };
    else if (key === "required") folded[key] = [...new Set([...inherited, ...own])];
    else if (key === "allOf") folded[key] = [...inherited, ...own];
    else folded[key] = own;
  }
  // A union keeps one set of arms, so the shape's own joins as a branch.
  const unions = ["anyOf", "oneOf"].filter((key) => shape[key] !== undefined && schema[key] !== undefined);
  if (unions.length > 0) folded.allOf = [...(folded.allOf ?? []), ...unions.map((key) => ({ [key]: shape[key] }))];
  return folded;
}

/** The named shape a schema's root is a `$ref` to, written canonical
 *  (`telo:<Module>/<Type>`), or undefined. */
function rootShapeRef(schema: unknown): string | undefined {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return undefined;
  const ref = (schema as { $ref?: unknown }).$ref;
  return typeof ref === "string" && ref.startsWith("telo:") && !ref.includes("#") ? ref : undefined;
}
