import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { listRequests } from "./declaration-requests.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { ancestorChain, controllerBearingAncestor, hasOwnControllerOrTemplate, type DefResolver } from "./extends-resolution.js";
import { parseExportEntry } from "./flatten-for-analyzer.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import type { LibraryInstanceDocuments, LibraryInstances, ModuleDocuments } from "./module-documents.js";
import { definitionInScope, moduleAliasScope } from "./module-alias-scope.js";
import { withDrawnMapping } from "./mapping-body.js";
import { isModuleKind } from "./module-kinds.js";
import { namedShapeReading } from "./named-shape-reading.js";
import { namedShapesAmong, viewShapeLookup } from "./configured-named-shapes.js";
import { injectedNeedOf } from "./need-type.js";
import { normalizeInlineResources } from "./normalize-inline-resources.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { listResolution, namesResolution } from "./reference-resolution.js";
import { ITEMS, MAP_VALUES, type Pattern } from "./reference-reach.js";
import { resolveRefSentinels } from "./resolve-ref-sentinels.js";
import { isResolvedReference, type ReferenceBinding, type ResolvedReference } from "./resolved-reference.js";
import { NOT_AN_INPUT, resourceInputBinding, type ResourceInputBinding } from "./resource-input-binding.js";
import { collectScopeMembers } from "./scope-members.js";
import {
  importPathOf,
  MANIFEST_READING,
  referenceLookup,
  scopeReadAt,
  ScopedNameResolver,
  type ReferenceName,
} from "./scoped-name-resolver.js";
import { readTemplateConsumers } from "./template-consumers.js";
import { holdsTemplateConstructs } from "./template-definition-check.js";
import { consumerBody } from "./template-consumer-expansion.js";
import { buildTemplateForwardViews, formatPath, referenceBoundTo, selfForwardPath, type TemplateForwardViews } from "./template-forward.js";
import { printedKindOf } from "./kind-spelling.js";
import { moduleIdentityOfDocument } from "./module-identity.js";

/**
 * THE analysis-side crossing: from a declaration of record, a self-relative
 * JSON pointer is walked to the declaration the kernel's runtime crossing
 * reaches — each key read off the data in hand, each reference crossed into the
 * declaration it names, resolved where it was WRITTEN: an exported instance in
 * its library, a resource input in the declaration its importer supplied, a
 * template body's sibling in that sibling's view for the same consumer, an
 * inline declaration as extracted, a scope member in its scope. No module
 * boundary stops it. The answer is a reference bound to what it reached
 * (`boundReference`), which every reader resolves through `referenceLookup`.
 *
 * It runs over the load's flattened set and, for each imported library
 * instance a hop enters, that library's own documents — as the instance runs
 * them, where the host says so — each population normalized, its scope members collected and its template consumers' forward
 * views built, as the analysis builds them.
 *
 * Browser-safe: no Node built-ins.
 */

/** What a pointer reaches. */
export type CrossingAnswer =
  | {
      readonly kind: "reached";
      /** Bound to the declaration reached. */
      readonly reference: ResolvedReference;
      /** The declaration reached, as the crossing holds it. */
      readonly declaration: ResourceManifest;
    }
  /** The pointer reaches no declaration: a key holds nothing, or a reference
   *  names nothing — a need included. */
  | { readonly kind: "nothing" }
  /** The pointer is no self-relative JSON pointer, or ends where the kind of
   *  the declaration holding its last key cannot hold a reference. */
  | { readonly kind: "malformed"; readonly reason: string };

/** Where a declaration of record is judged. */
export interface Placement {
  /** The module whose context judges it. */
  readonly module: string | undefined;
  /** That module's instance, where it is imported as several. */
  readonly importPath?: readonly string[];
  /** The declaration of record: a body entry's is its forward view for the
   *  module's own declaration that consumes the template. */
  readonly declaration: ResourceManifest;
  /** For a body entry, that consumer. */
  readonly consumer?: ResourceManifest;
  /** For a body entry, the entry its view instantiates: its canonical kind and
   *  the name the body declares it under. */
  readonly entry?: { readonly kind: string; readonly name: string };
}

/** The registries a crossing reads kinds and aliases through. */
export interface CrossingScope {
  readonly defs: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
}

/** One module instance's declarations, as the crossing reads them. */
interface Population {
  /** The library, or undefined for the analysed modules. */
  readonly module: string | undefined;
  readonly importPath: readonly string[] | undefined;
  /** Every declaration of the instance: written, extracted, scope members and
   *  forward views. */
  readonly declarations: readonly ResourceManifest[];
  /** Its declarations by name. */
  readonly names: ScopedNameResolver<ResourceManifest>;
  readonly views: TemplateForwardViews;
}

/** One `base:` mapping of a kind's chain. */
interface BaseMapping {
  readonly definition: ResourceDefinition;
  readonly base: unknown;
  /** A stand-in for the document writing it: what its references are resolved
   *  from. */
  readonly writer: ResourceManifest;
}

type Key = string | number;

export class DeclarationCrossing {
  private readonly rootModules: ReadonlySet<string>;
  /** Modules whose flattened declarations carry an instance's import path. */
  private readonly instanced = new Set<string>();
  private readonly documents = new Map<string, ModuleDocuments>();
  private readonly libraries = new Map<string, Population>();
  private readonly owner = new WeakMap<ResourceManifest, Population>();
  private readonly inputs: ResourceInputBinding<ResourceManifest>;
  private entryPopulation: Population | undefined;
  private readonly normalizedOf = new WeakMap<ResourceManifest, ResourceManifest>();

  constructor(
    /** The load's flattened set, a configuration's: the analysed modules'
     *  declarations and what each import forwards. */
    private readonly manifests: readonly ResourceManifest[],
    private readonly scope: CrossingScope,
    /** Every imported library's own documents, as written. */
    libraries: readonly ModuleDocuments[],
    /** Those of each instance whose choices its host decided. */
    private readonly instances: LibraryInstances = new Map(),
  ) {
    const roots = new Set<string>();
    for (const m of manifests) {
      if (isModuleKind(m.kind) && moduleIdentityOfDocument(m) !== undefined && !isForwardedDeclaration(m)) roots.add(moduleIdentityOfDocument(m)!);
      const module = (m.metadata as { module?: unknown } | undefined)?.module;
      if (typeof module === "string" && importPathOf(m) !== undefined) this.instanced.add(module);
    }
    this.rootModules = roots;
    for (const library of libraries) if (!roots.has(library.module)) this.documents.set(library.module, library);
    this.inputs = resourceInputBinding<ResourceManifest>(
      manifests,
      { inModule: (name, module, importPath) => this.inModule(name, module, importPath) },
      scope.aliases,
      scope.aliasesByModule,
    );
  }

  /**
   * What `pointer`, self-relative to `start`, reaches: each key read off the
   * data in hand, a reference crossed into what it names where it was written,
   * the last key's value the reference answered. `start` is a declaration of
   * record — one the crossing holds, or a declaration of the flattened set as
   * given.
   */
  cross(start: ResourceManifest, pointer: string): CrossingAnswer {
    const keys = pointerKeys(pointer);
    return typeof keys === "string" ? { kind: "malformed", reason: keys } : this.walk(start, keys);
  }

  /**
   * What `pointer` reaches, relative to the configuration the controller
   * of `start` receives — or of the declaration `start` holds at `prefix`:
   * the declaration itself, or, for a kind inheriting its controller through
   * `base:`, what each mapping on the way makes of it. A key the mapping
   * forwards from `self` goes on in the declaration below it, a reference it
   * writes is resolved where the mapping is written.
   */
  crossReceived(start: ResourceManifest, prefix: readonly string[], pointer: string): CrossingAnswer {
    const asked = pointerKeys(pointer);
    if (typeof asked === "string") return { kind: "malformed", reason: asked };
    const holder = prefix.reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], this.held(start)) as ResourceManifest;
    let keys: readonly string[] = asked;
    for (const mapping of this.baseMappings(holder)) {
      const mapped = throughMapping(mapping.base, keys);
      if (!mapped) return { kind: "nothing" };
      if ("self" in mapped) {
        keys = mapped.self;
        continue;
      }
      const target =
        ("drawn" in mapped ? this.bodyEntry(holder, [mapped.reference.name], mapping.definition) : undefined) ??
        this.resolveWritten(mapped.reference, mapping.writer, []);
      if (!target) return { kind: "nothing" };
      return mapped.rest.length > 0 ? this.walk(target, mapped.rest) : this.reachedAt(target);
    }
    return this.walk(start, [...prefix, ...keys]);
  }

  /** The `base:` mappings between `declaration` and the controller creating it,
   *  the controller's own first. */
  private baseMappings(declaration: ResourceManifest): BaseMapping[] {
    const { defs, aliases, aliasesByModule } = this.scope;
    const resolve: DefResolver = (kind, from) =>
      definitionInScope<ResourceDefinition>(defs, kind, from?.metadata, aliases, aliasesByModule);
    const definition = resolve(declaration.kind, declaration as unknown as ResourceDefinition);
    if (!definition || hasOwnControllerOrTemplate(definition)) return [];
    const controlling = controllerBearingAncestor(definition, resolve);
    const out: BaseMapping[] = [];
    let spelled = { kind: declaration.kind, module: writerModuleOf(declaration), path: importPathOf(declaration) };
    for (const def of [definition, ...ancestorChain(definition, resolve)]) {
      if (def === controlling) break;
      const module = def.metadata.module;
      const path = this.instanceReached(spelled, module);
      const { base, extends: parent } = withDrawnMapping(def, this.scope) as { base?: unknown; extends?: string };
      if (base !== undefined) {
        const writer = {
          kind: def.kind,
          metadata: { name: def.metadata.name, module, ...(path ? { importPath: [...path] } : {}) },
        } as unknown as ResourceManifest;
        this.owner.set(writer, this.instanceOf(module, path) ?? this.entry());
        out.unshift({ definition: def, base, writer });
      }
      spelled = { kind: parent ?? "", module, path };
    }
    return out;
  }

  /** The path of the instance of `module` a kind written `kind` in the instance
   *  `from` is of: that instance, or the one its alias imports. */
  private instanceReached(
    from: { kind: string; module: string | undefined; path: readonly string[] | undefined },
    module: string | undefined,
  ): readonly string[] | undefined {
    if (module === from.module) return from.path;
    const alias = from.kind.slice(0, from.kind.indexOf("."));
    const table = moduleAliasScope({ module: from.module }, this.scope.aliases, this.scope.aliasesByModule);
    return table?.moduleForAlias(alias) === module ? [...(from.path ?? []), alias] : undefined;
  }

  private reachedAt(declaration: ResourceManifest): CrossingAnswer {
    return {
      kind: "reached",
      reference: referenceBoundTo(
        declaration as ResourceManifest & { metadata: { name: string } },
        this.scope.aliases,
        this.scope.aliasesByModule,
      ),
      declaration,
    };
  }

  private walk(start: ResourceManifest, keys: readonly string[]): CrossingAnswer {
    let writer = this.held(start);
    let keysInWriter: Key[] = [];
    let data: unknown = this.read(writer);
    let value: unknown = undefined;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      if (Array.isArray(data)) {
        const index = Number(key);
        value = Number.isInteger(index) && String(index) === key ? data[index] : undefined;
        keysInWriter.push(Number.isInteger(index) ? index : key);
      } else {
        value = isPlainMapping(data) && Object.hasOwn(data, key) ? data[key] : undefined;
        keysInWriter.push(key);
      }
      // A declaration held inside another (a scope member) writes its own references.
      if (value !== null && typeof value === "object" && this.owner.has(value as ResourceManifest)) {
        writer = value as ResourceManifest;
        keysInWriter = [];
      }
      if (i === keys.length - 1) break;
      if (value === undefined || value === null) return { kind: "nothing" };
      const reference = referenceNameOf(value);
      if (reference) {
        const target = this.resolveWritten(reference, writer, keysInWriter);
        if (!target) return { kind: "nothing" };
        writer = target;
        keysInWriter = [];
        data = this.read(target);
      } else if (isPlainMapping(value) || Array.isArray(value)) {
        data = value;
      } else {
        return { kind: "nothing" };
      }
    }
    if (!this.holdsReference(writer, keysInWriter)) {
      return {
        kind: "malformed",
        reason: `'${formatPath(keysInWriter)}' of ${printedKindOf(writer)} '${String(writer.metadata?.name)}' is no reference slot of its kind`,
      };
    }
    const reference = value === undefined || value === null ? undefined : referenceNameOf(value);
    const reached = reference ? this.resolveWritten(reference, writer, keysInWriter) : undefined;
    return reached && typeof reached.metadata?.name === "string" ? this.reachedAt(reached) : { kind: "nothing" };
  }

  /** The declaration a bound reference names, among every declaration the
   *  crossing holds. */
  declarationBound(reference: { readonly name: string; readonly bound: ReferenceBinding }): ResourceManifest | undefined {
    return this.found(this.bound(reference.name, reference.bound));
  }

  /** Every declaration of the module instance holding `declaration`, one the
   *  crossing holds: its own, extracted, scope members and forward views. */
  declarationsBeside(declaration: ResourceManifest): readonly ResourceManifest[] {
    return this.populationOf(this.held(declaration)).declarations;
  }

  /**
   * The declaration of record of the body entry `entries` names — its forward
   * view for `consumer`, a module's own declaration, followed one nested
   * template per name — or undefined where `consumer` makes no such view. With
   * `mapper`, a definition of its kind's chain, the first is what that
   * definition's `base:` writes inline.
   */
  bodyEntry(consumer: ResourceManifest, entries: readonly string[], mapper?: ResourceDefinition): ResourceManifest | undefined {
    let holder = this.held(consumer);
    const population = this.populationOf(holder);
    for (const [depth, entry] of entries.entries()) {
      const view = population.views.viewFor(holder, entry, depth === 0 ? mapper : undefined);
      if (!view) return undefined;
      holder = view;
    }
    return entries.length > 0 ? holder : undefined;
  }

  /**
   * Where `declaration`, one of record, is judged: a body entry's view in the
   * module of the module's own declaration consuming the template, up through
   * every nested consumer; any other declaration in the module declaring it —
   * a library's in that library's instance. The kernel's `metadata.module`
   * stamp on a body entry is where its references are injected, never where
   * it was written, and is not read here.
   */
  placementOf(declaration: ResourceManifest): Placement {
    const held = this.held(declaration);
    const population = this.populationOf(held);
    const own = population.views.entryOf(held);
    let entry = own;
    let consumer: ResourceManifest | undefined;
    while (entry) {
      consumer = entry.upstream;
      entry = population.views.entryOf(consumer);
    }
    const written = consumer ?? held;
    const module = population.module ?? writerModuleOf(written);
    const importPath = population.module === undefined ? importPathOf(written) : population.importPath;
    return {
      module,
      ...(importPath !== undefined ? { importPath: [...importPath] } : {}),
      declaration: held,
      ...(consumer ? { consumer } : {}),
      ...(own ? { entry: { kind: held.kind, name: own.mapped?.name ?? own.entryName } } : {}),
    };
  }

  /** `declaration` as the crossing holds it: one it holds, or the normalized
   *  copy of one of the flattened set as given. */
  private held(declaration: ResourceManifest): ResourceManifest {
    if (!this.owner.has(declaration)) {
      this.entry();
      declaration = this.normalizedOf.get(declaration) ?? declaration;
    }
    // A dependency's forwarded copy stands for its library's own declaration.
    if (!isForwardedDeclaration(declaration) || typeof declaration.metadata?.name !== "string") return declaration;
    const module = writerModuleOf(declaration);
    const own = module === undefined ? undefined : this.inModule(declaration.metadata.name, module, importPathOf(declaration));
    return own ?? declaration;
  }

  private read(declaration: ResourceManifest): unknown {
    const population = this.populationOf(declaration);
    return readingOf(population)(declaration);
  }

  private populationOf(declaration: ResourceManifest): Population {
    return this.owner.get(declaration) ?? this.entry();
  }

  /** The analysed modules' own population, built on first use. */
  private entry(): Population {
    if (this.entryPopulation) return this.entryPopulation;
    const population = this.build(this.manifests, undefined, undefined, this.rootModules, []);
    this.manifests.forEach((m, i) => {
      const normalized = population.declarations[i];
      if (normalized) this.normalizedOf.set(m, normalized);
    });
    return (this.entryPopulation = population);
  }

  /** The population of `module`'s instance at `importPath`, built on first use;
   *  undefined for a module the crossing holds no documents for. */
  private library(module: string, importPath: readonly string[] | undefined): Population | undefined {
    const documents = this.documents.get(module);
    if (!documents) return undefined;
    const running = this.runBy(module, importPath);
    const path = running?.importPath ?? (this.instanced.has(module) ? importPath : undefined);
    const key = `${module}\0${(path ?? []).join("\u0001")}`;
    const known = this.libraries.get(key);
    if (known) return known;
    const written = running?.manifests ?? documents.manifests;
    const stamped = path
      ? written.map(
          (m) => ({ ...m, metadata: { ...m.metadata, importPath: [...path] } }) as unknown as ResourceManifest,
        )
      : written;
    // A module the load holds as one instance is judged as one.
    const judgedAt = this.instanced.has(module) ? path : undefined;
    const population = this.build(stamped, module, judgedAt, new Set([module]), this.manifests);
    this.libraries.set(key, population);
    return population;
  }

  /** What the instance of `module` at `importPath` runs: the one there, else
   *  the only one. */
  private runBy(module: string, importPath: readonly string[] | undefined): LibraryInstanceDocuments | undefined {
    const running = this.instances.get(module) ?? [];
    return (
      running.find((each) => importPath !== undefined && sameKeys(each.importPath, importPath)) ??
      (running.length === 1 ? running[0] : undefined)
    );
  }

  /** One instance's declarations, as the analysis reads them: inline
   *  declarations extracted, references resolved, scope members collected and
   *  every template consumer's forward views built. */
  private build(
    written: readonly ResourceManifest[],
    module: string | undefined,
    importPath: readonly string[] | undefined,
    rootModules: ReadonlySet<string>,
    crossModuleTargets: readonly ResourceManifest[],
  ): Population {
    const { defs, aliases, aliasesByModule } = this.scope;
    const declarations = normalizeInlineResources([...written], defs, aliases, aliasesByModule);
    resolveRefSentinels(declarations, aliases, aliasesByModule, listResolution(declarations, crossModuleTargets), defs);
    const members = collectScopeMembers(declarations, (d) => defs.referenceSites(d, aliases, aliasesByModule));
    declarations.push(...members.analysed.map((member) => member.declaration));
    const scope = { defs, aliases, aliasesByModule, rootModules: new Set(rootModules) };
    const shapes = viewShapeLookup(scope, () => namedShapesAmong(declarations, defs, aliases, aliasesByModule), {
      moduleDocuments: [...this.documents.values()],
    });
    const consumers = this.manifests.some(holdsTemplateConstructs)
      ? readTemplateConsumers({
          manifests: declarations,
          names: namesResolution(declarations),
          registry: defs,
          shapes,
          aliases,
          aliasesByModule,
          rootModules,
          decidedValue: () => undefined,
          decidedRead: () => undefined,
        })
      : undefined;
    const views = buildTemplateForwardViews(
      declarations,
      namesResolution(declarations),
      listRequests(declarations),
      defs,
      aliases,
      { aliasesByModule, rootModules },
      (consumer, runner, standing) => consumerBody(consumers?.expansionOf(consumer, runner, standing)),
      consumers?.bindingOf,
      shapes,
    );
    declarations.push(...views.analyzed);
    const population: Population = {
      module,
      importPath,
      declarations,
      names: new ScopedNameResolver(declarations, MANIFEST_READING),
      views,
    };
    for (const m of declarations) this.owner.set(m, population);
    return population;
  }

  /**
   * What `reference`, read at `keys` of `writer`, names — resolved where
   * `writer` was written: a bound reference where its binding locates it; a
   * bare one in `writer`'s scope innermost out, then a resource input of its
   * module, then its module; an aliased one in the instance `writer`'s import
   * reaches. A need names nothing.
   */
  private resolveWritten(reference: ReferenceName, writer: ResourceManifest, keys: readonly Key[]): ResourceManifest | undefined {
    const module = writerModuleOf(writer);
    const path = importPathOf(writer);
    const table = moduleAliasScope({ module }, this.scope.aliases, this.scope.aliasesByModule);
    const within = scopeReadAt(writer, keys.length > 0 ? formatPath(keys) : undefined);
    const lookup = referenceLookup(reference, module, (alias) => table?.moduleForAlias(alias), within, writer);
    if (!lookup) return undefined;
    switch (lookup.by) {
      case "bound":
        return this.found(this.bound(lookup.name, { module: lookup.module, importPath: lookup.importPath, scope: lookup.within }));
      case "imported":
        return this.found(this.inModule(lookup.name, lookup.module, lookup.importPath));
      case "scoped": {
        const population = this.populationOf(writer);
        const member = population.names.scopeMember(lookup.name, lookup.within);
        if (member) return this.found(member);
        const input = this.inputs.bound(lookup.name, module, path);
        if (input !== NOT_AN_INPUT) return this.found(input);
        return this.found(population.names.resolve(lookup.name, module, lookup.within));
      }
    }
  }

  /** A declaration found, unless it is a need's stand-in: a need is never
   *  crossed. */
  private found(declaration: ResourceManifest | undefined): ResourceManifest | undefined {
    return declaration && !injectedNeedOf(declaration) ? declaration : undefined;
  }

  private bound(name: string, binding: ReferenceBinding): ResourceManifest | undefined {
    const population = this.instanceOf(binding.module, binding.importPath) ?? this.entry();
    return binding.scope
      ? population.names.resolve(name, binding.module, binding.scope)
      : population.names.inModule(name, binding.module, binding.importPath);
  }

  /** The population of `module`'s instance at `importPath`. */
  private instanceOf(module: string | undefined, importPath: readonly string[] | undefined): Population | undefined {
    return module === undefined || this.rootModules.has(module) ? this.entry() : this.library(module, importPath);
  }

  /**
   * The module-level declaration of `name` by `module`'s instance at
   * `importPath`, following a library's re-export of an instance one of its
   * imports exports.
   */
  private inModule(name: string, module: string, importPath: readonly string[] | undefined, seen = new Set<string>()): ResourceManifest | undefined {
    const population = this.instanceOf(module, importPath);
    // Without the library's own documents, its copies forwarded into the load.
    if (!population) return this.entry().names.inModule(name, module, importPath);
    const own = population.names.inModule(name, module, importPath);
    if (own || population.module === undefined) return own;
    const visit = `${module}\0${name}`;
    if (seen.has(visit)) return undefined;
    seen.add(visit);
    for (const entry of this.reExports(module)) {
      if (entry.name !== name) continue;
      const reached = moduleAliasScope({ module }, this.scope.aliases, this.scope.aliasesByModule)?.moduleForAlias(entry.alias);
      if (reached === undefined) return undefined;
      return this.inModule(name, reached, [...(importPath ?? []), entry.alias], seen);
    }
    return undefined;
  }

  /** The instances `module` re-exports from its imports (`<Alias>.<name>`). */
  private reExports(module: string): { name: string; alias: string }[] {
    const documents = this.documents.get(module);
    const doc = documents?.manifests.find((m) => isModuleKind(m.kind));
    const written = (doc as { exports?: { resources?: unknown } } | undefined)?.exports?.resources;
    const entries = [...(Array.isArray(written) ? written : []), ...(documents?.reexportedResources ?? [])];
    return entries.flatMap((entry) => {
      if (typeof entry !== "string") return [];
      const { name, alias } = parseExportEntry(entry);
      return alias && alias !== "Self" ? [{ name, alias }] : [];
    });
  }

  /** Whether `declaration`'s kind declares a reference slot at `keys`. */
  private holdsReference(declaration: ResourceManifest, keys: readonly Key[]): boolean {
    const { defs, aliases, aliasesByModule } = this.scope;
    const sites = defs.referenceSites(declaration, aliases, aliasesByModule);
    if (sites.some((site) => site.refs.length > 0 && sameKeys(site.keys, keys))) return true;
    const declared = defs.declaredReachOf(declaration, aliases, aliasesByModule);
    return declared?.references.some((reference) => matches(reference.fieldKeys, keys)) ?? false;
  }
}

const readings = new WeakMap<Population, (declaration: ResourceManifest) => ResourceManifest>();

/** A declaration as a read past a reference sees it, in `population`. */
function readingOf(population: Population): (declaration: ResourceManifest) => ResourceManifest {
  let reading = readings.get(population);
  if (!reading) readings.set(population, (reading = namedShapeReading(listRequests(population.declarations))));
  return reading;
}

/** The module a declaration's own references are written in — a re-exported
 *  copy's declaring module, never the module it is forwarded under. */
function writerModuleOf(manifest: ResourceManifest): string | undefined {
  const meta = manifest.metadata as { module?: string; declaringModule?: string } | undefined;
  return meta?.declaringModule ?? meta?.module;
}

/** The name a reference value holds, in either shape it is written in. */
function referenceNameOf(value: unknown): ReferenceName | undefined {
  if (isResolvedReference(value)) {
    if (value.bound) return { name: value.name, bound: value.bound };
    return value.alias === undefined ? { name: value.name } : { name: value.name, alias: value.alias };
  }
  const sentinel = refSentinelTarget(value);
  if (!sentinel) return undefined;
  return sentinel.alias === undefined ? { name: sentinel.name } : { name: sentinel.name, alias: sentinel.alias };
}

/** What a `base:` mapping makes of `keys`, read in the configuration it builds:
 *  the keys below `self` a bare forward reads, or a reference the mapping
 *  writes and the keys past it — `drawn` for one an inline declaration of the
 *  mapping left there; undefined where it holds neither. */
function throughMapping(
  base: unknown,
  keys: readonly string[],
): { self: string[] } | { reference: ReferenceName; rest: readonly string[]; drawn?: true } | undefined {
  let at = base;
  for (let i = 0; ; i++) {
    const forwarded = selfForwardPath(at);
    if (forwarded) return { self: [...forwarded, ...keys.slice(i)] };
    const reference = referenceNameOf(at);
    if (reference) return { reference, rest: keys.slice(i), ...(isResolvedReference(at) ? { drawn: true as const } : {}) };
    if (i === keys.length || at === null || typeof at !== "object" || !Object.hasOwn(at, keys[i]!)) return undefined;
    at = (at as Record<string, unknown>)[keys[i]!];
  }
}

/** Plain data a key is read off: a mapping as written. */
function isPlainMapping(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && !isResolvedReference(value) && !refSentinelTarget(value);
}

/** A self-relative JSON pointer's keys, or why it is none. */
function pointerKeys(pointer: string): string[] | string {
  if (!pointer.startsWith("/")) return `'${pointer}' is no self-relative JSON pointer: it must start with '/'`;
  const keys: string[] = [];
  for (const segment of pointer.slice(1).split("/")) {
    if (/~(?![01])/.test(segment)) return `'${pointer}' escapes '~' as neither '~0' nor '~1'`;
    if (segment.length === 0) return `'${pointer}' holds an empty key`;
    keys.push(segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  }
  return keys;
}

function sameKeys(a: readonly Key[], b: readonly Key[]): boolean {
  return a.length === b.length && a.every((key, i) => String(key) === String(b[i]));
}

/** Whether a declared slot pattern names the concrete `keys`. */
function matches(pattern: Pattern, keys: readonly Key[]): boolean {
  if (pattern.length !== keys.length) return false;
  return pattern.every((segment, i) => {
    const key = keys[i]!;
    if (segment === ITEMS) return typeof key === "number";
    if (segment === MAP_VALUES) return typeof key === "string";
    return segment === String(key);
  });
}

