/**
 * Kind ancestry: two relations kept apart, and the one acceptance rule over
 * them. SUBTYPING is the `extends:` chain and nothing else; ROLE is a kind's
 * effective capability, its own or the nearest along `extends:`. Which roles a
 * slot naming a roster entry accepts is the roster's (`rolesUnder`), never an
 * edge here. Also the effective kind — what a kind means once its `extends`
 * chain is folded. `DefinitionRegistry` delegates to it.
 */
import type { ResourceDefinition } from "@telorun/sdk";
import { frozenSchemaCopy } from "./frozen-kind-schema.js";
import { isCapabilityRole, isRosterEntry, rolesUnder } from "./capability-roster.js";
import { authorSchemaChain, effectiveAuthorSchema, effectiveStatusSchema, inheritedCapability, publishedOwnFields, type DefResolver } from "./extends-resolution.js";
import { kindProjectionDeclarer } from "./schema-projection.js";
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
  /** The capability, the kind's own or the nearest along `extends`. */
  readonly capability: string | undefined;
  /** The definition declaring the kind's projection (`x-telo-schema-projection`
   *  or `-from`), nearest along merge-form `extends`; undefined for none. */
  readonly projectionDeclarer: ResourceDefinition | undefined;
}

export class DefinitionAncestry {
  /** Subtype index: parent kind → direct child kinds, `extends:` edges only. */
  private readonly extendedBy = new Map<string, string[]>();
  /** Role → the kinds whose own `capability:` declares it. */
  private readonly declaredBy = new Map<string, string[]>();
  /** Each kind's {@link EffectiveKind}, until a registration. */
  private readonly effectiveKinds = new Map<string, EffectiveKind>();
  /** Each roster entry's role players, until a registration. */
  private readonly players = new Map<string, readonly string[]>();
  /** Each constraint's assignable kinds, until a registration. */
  private readonly assignable = new Map<string, ReadonlySet<string>>();

  constructor(private readonly kinds: DefinitionKindMap) {}

  /** Drops every answer derived from the registered set: a registration changed
   *  what each is built from. */
  clearDerivedAnswers(): void {
    this.effectiveKinds.clear();
    this.players.clear();
    this.assignable.clear();
  }

  /** Indexes what a definition adds: the `extends:` edge to its parent, and the
   *  role its own `capability:` declares. */
  indexDefinition(definition: ResourceDefinition, key: string): void {
    // `extends` arrives canonical: the analyzer resolves the alias before
    // registering (`registerDefinition`). One it could not resolve stays as
    // written and is reported by `validateExtends`.
    if (definition.extends) addEdge(this.extendedBy, definition.extends, key);
    if (typeof definition.capability === "string" && isCapabilityRole(definition.capability)) {
      addEdge(this.declaredBy, definition.capability, key);
    }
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
    const schema = declaresSchema ? effectiveAuthorSchema(def, resolve) : undefined;
    const effective: EffectiveKind = {
      // Frozen as the kind's own schema is.
      schema: schema && frozenSchemaCopy(schema),
      status: effectiveStatusSchema(def, resolve),
      throws: effectiveThrows(def, resolve),
      publishedOwnFields: publishedOwnFields(def, resolve),
      displayMessages: declaredDisplayMessageEntries(def, resolve),
      capability: inheritedCapability(def, resolve),
      projectionDeclarer: kindProjectionDeclarer(def, (k) => this.kinds.defs.get(k)),
    };
    this.effectiveKinds.set(kind, effective);
    return effective;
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

  /** Every registered kind extending `kind`, to any depth — nominal subtyping. */
  subtypes(kind: string): ResourceDefinition[] {
    return this.definitionsOf(this.descendantKeys(kind));
  }

  /** The kinds whose role is among the roles under roster entry `entry`: each
   *  kind declaring one of them, and its subtypes that inherit it. Empty for a
   *  name outside the roster. */
  rolePlayers(entry: string): ResourceDefinition[] {
    return this.definitionsOf(this.rolePlayerKeys(entry));
  }

  private rolePlayerKeys(entry: string): readonly string[] {
    const cached = this.players.get(entry);
    if (cached) return cached;
    const roles = rolesUnder(entry);
    const out = new Set<string>();
    for (const role of roles) {
      for (const declarer of this.declaredBy.get(role) ?? []) {
        for (const kind of [declarer, ...this.descendantKeys(declarer)]) {
          // A subtype restating another role plays that one.
          const capability = inheritedCapability(this.kinds.defs.get(kind), (k) => this.kinds.defs.get(k));
          if (capability !== undefined && roles.includes(capability)) out.add(kind);
        }
      }
    }
    const players = [...out];
    this.players.set(entry, players);
    return players;
  }

  /** Every registered kind assignable to `constraint` ({@link isAssignable}
   *  without the leniency), the constraint itself included when it is concrete. */
  assignableKinds(constraint: string): ResourceDefinition[] {
    return this.definitionsOf(this.assignableKeys(constraint));
  }

  private assignableKeys(constraint: string): ReadonlySet<string> {
    const cached = this.assignable.get(constraint);
    if (cached) return cached;
    let out: Set<string>;
    if (isRosterEntry(constraint)) {
      out = new Set(this.rolePlayerKeys(constraint));
      out.delete(constraint);
    } else {
      out = new Set(this.descendantKeys(constraint));
      const target = this.kinds.defs.get(constraint);
      if (target && target.kind !== "Telo.Abstract") out.add(constraint);
    }
    this.assignable.set(constraint, out);
    return out;
  }

  /**
   * THE acceptance rule: is `candidate` (canonical) accepted where `constraint`
   * (canonical) is required? Every reader asking it reads this.
   *
   * - A roster entry (a role, or `Telo.Executable`): the candidate's role is
   *   among the roles under it, and the candidate is not the entry itself.
   * - An ordinary abstract: the abstract is on the candidate's `extends:` chain;
   *   its own capability plays no part.
   * - A concrete kind: the candidate is it, or it is on the candidate's chain.
   *
   * `isDeclaration` — the candidate is a library's `resources:` stand-in, which
   * satisfies an abstract slot by identity. Lenient where the analysis cannot
   * decide: a constraint or a candidate the registry never saw is accepted, and
   * so is a candidate whose `extends:` chain is unresolved — at a roster entry
   * only while no capability was found on its resolved part, since a declared
   * capability is a verdict even with a missing parent.
   */
  isAssignable(candidate: string, constraint: string, isDeclaration = false): boolean {
    const target = this.kinds.defs.get(constraint);
    if (!target) return true;
    if (candidate === constraint) return target.kind !== "Telo.Abstract" || isDeclaration;
    if (this.assignableKeys(constraint).has(candidate)) return true;
    if (!this.kinds.defs.has(candidate)) return true;
    if (this.ancestryResolved(candidate)) return false;
    return !isRosterEntry(constraint) || this.effectiveKind(candidate)?.capability === undefined;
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
