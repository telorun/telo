/**
 * The kernel half of execution zones — `kernel/specs/execution-zones.md`.
 *
 * Everything a `ResourceContext` needs to open a zone declared by one of its
 * own slots, and to assert it is inside one: annotation resolution in the
 * kind's *declaring* scope, correlation-pointer resolution over the resource's
 * own (Phase-5-injected) manifest by the one reference crossing, kind matching by
 * the analyzer's one acceptance rule, and the
 * ambient-stack search.
 *
 * It lives beside `resource-handle.ts` rather than inside `resource-context.ts`
 * because it is a subsystem with its own state, not a few accessors: the
 * context delegates and keeps its own file about the resource lifecycle.
 *
 * **A zone is keyed on a list.** A providing slot's key pointer names one
 * instance; the kind of each instance a zone is keyed on may enlist more
 * (`x-telo-zone-enlists`), each pointer walked from that instance by the same
 * crossing, breadth-first, a visited set ending a cycle. A requirement or
 * `zonesFor` matches when its instance is any of them.
 *
 * **Resolution is memoized per annotated field.** Everything a match needs —
 * the resolved zone kind, the accepted-kind set, and the correlation handle —
 * is a function of `(kind, field)` and the injected manifest, all fixed once
 * `create()` has returned. A statement resolves them on *every* dispatch
 * otherwise, and this sits on the SQL hot path.
 */
import {
  InvokeError,
  RuntimeError,
  UNCANCELLABLE_CONTEXT,
  deriveContext,
  sameResource,
  type InvokeContext,
  type ResourceDefinition,
  type ResourceHandle,
  type ResourceInstance,
  type ResourceManifest,
  type OpenZoneAttributes,
  type ZoneAttributes,
  type ZoneEntry,
} from "@telorun/sdk";
import {
  atomicRequirements,
  printKind,
  readProvidesZone,
  readRequiresZone,
  readZoneEnlists,
  type EffectiveKind,
  type KindSpelling,
  type RequiresZoneSlot,
} from "@telorun/analyzer";
import { attemptInZone } from "./attempt-dispatch.js";
import { ambientInvokeContext, runWithAmbientContext } from "./evaluation-context.js";
import { crossReferences, crossedInstance, type WrittenScope } from "./reference-crossing.js";
import { handleOfInstance } from "./resource-handle.js";

/** What the owning context supplies. Structural, so `ResourceContext` stays the
 *  only thing that knows how any of it is reached. */
export interface ZoneHost {
  /** This resource's `metadata.name`, for diagnostics. */
  readonly resourceName: string;
  /** Canonical `<module>.<Kind>` of this resource's kind. */
  readonly resolvedKind: string;
  /** This resource's own handle — a zone's `provider`. */
  readonly self: ResourceHandle;
  /** The resource's manifest — the SAME object Phase-5 injection mutates, so a
   *  correlation pointer read at invoke time sees live instances in ref slots. */
  readonly manifest: Record<string, unknown>;
  /** The definition registered for a kind, resolved globally. */
  resolveDefinition(kind: string): ResourceDefinition | undefined;
  /** What a registered kind means along `extends`, resolved globally. */
  effectiveKind(kind: string): EffectiveKind | undefined;
  /** Whether canonical `candidate` is accepted where canonical `constraint` is
   *  required — the analyzer's one acceptance rule. */
  isAssignable(candidate: string, constraint: string): boolean;
  /** The context the resource's own references are resolved in — its owning
   *  context, the scope its declaration was written in. */
  readonly scope: WrittenScope;
  /** A declaration as a read across a reference sees it. */
  readDeclaration(declaration: ResourceManifest): ResourceManifest;
  /** Told of the declaration of each instance a key, once resolved, is kept as. */
  keyedOn(instance: ResourceInstance): void;
  /** The module the resource is declared in, which spells the kinds its messages name. */
  readonly kindScope: KindSpelling | undefined;
}

/** Everything a requirement match needs, resolved once per annotated field. */
interface ResolvedRequirement {
  requirement: RequiresZoneSlot;
  /** Canonical kind the requirement names; absent for a kindless one. */
  requiredKind?: string;
  /** Does an open zone's kind satisfy this requirement — is it the required
   *  kind, or one assignable to it? Kindless,
   *  does the zone its kind provides declare every listed attribute? Memoized
   *  per entry kind. */
  accepts: (entryKind: string) => boolean;
  /** The instance the key pointers resolved to; absent = uncorrelated. */
  keyHandle?: ResourceHandle;
}

export class ZoneContext {
  readonly #host: ZoneHost;
  /** Field → resolved requirement. See the file docstring. */
  readonly #requirements = new Map<string, ResolvedRequirement>();
  /** The requirement at the kind's schema root, resolved once. */
  #rootRequirement: ResolvedRequirement | undefined;
  /** The fields of the kind whose requirement only an `atomic` zone satisfies,
   *  the schema root's being undefined. */
  #atomicFields: readonly (string | undefined)[] | undefined;
  /** Slot → the handles a zone that slot provides is keyed on, in order, and what
   *  the zone declares. */
  readonly #providers = new Map<string, { readonly keys: readonly ResourceHandle[]; readonly attributes: ZoneAttributes }>();
  /** Providing kind → what the zone it provides declares about its contents.
   *  Keyed by kind rather than by slot because the question a caller asks is
   *  about an OPEN zone, which is reached by its entry's kind. */
  readonly #attributes = new Map<string, ZoneAttributes>();

  constructor(host: ZoneHost) {
    this.#host = host;
  }

  async withZone<T>(
    slot: string,
    fn: (ctx: InvokeContext, entry: ZoneEntry) => Promise<T>,
    base?: InvokeContext,
  ): Promise<T> {
    const { keys, attributes } = this.resolveProvider(slot);
    // Every field derived: kind = the declaring kind, provider = this resource,
    // keys = the annotation's pointer over this resource's own manifest, then
    // what each key's kind enlists — which is the runtime half of why a schema
    // cannot claim another module's zone.
    const entry: ZoneEntry = Object.freeze({
      kind: this.#host.resolvedKind,
      provider: this.#host.self,
      ...(keys.length > 0 ? { keys } : {}),
    });
    const from = base ?? ambientInvokeContext() ?? UNCANCELLABLE_CONTEXT;
    const derived = deriveContext(from, {
      zones: [...(from.zones ?? []), entry],
      ...(from.attempt ? { attempt: attemptInZone(from.attempt, entry, attributes) } : {}),
    });
    return runWithAmbientContext(derived, () => fn(derived, entry));
  }

  /** `field` undefined is the requirement at the kind's schema root. */
  requireZone(field: string | undefined, ctx?: InvokeContext): ZoneEntry {
    const resolved = this.resolveRequirement(field);
    const entry = this.match(resolved, ctx);
    if (entry) return entry;
    const scope = this.#host.kindScope;
    const where = resolved.keyHandle
      ? ` on ${printKind(resolved.keyHandle.ref.kind, scope)} '${resolved.keyHandle.ref.name}'`
      : "";
    const reason = resolved.requirement.reason ? `: ${resolved.requirement.reason}` : "";
    const wanted = resolved.requiredKind
      ? `${printKind(resolved.requiredKind, scope)} zone`
      : `zone declaring ${resolved.requirement.attributes.join(", ")}`;
    const written = typeof this.#host.manifest.kind === "string" ? this.#host.manifest.kind : undefined;
    throw new InvokeError(
      "ERR_ZONE_REQUIRED",
      `${printKind(this.#host.resolvedKind, scope, written)} '${this.#host.resourceName}': no ${wanted} open${where}${reason}`,
    );
  }

  findZone(field: string | undefined, ctx?: InvokeContext): ZoneEntry | undefined {
    return this.match(this.resolveRequirement(field), ctx);
  }

  /** The outermost open zone a requirement only an `atomic` zone satisfies is met
   *  by, or no answer for a resource with none. A keyed one is met by every zone
   *  keyed alike, so the outermost settles what is written on its instance. */
  guardRecordedIn(ctx: InvokeContext): { readonly zone?: ZoneEntry } | undefined {
    this.#atomicFields ??= atomicRequirements(this.rootSchema() ?? {}, (kind) => this.#host.effectiveKind(kind)?.schema).map(({ field }) => field);
    const requirements = this.#atomicFields
      .filter((field) => field === undefined || (this.#host.manifest[field] ?? undefined) !== undefined)
      .map((field) => this.resolveRequirement(field));
    if (requirements.length === 0) return undefined;
    const zone = ctx.zones?.find(
      (entry) =>
        this.attributesOfKind(entry.kind).atomic !== undefined &&
        requirements.some(({ keyHandle, accepts }) => (keyHandle ? keyedOn(entry, keyHandle) : accepts(entry.kind))),
    );
    return zone ? { zone } : {};
  }

  zonesFor(instance: ResourceInstance, ctx?: InvokeContext): readonly ZoneEntry[] {
    const zones = (ctx ?? ambientInvokeContext())?.zones;
    if (!zones || zones.length === 0) return [];
    const handle = handleOfInstance(instance as object);
    if (!handle) return [];
    const out: ZoneEntry[] = [];
    for (let i = zones.length - 1; i >= 0; i--) {
      const entry = zones[i]!;
      if (keyedOn(entry, handle)) out.push(entry);
    }
    return out;
  }

  zoneAttributes(ctx?: InvokeContext): readonly OpenZoneAttributes[] {
    const zones = (ctx ?? ambientInvokeContext())?.zones;
    if (!zones || zones.length === 0) return [];
    const out: OpenZoneAttributes[] = [];
    // Innermost first, matching `match` and `zonesFor` — a nested zone's
    // constraint is the one a controller meets first.
    for (let i = zones.length - 1; i >= 0; i--) {
      const entry = zones[i]!;
      out.push({ kind: entry.kind, attributes: this.attributesOfKind(entry.kind), entry });
    }
    return out;
  }

  /**
   * What the zone a kind provides declares, read off that kind's own schema.
   *
   * NOT off the entry: a `ZoneEntry` is identities only precisely so it stays
   * ABI-serializable and no module can read another's private state off the
   * stack, and an attributes field on it would trade that away for every zone.
   * The kernel is the one place the declaring kind's schema is already
   * reachable, so it resolves and hands the values over — branching on no name,
   * exactly as `readRefSlot` returns `use` without acting on it.
   *
   * Memoized per kind: this sits behind every dispatch a durable step engine
   * makes, and the answer is fixed once definitions are registered.
   */
  private attributesOfKind(kind: string): ZoneAttributes {
    const cached = this.#attributes.get(kind);
    if (cached) return cached;
    const def = this.#host.resolveDefinition(kind);
    // A kind that does not resolve is NOT cached: definitions are registered
    // during init and this is called at dispatch, so an unresolved lookup is a
    // transient state — caching the empty answer would make it permanent, and a
    // zone would silently declare nothing for the life of the process.
    if (!def) return {};
    // Resolved along `extends`, so a child that inherits its parent's
    // zone-providing slot reports the attributes that slot declares. Reading the
    // own schema alone would have a child's zone silently constrain nothing.
    const properties = (this.#host.effectiveKind(kind)?.schema as
      | { properties?: Record<string, unknown> }
      | undefined)?.properties;
    const merged: Record<string, string> = {};
    for (const slotSchema of Object.values(properties ?? {})) {
      // Every providing slot of one kind provides that same kind's zone — the
      // annotation never names a zone — so their attributes describe one region
      // and merge. First declaration wins, so the reading is stable rather than
      // dependent on property order.
      for (const [name, reason] of Object.entries(
        readProvidesZone(slotSchema as Record<string, any>)?.attributes ?? {},
      )) {
        if (!(name in merged) && typeof reason === "string") merged[name] = reason;
      }
    }
    const attributes = merged as ZoneAttributes;
    this.#attributes.set(kind, attributes);
    return attributes;
  }

  // ── resolution ────────────────────────────────────────────────────────────

  private resolveProvider(slot: string): { readonly keys: readonly ResourceHandle[]; readonly attributes: ZoneAttributes } {
    const cached = this.#providers.get(slot);
    if (cached) return cached;
    const provides = readProvidesZone(this.slotSchema(slot));
    if (!provides) {
      throw new RuntimeError(
        "ERR_ZONE_ANNOTATION_MISSING",
        `[${this.#host.resourceName}] withZone('${slot}'): schema.properties.${slot} of ` +
          `${this.#host.resolvedKind} carries no x-telo-provides-zone — the controller and its ` +
          `schema disagree`,
      );
    }
    const key = provides.key ? this.resolveCorrelationInstance([provides.key]) : undefined;
    const provider = { keys: key ? Object.freeze(this.enlisted(key)) : [], attributes: provides.attributes };
    this.#providers.set(slot, provider);
    return provider;
  }

  /**
   * The handles a zone keyed on `key` is keyed on: `key`'s, then breadth-first
   * each instance an `x-telo-zone-enlists` pointer of a keyed instance's kind
   * reaches, walked from that instance by the one crossing. An instance reached
   * twice is walked once, so a cycle ends.
   */
  private enlisted(key: ResourceInstance): ResourceHandle[] {
    const host = this.#host;
    const handles: ResourceHandle[] = [];
    const queue: ResourceInstance[] = [];
    const seen = new Set<string>();
    const add = (instance: ResourceInstance): void => {
      const handle = handleOfInstance(instance as object);
      if (!handle || seen.has(handle.id)) return;
      seen.add(handle.id);
      host.keyedOn(instance);
      handles.push(handle);
      queue.push(instance);
    };
    add(key);
    for (let i = 0; i < queue.length; i++) {
      const instance = queue[i]!;
      const kind = handles[i]!.ref.kind;
      for (const pointer of readZoneEnlists(host.effectiveKind(kind)?.schema as Record<string, any> | undefined)) {
        const keys = pointerKeys(pointer);
        if (!keys) continue;
        const crossed = crossReferences(instance, keys, host.scope, host.readDeclaration);
        const next = crossed ? crossedInstance(crossed, host.scope) : undefined;
        if (next) add(next);
      }
    }
    return handles;
  }

  private resolveRequirement(field: string | undefined): ResolvedRequirement {
    const cached = field === undefined ? this.#rootRequirement : this.#requirements.get(field);
    if (cached) return cached;
    const requirement = readRequiresZone(
      field === undefined ? this.rootSchema() : this.slotSchema(field),
    );
    if (!requirement) {
      const site =
        field === undefined
          ? `requireZone(): the schema root of ${this.#host.resolvedKind}`
          : `requireZone('${field}'): schema.properties.${field} of ${this.#host.resolvedKind}`;
      throw new RuntimeError(
        "ERR_ZONE_ANNOTATION_MISSING",
        `[${this.#host.resourceName}] ${site} carries no x-telo-requires-zone — the controller ` +
          `and its schema disagree`,
      );
    }
    const requiredKind = requirement.zone !== undefined ? this.resolveZoneKind(requirement.zone) : undefined;
    const resolved: ResolvedRequirement = {
      requirement,
      ...(requiredKind !== undefined ? { requiredKind } : {}),
      accepts:
        requiredKind !== undefined
          ? this.acceptancePredicate(requiredKind)
          : this.attributePredicate(requirement.attributes),
      // When no pointer resolves, the requirement discharges uncorrelated — any
      // zone of the right type. Inventing a correlation the manifest does not
      // state would manufacture failures from a guess.
      keyHandle:
        requirement.key.length > 0 ? this.resolveCorrelationHandle(requirement.key) : undefined,
    };
    if (field === undefined) this.#rootRequirement = resolved;
    else this.#requirements.set(field, resolved);
    return resolved;
  }

  /** Innermost first — the order a nested zone must win in. */
  private match(resolved: ResolvedRequirement, ctx?: InvokeContext): ZoneEntry | undefined {
    const zones = (ctx ?? ambientInvokeContext())?.zones ?? [];
    for (let i = zones.length - 1; i >= 0; i--) {
      const entry = zones[i]!;
      if (!resolved.accepts(entry.kind)) continue;
      if (resolved.keyHandle && !keyedOn(entry, resolved.keyHandle)) continue;
      return entry;
    }
    return undefined;
  }

  /** The schema node for one of this kind's top-level fields, inherited ones
   *  included — the site the zone annotations live on. */
  private slotSchema(field: string): Record<string, any> | undefined {
    return (this.effectiveSchema() as { properties?: Record<string, Record<string, any>> } | undefined)
      ?.properties?.[field];
  }

  /** The kind's schema root — where an unconditional requirement lives. */
  private rootSchema(): Record<string, any> | undefined {
    return this.effectiveSchema();
  }

  private effectiveSchema(): Record<string, any> | undefined {
    this.ownDefinition();
    return this.#host.effectiveKind(this.#host.resolvedKind)?.schema as Record<string, any> | undefined;
  }

  private ownDefinition(): ResourceDefinition {
    const def = this.#host.resolveDefinition(this.#host.resolvedKind);
    if (!def) {
      throw new RuntimeError(
        "ERR_ZONE_ANNOTATION_MISSING",
        `[${this.#host.resourceName}] no registered definition for kind '${this.#host.resolvedKind}'`,
      );
    }
    return def;
  }

  /** The annotation's zone kind as the registered definition it names. The
   *  schema is the registry's copy, which holds the kind canonical in the
   *  module that WROTE the annotation — an ancestor's, for an inherited slot. */
  private resolveZoneKind(zone: string): string {
    const def = this.#host.resolveDefinition(zone);
    if (!def) {
      throw new RuntimeError(
        "ERR_ZONE_UNRESOLVED",
        `[${this.#host.resourceName}] x-telo-requires-zone names '${zone}', which resolves to no ` +
          `registered kind`,
      );
    }
    return `${def.metadata.module}.${def.metadata.name}`;
  }

  /**
   * Acceptance for one requirement: the required kind, or any kind the
   * analyzer's one acceptance rule finds assignable to it (`isAssignable`) — a
   * kind by its `extends:` chain — so `telo check` and the
   * kernel accept the same entry kinds. Cached per entry kind, so a repeated
   * dispatch through the same shape costs one map lookup.
   */
  private acceptancePredicate(requiredKind: string): (entryKind: string) => boolean {
    const verdicts = new Map<string, boolean>([[requiredKind, true]]);
    return (entryKind: string): boolean => {
      const known = verdicts.get(entryKind);
      if (known !== undefined) return known;
      const verdict = this.#host.isAssignable(entryKind, requiredKind);
      verdicts.set(entryKind, verdict);
      return verdict;
    };
  }

  /** Acceptance for a kindless requirement: the zone the entry's kind provides
   *  declares every listed attribute. Cached per entry kind once it resolves. */
  private attributePredicate(attributes: readonly string[]): (entryKind: string) => boolean {
    const verdicts = new Map<string, boolean>();
    return (entryKind: string): boolean => {
      const known = verdicts.get(entryKind);
      if (known !== undefined) return known;
      const declared = this.attributesOfKind(entryKind);
      const verdict = attributes.every((name) => name in declared);
      if (this.#attributes.has(entryKind)) verdicts.set(entryKind, verdict);
      return verdict;
    };
  }

  /** First pointer that resolves to a live instance wins — the manifest-level
   *  transcription of a controller's own `a ?? b` derivation. */
  private resolveCorrelationHandle(pointers: readonly string[]): ResourceHandle | undefined {
    const instance = this.resolveCorrelationInstance(pointers);
    return instance ? handleOfInstance(instance as object) : undefined;
  }

  private resolveCorrelationInstance(pointers: readonly string[]): ResourceInstance | undefined {
    for (const pointer of pointers) {
      const instance = this.resolveKeyPointer(pointer);
      if (instance) return instance;
    }
    return undefined;
  }

  /**
   * The instance a key pointer names: the pointer is walked by THE crossing
   * (`reference-crossing.ts`) from the resource's own manifest, each hop
   * resolved where it was written, and its end is the instance the final value
   * resolves to in its writer's scope. Nothing resolving leaves it uncorrelated.
   */
  private resolveKeyPointer(pointer: string): ResourceInstance | undefined {
    const keys = pointerKeys(pointer);
    if (!keys) return undefined;
    const host = this.#host;
    const crossed = crossReferences(host.manifest, keys, host.scope, host.readDeclaration, host.manifest);
    const instance = crossed ? crossedInstance(crossed, host.scope) : undefined;
    if (!instance || !handleOfInstance(instance as object)) return undefined;
    host.keyedOn(instance);
    return instance;
  }
}

/** Whether a zone entry is keyed on `handle`. */
function keyedOn(entry: ZoneEntry, handle: ResourceHandle): boolean {
  return entry.keys?.some((key) => sameResource(key, handle)) ?? false;
}

/** A self-relative JSON Pointer's segments, or undefined when it is none. */
function pointerKeys(pointer: string): string[] | undefined {
  if (!pointer.startsWith("/")) return undefined;
  const keys = pointer
    .slice(1)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  return keys.length === 0 || keys.some((key) => key.length === 0) ? undefined : keys;
}
