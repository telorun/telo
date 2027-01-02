/**
 * WHAT A REFERENCE NAMES, WHERE ITS HOLDER WROTE IT — the one reader every
 * analysis that reads past a reference asks.
 *
 * A name belongs to the module instance that wrote it: a bare one is read in
 * its holder's scope, then as a resource input of the holder's module — the
 * declaration that instance's importer supplied, followed through every library
 * handing it on and read on in the instance declaring it — then among the
 * instance's own declarations; an aliased one in the instance the holder's
 * import reaches, through its re-exports; a bound one where its binding says.
 *
 * The caller owns the populations: each module instance's names are asked for
 * only when a reference leads there, and indexed once. Over several
 * configurations each answer carries where it holds.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { EVERYWHERE, holdingOf, isAlternatives, meet, type Holding } from "./conditioned-expansion.js";
import type { ConditionedNameIndex } from "./conditioned-name-index.js";
import { parseExportEntry } from "./export-entries.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import type { ModuleDocuments } from "./module-documents.js";
import { isModuleKind } from "./module-kinds.js";
import { FALSE, type Condition, type ConditionSpace } from "./presence-condition.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { declarationOf, type NameResolution, type ResolutionOutcome } from "./reference-resolution.js";
import { isResolvedReference } from "./resolved-reference.js";
import { NOT_AN_INPUT, resourceInputBinding, type ResourceInputBinding } from "./resource-input-binding.js";
import type { ScopeSite } from "./scope-address.js";
import { declareInScope, declaringScopeOf } from "./scope-members.js";
import { importPathOf, referenceLookup, type ReferenceName } from "./scoped-name-resolver.js";
import type { HeldCrossing } from "./template-consumer-expansion.js";

/** What a name resolves to among one instance's declarations, and where. */
export interface LocatedName {
  readonly declaration: ResourceManifest | undefined;
  readonly holding: Holding;
  /** A scope's member, which shadows everything its module declares. */
  readonly scoped?: true;
}

/** One module instance's declarations, by name. The answers to one question
 *  partition the configurations. */
export interface InstanceNames {
  /** What a bare `name`, read in `module` inside `within`, names. */
  locate(name: string, module: string | undefined, within: ScopeSite | undefined): readonly LocatedName[];
  /** The module-level declaration of `name` by `module` itself. */
  inModule(name: string, module: string | undefined, importPath: readonly string[] | undefined): readonly LocatedName[];
}

/** An instance's names in one configuration. */
export function resolvedNames(names: NameResolution): InstanceNames {
  const located = (outcome: ResolutionOutcome): LocatedName[] => [
    {
      declaration: declarationOf(outcome),
      holding: EVERYWHERE,
      ...(outcome.status !== "unresolved" && outcome.address.scope ? { scoped: true as const } : {}),
    },
  ];
  return {
    locate: (name, module, within) => located(names.locate(name, module, within)),
    inModule: (name, module, importPath) => located(names.inModule(name, module, importPath)),
  };
}

/** An instance's names over every configuration at once; `pathOf` the choices
 *  taken to declare a declaration. */
export function conditionedNames(index: ConditionedNameIndex, pathOf: (declaration: ResourceManifest) => Holding["path"] | undefined): InstanceNames {
  const located = (outcomes: readonly { readonly outcome: ResolutionOutcome; readonly condition: Condition }[]): LocatedName[] =>
    outcomes.map(({ outcome, condition }) => {
      const declaration = declarationOf(outcome);
      const scope = outcome.status === "unresolved" ? undefined : outcome.address.scope;
      // A scope member as written: declared in its scope, so what it
      // references resolves there too.
      if (scope) declareInScope(declaration!, scope);
      return {
        declaration,
        holding: { condition, path: (declaration && pathOf(declaration)) ?? [] },
        ...(scope ? { scoped: true as const } : {}),
      };
    });
  return {
    locate: (name, module, within) => located(index.locate("local", name, module, within)),
    inModule: (name, module, importPath) => located(index.inModule("local", name, module, importPath)),
  };
}

/** What a library exports, by name. */
export interface LibraryExports {
  readonly names: ReadonlySet<string>;
  /** Each name it re-exports from one of its imports. */
  readonly reexported: ReadonlyMap<string, string>;
}

export function libraryExports(documents: ModuleDocuments): LibraryExports {
  const doc = documents.manifests.find((m) => isModuleKind(m.kind));
  const written = (doc as { exports?: { resources?: unknown } } | undefined)?.exports?.resources;
  const reexported = new Map<string, string>();
  for (const entry of [...(Array.isArray(written) ? written : []), ...(documents.reexportedResources ?? [])]) {
    if (typeof entry !== "string") continue;
    const { name, alias } = parseExportEntry(entry);
    if (alias && alias !== "Self" && !reexported.has(name)) reexported.set(name, alias);
  }
  return { names: new Set(documents.exportedNames), reexported };
}

export interface WrittenReferenceSources {
  /** The load's flattened set: what each import supplies and declares. */
  readonly manifests: readonly ResourceManifest[];
  readonly rootModules: ReadonlySet<string>;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: Map<string, AliasResolver>;
  /** The space the answers hold in; absent, in one configuration. */
  readonly space?: ConditionSpace;
  /** The analysed modules' names. */
  readonly root: () => InstanceNames;
  /** The names of `module`'s instance at `importPath`, undefined for a module
   *  the caller holds no documents for. */
  library(module: string, importPath: readonly string[] | undefined): InstanceNames | undefined;
  exportsOf(module: string): LibraryExports | undefined;
  /** The names `holder` reads among, where its metadata alone does not say. */
  readonly namesOf?: (holder: ResourceManifest) => InstanceNames | undefined;
  /** What an aliased name reaches in a module held by no documents of its own:
   *  the copies it forwards into the load. */
  readonly forwarded: (name: string, module: string, importPath: readonly string[] | undefined) => readonly LocatedName[];
}

type Named = readonly HeldCrossing[];

export class WrittenReferences {
  private readonly inputs: ResourceInputBinding<Named>;

  constructor(private readonly sources: WrittenReferenceSources) {
    this.inputs = resourceInputBinding<Named>(
      sources.manifests,
      {
        inModule: (name, module, importPath) => this.supplied(name, module, importPath),
        overOptions: (value, resolve) => this.overOptions(value, resolve),
      },
      sources.aliases,
      sources.aliasesByModule,
    );
  }

  /** Every declaration `value`, written in `holder` and read inside `within`,
   *  names, each where it names it; undefined when it is no reference. */
  named(value: unknown, holder: ResourceManifest, within: ScopeSite | undefined = declaringScopeOf(holder)): Named | undefined {
    const reference = isResolvedReference(value) ? value : refSentinelTarget(value);
    if (!reference) return undefined;
    const named = this.resolve(reference, holder, within);
    const writer = writerOfReference(value);
    return writer ? named.map((each) => ({ ...each, writer })) : named;
  }

  /** {@link named}, of a reference read off its value. */
  resolve(reference: ReferenceName, holder: ResourceManifest, within: ScopeSite | undefined): Named {
    const module = writerModuleOf(holder);
    const table = moduleAliasScope({ module }, this.sources.aliases, this.sources.aliasesByModule);
    const lookup = referenceLookup(reference, module, (alias) => table.moduleForAlias(alias), within, holder);
    if (!lookup) return this.unresolved(holder, EVERYWHERE);
    if (lookup.by === "imported") return this.exported(lookup.name, lookup.module, lookup.importPath, new Set());
    if (lookup.by === "bound") {
      const names = this.instance(lookup.module, lookup.importPath) ?? this.sources.root();
      const found = lookup.within
        ? names.locate(lookup.name, lookup.module, lookup.within)
        : names.inModule(lookup.name, lookup.module, lookup.importPath);
      return found.map(crossingOf);
    }
    const names = this.sources.namesOf?.(holder) ?? this.instance(module, importPathOf(holder)) ?? this.sources.root();
    const bound = this.inputs.bound(lookup.name, module, importPathOf(holder));
    return names.locate(lookup.name, module, lookup.within).flatMap((located): Named => {
      if (located.scoped || bound === NOT_AN_INPUT) {
        return located.declaration ? [crossingOf(located)] : this.unresolved(holder, located.holding);
      }
      return bound
        ? this.within(located.holding, bound).map((each) => ({ ...each, borrowed: true as const }))
        : [{ declaration: undefined, module: undefined, undecided: true, holding: located.holding }];
    });
  }

  /** A name nothing declares: in the analysed modules the reference's own
   *  finding. */
  private unresolved(holder: ResourceManifest, holding: Holding): Named {
    const module = writerModuleOf(holder);
    const own = module === undefined || this.sources.rootModules.has(module);
    return [{ declaration: undefined, module: undefined, ...(own ? { undecided: true as const } : {}), holding }];
  }

  private instance(module: string | undefined, importPath: readonly string[] | undefined): InstanceNames | undefined {
    return module === undefined || this.sources.rootModules.has(module) ? this.sources.root() : this.sources.library(module, importPath);
  }

  /** What `name`, read through an import alias, reaches: an export of
   *  `module`'s instance at `importPath`, its own or one it re-exports. */
  private exported(name: string, module: string, importPath: readonly string[] | undefined, seen: ReadonlySet<string>): Named {
    const exports = this.sources.rootModules.has(module) ? undefined : this.sources.exportsOf(module);
    const names = exports && this.sources.library(module, importPath);
    if (!exports || !names) return this.sources.forwarded(name, module, importPath).map(crossingOf);
    if (!exports.names.has(name)) return [crossingOf({ declaration: undefined, holding: EVERYWHERE })];
    return this.declared(name, module, importPath, names, exports, seen);
  }

  /** The declaration of `name` by `module`'s instance itself, or the one a
   *  re-export of it leads to. */
  private declared(
    name: string,
    module: string,
    importPath: readonly string[] | undefined,
    names: InstanceNames,
    exports: LibraryExports | undefined,
    seen: ReadonlySet<string>,
  ): Named {
    const own = names.inModule(name, module, importPath);
    const alias = exports?.reexported.get(name);
    const visit = `${module}\0${name}`;
    if (own.some((each) => each.declaration) || alias === undefined || seen.has(visit)) return own.map(crossingOf);
    const reached = moduleAliasScope({ module }, this.sources.aliases, this.sources.aliasesByModule).moduleForAlias(alias);
    return reached === undefined ? own.map(crossingOf) : this.exported(name, reached, [...(importPath ?? []), alias], new Set([...seen, visit]));
  }

  /** The declaration of `name` by `module`'s instance at `importPath`, its
   *  own or the one a re-export of it leads to. */
  declaredIn(name: string, module: string, importPath: readonly string[] | undefined): ResourceManifest | undefined {
    return this.supplied(name, module, importPath)?.[0]?.declaration;
  }

  private readonly suppliedByName = new Map<string, Named | undefined>();

  /** What an import supplies by `name`, read in `module`'s instance at
   *  `importPath`: one answer per name, so two imports of a shared library
   *  supplying one declaration agree. */
  private supplied(name: string, module: string, importPath: readonly string[] | undefined): Named | undefined {
    const root = this.sources.rootModules.has(module);
    const key = `${module}\0${root ? "" : (importPath ?? []).join("\u0001")}\0${name}`;
    if (this.suppliedByName.has(key)) return this.suppliedByName.get(key);
    const names = this.instance(module, importPath);
    const found = root
      ? names!.inModule(name, module, undefined).map(crossingOf)
      : names
        ? this.declared(name, module, importPath, names, this.sources.exportsOf(module), new Set())
        : this.sources.forwarded(name, module, importPath).map(crossingOf);
    const answer = found.some((each) => each.declaration)
      ? found.map((each): HeldCrossing => (each.declaration ? each : { ...each, undecided: true }))
      : undefined;
    this.suppliedByName.set(key, answer);
    return answer;
  }

  /** What a supply a choice decides names, over the choice's options. */
  private overOptions(value: unknown, resolve: (option: unknown) => Named | undefined): { readonly found: Named } | undefined {
    if (!isAlternatives(value)) return undefined;
    return {
      found: value.options.flatMap((option): Named => {
        const named = option.present ? resolve(option.value) : undefined;
        return this.within(holdingOf(option), named ?? [{ declaration: undefined, module: undefined, undecided: true, holding: EVERYWHERE }]);
      }),
    };
  }

  /** `named` where `holding` holds too. */
  private within(holding: Holding, named: Named): Named {
    return named.flatMap((each) => {
      const held = meet(this.sources.space, holding, each.holding);
      return held.condition === FALSE && holding.condition !== FALSE && each.holding.condition !== FALSE ? [] : [{ ...each, holding: held }];
    });
  }
}

/** The module that wrote `value`, a reference whose reader stands in another. */
export function writerOfReference(value: unknown): { readonly module: string } | undefined {
  return isResolvedReference(value) && value.writtenIn !== undefined ? { module: value.writtenIn } : undefined;
}

function crossingOf({ declaration, holding }: LocatedName): HeldCrossing {
  return { declaration, module: (declaration?.metadata as { module?: string } | undefined)?.module, holding };
}

/** The module a declaration's own references are written in — a re-exported
 *  copy's declaring module, never the module it is forwarded under. */
export function writerModuleOf(manifest: ResourceManifest): string | undefined {
  const meta = manifest.metadata as { module?: string; declaringModule?: string } | undefined;
  return meta?.declaringModule ?? meta?.module;
}
