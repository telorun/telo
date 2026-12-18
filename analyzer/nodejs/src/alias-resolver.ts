import type { LibraryDeclarations } from "./library-declarations.js";
import type { WrittenModuleAnswer } from "./written-schema-id.js";
/** Pure alias → real module name resolver.
 *  Ported from ModuleContext.resolveKind() without any lifecycle dependency. */
export class AliasResolver {
  private readonly importAliases = new Map<string, string>();
  private readonly importedKinds = new Map<string, Set<string>>();
  /** `${alias}.${suffix}` → canonical `<owningModule>.<Kind>` for kinds an import
   *  transitively RE-EXPORTS (`exports.kinds: [Alias.Kind]`), which don't live in the
   *  import's own module. Resolved before the normal `<module>.<suffix>` construction. */
  private readonly reExportedKinds = new Map<string, string>();
  /** Aliases crossing no import boundary, whose module's names are never gated. */
  private readonly ungated = new Set<string>();
  /** `${alias}.${name}` → the module DECLARING an instance or named shape the
   *  import re-exports (`exports.resources: [Alias.Name]`), followed through every
   *  re-exporting hop. */
  private readonly reExportedResources = new Map<string, string>();
  /** `${alias}.${suffix}` → canonical `<owningModule>.<Name>` of each evaluation
   *  environment an import exports, its re-exports resolved to their owner. */
  private readonly exportedEnvironments = new Map<string, string>();
  /** The written-id rule's answers (`written-schema-id.ts`), bound by the registry. */
  private writtenModules?: (name: string, writer: string | undefined) => WrittenModuleAnswer | undefined;

  /** Answers the module a written canonical id names through `answer`. */
  bindWrittenModules(answer: (name: string, writer: string | undefined) => WrittenModuleAnswer | undefined): void {
    this.writtenModules = answer;
  }

  /** The module the name `name` in a canonical id `telo:<name>/<Type>` written in
   *  this scope's module means; undefined where no registered graph answers it,
   *  which leaves the id as written. */
  writtenModule(name: string): WrittenModuleAnswer | undefined {
    return this.writtenModules?.(name, this.importAliases.get("Self"));
  }

  /** Register an import alias gated to the target's `exports.kinds`. Only listed kinds
   *  resolve; an empty list exports nothing. `exportedKinds` is `undefined` for exactly one
   *  case — the target declares no `exports.kinds` at all (the legacy permissive default,
   *  kept so already-published module versions stay importable), which is the site to delete
   *  when kinds go private. For an alias crossing no import boundary use
   *  `registerUngatedAlias`. Mirrors `ModuleContext.registerImport`. */
  registerImport(alias: string, targetModule: string, exportedKinds?: readonly string[]): void {
    this.importAliases.set(alias, targetModule);
    if (exportedKinds !== undefined) {
      this.importedKinds.set(alias, new Set(exportedKinds));
    }
  }

  /** Register an alias that crosses no import boundary and is therefore never gated —
   *  `Self`, a library resolving its own kinds. See `ModuleContext.registerUngatedAlias`. */
  registerUngatedAlias(alias: string, targetModule: string): void {
    this.importAliases.set(alias, targetModule);
    this.ungated.add(alias);
  }

  /** Register the evaluation environments the target of `alias` exports, by the
   *  name it exports each under. */
  registerEnvironmentExports(alias: string, environments: Readonly<Record<string, string>>): void {
    for (const [suffix, canonical] of Object.entries(environments)) {
      this.exportedEnvironments.set(`${alias}.${suffix}`, canonical);
    }
  }

  /** The canonical name of the evaluation environment `<Alias>.<Name>` names:
   *  any name through an ungated alias, an exported one through an import.
   *  Whether an ungated name is declared is the registry's answer. */
  resolveEnvironment(name: string): string | undefined {
    const dot = name.indexOf(".");
    if (dot <= 0 || dot === name.length - 1) return undefined;
    const alias = name.slice(0, dot);
    if (this.ungated.has(alias)) return `${this.importAliases.get(alias)}.${name.slice(dot + 1)}`;
    return this.exportedEnvironments.get(name);
  }

  /** The evaluation environments exported through `alias`, as written beneath it. */
  environmentsThrough(alias: string): string[] {
    const prefix = `${alias}.`;
    return [...this.exportedEnvironments.keys()].filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length));
  }

  /** Register that `<alias>.<suffix>` re-exports the kind canonically named `canonicalKind`
   *  (owned by a module the alias's target imports, possibly several hops away). */
  registerKindReExport(alias: string, suffix: string, canonicalKind: string): void {
    this.reExportedKinds.set(`${alias}.${suffix}`, canonicalKind);
  }

  /** Register that `<alias>.<name>` re-exports an instance or named shape
   *  `ownerModule` declares, however many re-exporting hops away. */
  registerResourceReExport(alias: string, name: string, ownerModule: string): void {
    this.reExportedResources.set(`${alias}.${name}`, ownerModule);
  }

  /** The module declaring the instance or named shape `name` reached through
   *  `alias`: the owner its re-export entries lead to, else the alias's target.
   *  A named shape's canonical id is `telo:<this module>/<name>`, so a
   *  re-exported shape keeps its owner's identity. */
  declaringModule(alias: string, name: string): string | undefined {
    return this.reExportedResources.get(`${alias}.${name}`) ?? this.importAliases.get(alias);
  }

  /** Real module name an alias points at (e.g. "Console" → "console"), or undefined.
   *  Used to resolve an alias-qualified instance reference "Console.writeLine" to the
   *  forwarded resource declared in that module. The `exports.resources` gate is enforced
   *  upstream by `flattenForAnalyzer` (only exported instances are forwarded), so a name
   *  that isn't exported simply won't be found. */
  moduleForAlias(alias: string): string | undefined {
    return this.importAliases.get(alias);
  }

  /** Resolve an alias-qualified kind, reporting WHY it failed. One parse, one gate check —
   *  callers that need the reason and callers that only need the name share this, so they
   *  cannot drift on dot-splitting, re-export precedence, or gate order.
   *
   *  - `ok`      — resolved to a canonical `<module>.<Kind>`.
   *  - `gated`   — the alias is known and the target owns the name, but its `exports.kinds`
   *                does not list it. A distinct outcome so callers can say "not exported"
   *                instead of the misleading "no such kind".
   *  - `unknown` — unqualified kind, or an alias this scope never imported. */
  resolveKindResult(
    kind: string,
  ):
    | { status: "ok"; kind: string }
    | { status: "gated"; module: string; exported: string[] }
    | { status: "unknown" } {
    if (!kind) return { status: "unknown" };
    const dot = kind.indexOf(".");
    if (dot === -1) return { status: "unknown" };
    const prefix = kind.slice(0, dot);
    const suffix = kind.slice(dot + 1);
    // Re-export takes precedence: a re-exported kind resolves to its true owning module,
    // not `${prefix-target}.${suffix}`. It is listed in the re-exporting library's own
    // `exports.kinds` (that is how it got here), so this is not a gate bypass.
    const reExported = this.reExportedKinds.get(`${prefix}.${suffix}`);
    if (reExported) return { status: "ok", kind: reExported };
    const realModule = this.importAliases.get(prefix);
    if (!realModule) return { status: "unknown" };
    const allowed = this.importedKinds.get(prefix);
    if (allowed !== undefined && !allowed.has(suffix)) {
      return { status: "gated", module: realModule, exported: [...allowed] };
    }
    return { status: "ok", kind: `${realModule}.${suffix}` };
  }

  /** Resolves "Alias.Kind" → "module.Kind". Undefined if the alias is unknown OR the kind
   *  is gated out — use `resolveKindResult` when the difference matters. */
  resolveKind(kind: string): string | undefined {
    const r = this.resolveKindResult(kind);
    return r.status === "ok" ? r.kind : undefined;
  }

  /** `canonical` as this scope spells it: through the first import, in
   *  registration order, that resolves it — undefined when no import reaches it. */
  spellKind(canonical: string): string | undefined {
    const dot = canonical.lastIndexOf(".");
    if (dot <= 0) return undefined;
    const name = canonical.slice(dot + 1);
    for (const alias of this.importAliases.keys()) {
      if (this.ungated.has(alias)) continue;
      const spelled = `${alias}.${name}`;
      if (this.resolveKind(spelled) === canonical) return spelled;
    }
    return undefined;
  }

  hasAlias(alias: string): boolean {
    return this.importAliases.has(alias);
  }

  knownAliases(): string[] {
    return Array.from(this.importAliases.keys());
  }

  /** Returns every alias that currently points at `targetModule`.
   *  Used by clients that need to convert a canonical kind key (e.g. "module.Kind")
   *  back into its user-facing alias form (e.g. "Alias.Kind"). */
  aliasesFor(targetModule: string): string[] {
    const result: string[] = [];
    for (const [alias, mod] of this.importAliases) {
      if (mod === targetModule) result.push(alias);
    }
    return result;
  }
}

/**
 * The alias resolver for a resource's own lexical scope. A resource that
 * originated in an imported library (its `ownModule` names a non-root module —
 * e.g. an inline handler extracted from an imported router) resolves its kind
 * aliases against THAT library's import map, so an anonymous child inherits the
 * lexical scope of the document that declares it. Returns undefined for
 * root/consumer-owned resources (and unknown modules), so callers fall back to
 * the root `aliases`.
 */
export function scopeResolverForModule(
  ownModule: string | undefined,
  rootModules: Set<string>,
  aliasesByModule: Map<string, AliasResolver>,
): AliasResolver | undefined {
  return ownModule && !rootModules.has(ownModule)
    ? aliasesByModule.get(ownModule)
    : undefined;
}

/** Per-declaring-module alias tables plus the set of root (consumer-owned)
 *  modules. The shape `StaticAnalyzer.analyze` already threads through its
 *  passes, and what {@link moduleScopedDefResolver} needs to re-scope. */
export interface ModuleScopes {
  aliasesByModule: ReadonlyMap<string, { resolveKind(kind: string): string | undefined }>;
  rootModules: ReadonlySet<string>;
  /** Each imported library's own declarations, where a projection hop reaches
   *  one the flattened set does not carry. */
  libraries?: LibraryDeclarations;
}

/** Minimal view of the definition registry a kind lookup needs. */
export interface DefinitionLookup {
  resolve(kind: string): unknown;
}

/**
 * Resolve a kind to its definition **in the scope that declared it**.
 *
 * An `extends` alias belongs to the file it was written in, not to whoever is
 * reading it: a consumer that imports only a backend (the sanctioned "one import
 * instead of two") has no alias for the abstract's library, so folding an
 * inheritance chain with the consumer's table silently stops at the first hop
 * and yields an un-merged schema. `from` — the definition the kind was read off —
 * carries `metadata.module`, which is the scope to resolve in; a chain crossing
 * several modules re-scopes at every hop.
 *
 * `resolveIn` takes the module explicitly, for the top-level lookup where there
 * is no `from` yet (an exported instance's `kind: Self.X` is written in the
 * exporting library's scope, which the consumer's table cannot resolve either).
 *
 * The runtime counterpart is `resource-definition-controller`, which resolves
 * against the defining module context and stamps the result; keeping both on the
 * same rule is what stops `telo check` and the kernel from disagreeing about
 * which inherited fields a child kind may set.
 */
export function moduleScopedDefResolver<T>(
  defs: { resolve(kind: string): T | undefined },
  aliases?: { resolveKind(kind: string): string | undefined },
  scopes?: ModuleScopes,
): {
  (kind: string, from?: { metadata?: { module?: string } }): T | undefined;
  in(kind: string, module?: string): T | undefined;
} {
  const resolveIn = (kind: string, module?: string): T | undefined => {
    const scoped =
      module && scopes && !scopes.rootModules.has(module)
        ? scopes.aliasesByModule.get(module)
        : undefined;
    return (
      (scoped ? defs.resolve(scoped.resolveKind(kind) ?? kind) : undefined) ??
      defs.resolve(aliases?.resolveKind(kind) ?? kind) ??
      defs.resolve(kind)
    );
  };
  const resolver = ((kind: string, from?: { metadata?: { module?: string } }) =>
    resolveIn(kind, from?.metadata?.module)) as ReturnType<typeof moduleScopedDefResolver<T>>;
  resolver.in = resolveIn;
  return resolver;
}
