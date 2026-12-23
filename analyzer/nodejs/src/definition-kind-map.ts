/**
 * Registered definitions: registration, the canonical kind lookup, module identities,
 * evaluation environments and the `telo://` schema ids kinds claim.
 * `DefinitionRegistry` delegates to it.
 */
import type { ResourceDefinition } from "@telorun/sdk";
import { canonicalTypeSchemaId } from "@telorun/sdk";
import type { CelEnvironmentShape } from "./cel-environment-document.js";
import { isFrozenSchema } from "./frozen-kind-schema.js";
import { sourceDocumentOf } from "./schema-provenance.js";
import { type KindResolver } from "./module-alias-scope.js";

/** The key a definition is registered under: `<module>.<name>`, or its name. */
function registryKeyOf(definition: ResourceDefinition): string {
  const { name, module: mod } = definition.metadata;
  return mod ? `${mod}.${name}` : (name as string);
}

export class DefinitionKindMap {
  private readonly environmentsByName = new Map<string, CelEnvironmentShape>();
  /** Each kind's claimed `telo://<module>/<Kind>` id, by kind key. */
  readonly kindIdByKey = new Map<string, string>();
  /** Claimed kind ids not yet registered, with the kind each addresses. */
  readonly pendingKindIds = new Map<string, string>();
  /** Registered kind ids, with whether AJV accepted the schema. */
  readonly materializedKindIds = new Map<string, boolean>();
  /** The built-in kinds, whose schemas are not meta-validated. */
  readonly trustedKinds = new Set<string>();
  /** The subset of `registeredSchemaIds` claimed by a kind's schema. Kinds and
   *  named `Telo.Type`s share one `telo://<module>/<Name>` id space, so this is
   *  what lets a colliding type name be reported instead of silently dropped. */
  readonly definitionSchemaIds = new Set<string>();

  readonly defs = new Map<string, ResourceDefinition>();
  /** DEPRECATED module identity table: identity string → canonical module name
   *  ("std/pipeline" → "pipeline"). Serves only the legacy
   *  `<namespace>/<module>#<Kind>` form of `x-telo-ref`, kept resolvable for
   *  module versions published before constraints named their target by import
   *  alias. Fed by `metadata.namespace`, which nothing else reads. */
  private readonly identityMap = new Map<string, string>();

  /** Records the definition under its key, counting the registration. */
  store(definition: ResourceDefinition): string {
    const key = registryKeyOf(definition);
    this.defs.set(key, definition);
    this.registrations++;
    return key;
  }

  /** `written` is the document `definition` was derived from, and `kinds` the
   *  step of that derivation holding only its annotation kinds canonical
   *  (`AnalysisRegistry.registerDefinition`). */
  recordRegistration(definition: ResourceDefinition, written?: object, kinds?: ResourceDefinition): void {
    if (written) this.registeredFrom.set(definition, written);
    const key = registryKeyOf(definition);
    if (written && kinds && kinds !== written) {
      this.canonicalKindCopies.set(written, kinds);
      this.canonicalKindsByKey.set(key, kinds);
    } else {
      this.canonicalKindsByKey.delete(key);
    }
  }

  /** Auto-registers the legacy telo identity when any Telo built-in is registered,
   *  so an already-published `x-telo-ref: "telo#Service"` still resolves. */
  registerBuiltinIdentity(definition: ResourceDefinition): void {
    if (definition.kind === "Telo.Abstract" && definition.metadata.module === "Telo") {
      this.identityMap.set("telo", "Telo");
    }
  }

  setTrusted(key: string, trustedSchema: boolean): void {
    if (trustedSchema) this.trustedKinds.add(key);
    else this.trustedKinds.delete(key);
  }

  /** The kind document `written` with the kinds its annotations name canonical
   *  in its declaring module and every other node as written — what a reader
   *  judging the document's annotations compares — or `written` itself when it
   *  names none to change. */
  withCanonicalKinds<T extends { metadata?: unknown }>(written: T): T {
    const known = this.canonicalKindCopies.get(written) as T | undefined;
    if (known) return known;
    // A projection of the document (an expansion's, a pass's clone) reads the
    // form its written document registered.
    const metadata = written.metadata as { name?: unknown; module?: unknown } | undefined;
    if (typeof metadata?.name !== "string") return written;
    const key = typeof metadata.module === "string" && metadata.module ? `${metadata.module}.${metadata.name}` : metadata.name;
    return (this.canonicalKindsByKey.get(key) as T | undefined) ?? written;
  }
  private readonly canonicalKindCopies = new WeakMap<object, ResourceDefinition>();
  /** The document each registered definition was derived from. */
  private readonly registeredFrom = new WeakMap<ResourceDefinition, object>();

  /** The document `definition`, a registered one, was derived from: its names as
   *  its module writes them. */
  documentOf(definition: ResourceDefinition): ResourceDefinition {
    return (this.registeredFrom.get(definition) as ResourceDefinition | undefined) ?? definition;
  }

  /** The frozen canonical schema registered for the kind `kind` declares, when
   *  `kind` — or the document it was copied from — is the document registered
   *  for that kind; the passes judging a kind document read it rather than a
   *  copy of their own. */
  registeredSchemaOf(kind: { metadata?: unknown }): Record<string, any> | undefined {
    const metadata = kind.metadata as { name?: unknown; module?: unknown } | undefined;
    if (typeof metadata?.name !== "string") return undefined;
    const key = typeof metadata.module === "string" && metadata.module ? `${metadata.module}.${metadata.name}` : metadata.name;
    const definition = this.defs.get(key);
    const written = definition && this.registeredFrom.get(definition);
    if (!written || (kind !== written && sourceDocumentOf(kind) !== written)) return undefined;
    const schema = definition.schema;
    return isFrozenSchema(schema) ? (schema as Record<string, any>) : undefined;
  }
  private readonly canonicalKindsByKey = new Map<string, ResourceDefinition>();

  /** Bumped by every registration, a re-registration of a kind included: what
   *  a reader memoizing over the registered definitions keys on. */
  get generation(): number {
    return this.registrations;
  }
  private registrations = 0;

  /** DEPRECATED. Register a module identity so the legacy
   *  `<namespace>/<module>#<Kind>` form of `x-telo-ref` still resolves for module
   *  versions published before constraints named their target by import alias.
   *  New manifests declare no namespace and need no identity — their constraints
   *  are canonicalized to `<module>.<Kind>` before registration.
   *
   *  The "telo" identity is reserved for the built-in module and is populated
   *  automatically when a `Telo.Abstract` registers. A namespace-less module must
   *  not claim it: overwriting the entry would repoint every legacy `telo#…`
   *  constraint at a module that declares no such kind, and the resulting
   *  unresolvable ref reads as partial context rather than an error.
   *
   *  @param namespace  The module's `metadata.namespace`, or null when it declares none.
   *  @param moduleName The module's `metadata.name` (e.g. "pipeline", "web-server"). */
  registerModuleIdentity(namespace: string | null, moduleName: string): void {
    if (!namespace || moduleName === "Telo") return;
    this.identityMap.set(`${namespace}/${moduleName}`, moduleName);
  }

  /** Registers an evaluation environment under its canonical name. */
  registerEnvironment(environment: CelEnvironmentShape): void {
    this.environmentsByName.set(environment.name, environment);
  }

  /** The evaluation environment registered under a canonical `<Module>.<Name>`. */
  environment(name: string): CelEnvironmentShape | undefined {
    return this.environmentsByName.get(name);
  }

  /** Every evaluation environment registered, in registration order. */
  environments(): Iterable<CelEnvironmentShape> {
    return this.environmentsByName.values();
  }

  /** Whether a kind's schema claims `id`, so a named type of that id is a collision. */
  claimsSchemaId(id: string): boolean {
    return this.definitionSchemaIds.has(id);
  }

  /**
   * Claims a kind's id in the module-scoped `telo://` space a named `Telo.Type`
   * uses, so a kind schema and a type schema are addressable the same way and a
   * `$ref` between them resolves at AJV compile time. One id space per module: a
   * kind and a named type may not share a name, which `registerNamedTypeSchema`
   * reports rather than resolving silently.
   *
   * The id addresses the kind's EFFECTIVE schema, which its parent decides, so
   * it is registered on its first lookup (`materializeKindSchema`) rather
   * than here, where the parent may not be registered yet. `registered` and
   * `ajvHolds` ask the schema store whether the id is taken there.
   */
  claimKindSchemaId(
    moduleName: string,
    typeName: string,
    key: string,
    registered: (id: string) => boolean,
    ajvHolds: (id: string) => boolean,
  ): void {
    const id = canonicalTypeSchemaId(moduleName, typeName);
    this.definitionSchemaIds.add(id);
    if (this.kindIdByKey.get(key) === id && this.pendingKindIds.has(id)) return;
    // A named type registered first keeps the id; the collision is reported.
    if (registered(id)) return;
    if (ajvHolds(id)) {
      throw new Error(`Duplicate definition schema $id: "${id}" is already registered`);
    }
    this.kindIdByKey.set(key, id);
    this.pendingKindIds.set(id, key);
  }

  /** Resolves an `x-telo-ref` constraint to a canonical registry kind key.
   *
   *  The constraint is already canonical `<module>.<Kind>`: a registered copy
   *  holds alias-form values (`Acme.Store`, `Self.Store`, `Telo.Operation`)
   *  resolved in the declaring module's scope (`registeredDefinitionCopy`), so
   *  no module context is needed here.
   *
   *  The legacy `<namespace>/<module>#<Kind>` form still resolves through the
   *  identity table for module versions published before the alias form existed:
   *
   *    "telo#Operation"         → "Telo.Operation"
   *    "std/acme#Server"        → "acme.Server"
   *
   *  Returns undefined when a legacy string is malformed or its identity was
   *  never registered. */
  resolveRef(xTeloRef: string): string | undefined {
    const hash = xTeloRef.indexOf("#");
    if (hash === -1) return xTeloRef;
    if (hash === xTeloRef.length - 1) return undefined;
    const moduleName = this.identityMap.get(xTeloRef.slice(0, hash));
    if (!moduleName) return undefined;
    return `${moduleName}.${xTeloRef.slice(hash + 1)}`;
  }

  resolve(kind: string): ResourceDefinition | undefined {
    return this.defs.get(kind);
  }

  /** The registry key a resource's kind resolves to — the kind as written
   *  first, then through `scope` (the declaring module's alias table). */
  kindKeyOf(kind: string, scope: KindResolver | undefined): string | undefined {
    if (this.defs.has(kind)) return kind;
    const resolved = scope?.resolveKind(kind);
    return resolved && this.defs.has(resolved) ? resolved : undefined;
  }

  kinds(): string[] {
    return Array.from(this.defs.keys());
  }
}
