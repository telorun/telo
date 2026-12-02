/**
 * Kind ancestry: the `extends` / role edges, parents and descendants, and the
 * effective kind — what a kind means once its `extends` chain is folded.
 * `DefinitionRegistry` delegates to it.
 */
import type { ResourceDefinition } from "@telorun/sdk";
import { frozenSchemaCopy } from "./frozen-kind-schema.js";
import { isCapabilityRole } from "./capability-roster.js";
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
  /** Reverse inheritance index: parent kind → direct child kinds. */
  private readonly extendedBy = new Map<string, string[]>();
  /** Each kind's {@link EffectiveKind}, until a registration. */
  private readonly effectiveKinds = new Map<string, EffectiveKind>();

  constructor(private readonly kinds: DefinitionKindMap) {}

  /** Drops every kind's {@link EffectiveKind}: a registration changed what it is built from. */
  clearEffectiveKinds(): void {
    this.effectiveKinds.clear();
  }

  /** Indexes the edges a definition adds: the role its `capability:` names and the
   *  kind its `extends:` names. */
  indexDefinition(definition: ResourceDefinition, key: string): void {
    // ROLE MEMBERSHIP, not inheritance: a kind playing `Telo.Invocable` is accepted
    // wherever the role's abstract is, and transitively wherever its parent is
    // (`Telo.Executable`). Only a roster role is indexed — `capability:` names
    // nothing else, and a role abstract naming itself adds no edge.
    if (
      typeof definition.capability === "string" &&
      definition.capability !== key &&
      isCapabilityRole(definition.capability)
    ) {
      this.addExtendedBy(definition.capability, key);
    }
    // `extends` — first-class "implements-this-abstract" edge. Alias-form resolution
    // happens in the analyzer before register() is called (analyzer.ts pre-resolves
    // via aliases.resolveKind), so the value here is already the canonical kind string
    // (e.g. "workflow.Backend"). If the analyzer could not resolve the alias (partial
    // context, or the declaring file doesn't import the target's alias), the value
    // stays as the original alias-prefixed form; validateExtends emits EXTENDS_MALFORMED
    // or EXTENDS_UNKNOWN_TARGET depending on the case.
    if (definition.extends) {
      this.addExtendedBy(definition.extends, key);
    }
  }

  /** The keys of every kind extending `key`, to any depth. */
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

  private addExtendedBy(parent: string, child: string): void {
    const children = this.extendedBy.get(parent);
    if (children) {
      if (!children.includes(child)) children.push(child);
    } else {
      this.extendedBy.set(parent, [child]);
    }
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

  /** The kinds a definition is accepted as DIRECTLY — the same two edges
   *  `register` feeds into `extendedBy`, read the other way: the role its
   *  `capability:` names and the kind its `extends:` names. A consumer walking
   *  these by hand would be a second reading of what an edge IS, and the
   *  downward index and the upward walk have to agree about that forever. */
  parentsOf(kind: string): string[] {
    const def = this.kinds.defs.get(kind);
    if (!def) return [];
    const role =
      typeof def.capability === "string" && def.capability !== kind && isCapabilityRole(def.capability)
        ? def.capability
        : undefined;
    return [role, def.extends].filter(
      (parent): parent is string => typeof parent === "string" && parent.length > 0,
    );
  }

  /** Whether every kind this one descends from is registered.
   *
   *  When it is, what the kind implements is FULLY KNOWN: a target it does not
   *  reach is one it genuinely does not implement, so a mismatch is a verdict.
   *  When a hop is missing — an unimported abstract, an alias the declaring file
   *  could not resolve — a mismatch cannot be told from a missing dependency,
   *  which is the partial context every reference check stays lenient in. */
  ancestryResolved(kind: string): boolean {
    const queue = [kind];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      if (!this.kinds.defs.has(current)) return false;
      queue.push(...this.parentsOf(current));
    }
    return true;
  }

  /** Returns all definitions that transitively extend the given abstract kind,
   *  or play the role it names, to any depth (equivalent to instanceof in OOP).
   *  Definitions are included regardless of registration order. */
  getByExtends(abstractKind: string): ResourceDefinition[] {
    const result: ResourceDefinition[] = [];
    const queue = [abstractKind];
    const seen = new Set<string>(queue);
    while (queue.length > 0) {
      const parent = queue.shift()!;
      const children = this.extendedBy.get(parent);
      if (!children) continue;
      for (const child of children) {
        // A kind reached by two paths (its parent and the role it plays) is one kind.
        if (seen.has(child)) continue;
        seen.add(child);
        const def = this.kinds.defs.get(child);
        if (def) result.push(def);
        queue.push(child);
      }
    }
    return result;
  }
}
