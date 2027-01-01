/**
 * What deciding a choice needs from the declarations a manifest set registers:
 * whether a module call a condition makes can run before boot, the table it
 * runs through, what level of name a branch's kind declares, and which need a
 * `needs.<name>` read reaches.
 *
 * A condition may call a module function only where the analyzer can run it —
 * the rule a rule condition follows, read through the same derived flags: a
 * function written in CEL whose body reaches no host-backed and no
 * non-deterministic leaf is evaluated by the same body evaluator, in the module
 * that wrote the call. The analysis and the kernel build this from the same
 * registry, so both decide a call identically.
 *
 * Browser-safe.
 */
import { listRequests } from "./declaration-requests.js";
import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import type { ModuleCallDispatch } from "@telorun/templating";
import { moduleScopedDefResolver } from "./alias-resolver.js";
import type { AnalysisRegistry } from "./analysis-registry.js";
import type { ReachedNeed } from "./configuration-dimensions.js";
import { renderChain } from "./callable-flags.js";
import { kindRole, type DefResolver } from "./extends-resolution.js";
import { isForwardedDeclaration } from "./forwarded-declaration.js";
import type { NameLevel } from "./identifier-name.js";
import { moduleCallNamesByModule, moduleCallNamesOf } from "./module-call-names.js";
import { ModuleFunctionIndex, plainCallables, type FunctionReader } from "./module-function-index.js";
import { isModuleKind } from "./module-kinds.js";
import { needTypeOf, readNeeds, type NeedTypeShape } from "./need-type.js";
import type { ModuleDocuments } from "./module-documents.js";
import type { NeedTable, NeedTableEntry } from "./need-table.js";
import { moduleIdentityOfDocument } from "./module-identity.js";

export interface ChoiceScope {
  /** Why a call to `qualified` written in `caller`'s module cannot be decided
   *  before boot — a clause completing "… calls '<qualified>', which …" — or
   *  undefined when it can. */
  callRefusal(caller: ResourceManifest, qualified: string): string | undefined;
  /** The names `caller`'s module calls a function through. */
  moduleNames(caller: ResourceManifest): ReadonlySet<string>;
  /** The table `caller`'s module calls dispatch through. */
  dispatch(caller: ResourceManifest): ModuleCallDispatch;
  /** The level of name a declaration of `kind`, written in `module`, carries;
   *  undefined when the kind does not resolve. */
  nameLevel(kind: string, module: string | undefined): NameLevel | undefined;
  /** The need `name` of `module` — of the instance at `instancePath` where the
   *  module is imported several times — as the environment or the importer is
   *  read for it where nothing supplies it, or undefined when `name` is no need
   *  of it. What an import writes for it is the choice reading's to read. */
  needOf(module: string, instancePath: readonly string[] | undefined, name: string): ReachedNeed | undefined;
  /** Whether `kind`, written in `module`, is a need type itself, whose resource
   *  writes the fields it hands over. */
  isNeedType(kind: string, module: string | undefined): boolean;
  /** Every declaration of an imported library, none where its documents are
   *  not at hand. */
  declarationsOf(module: string): readonly ResourceManifest[];
}

/** The scope a manifest set's choices are decided in, read off `registry` once
 *  it holds the set's definitions and alias tables. `related` is a wider set
 *  the dependencies' forwarded declarations are read from, where `manifests`
 *  is one module's own documents. `needTable` is the need table of the whole
 *  application, through which a dependency's need is read — without it, off
 *  what its import is stamped with; the set's own modules' needs are read off
 *  their documents. `libraries` is the whole documents of each imported
 *  library. */
export function choiceScopeOf(
  set: readonly ResourceManifest[],
  registry: AnalysisRegistry,
  related: readonly ResourceManifest[] = [],
  needTable?: NeedTable,
  libraries: readonly ModuleDocuments[] = [],
): ChoiceScope {
  const manifests = [...set, ...related.filter((m) => isForwardedDeclaration(m) && !set.includes(m))];
  const ctx = registry._context();
  const defs = ctx.definitions!;
  const aliases = ctx.aliases!;
  const aliasesByModule = ctx.aliasesByModule ?? new Map();
  const rootModules = new Set<string>();
  for (const m of manifests) {
    if (isModuleKind(m.kind) && moduleIdentityOfDocument(m) !== undefined) rootModules.add(moduleIdentityOfDocument(m)!);
  }
  let names: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  const callNames = () => (names ??= moduleCallNamesByModule(manifests));
  // Indexed on the first call a choice makes.
  let functions: FunctionReader | undefined;
  const calls = () =>
    (functions ??= new ModuleFunctionIndex(plainCallables(listRequests(manifests)), {
      defs,
      aliases,
      aliasesByModule,
      rootModules,
      moduleCallNames: callNames(),
    }).plain());
  const resolveDef = moduleScopedDefResolver<ResourceDefinition>(defs, aliases, {
    aliasesByModule,
    rootModules,
  });
  const moduleDocs = new Map<string, ResourceManifest>();
  for (const m of manifests) {
    if (isModuleKind(m.kind) && moduleIdentityOfDocument(m) !== undefined) moduleDocs.set(moduleIdentityOfDocument(m)!, m);
  }
  const reached = (path: readonly string[], optional: boolean, shape: NeedTypeShape | undefined): ReachedNeed => ({
    path,
    optional,
    fields: shape?.fields ?? {},
    required: shape?.required ?? [],
  });
  /** What each imported module's needs are stamped as on an import of it. */
  type StampedNeeds = Readonly<Record<string, { readonly kind: string; readonly optional?: boolean }>>;
  let stampedNeeds: ReadonlyMap<string, StampedNeeds> | undefined;
  const importsByTarget = () =>
    (stampedNeeds ??= new Map(
      manifests.flatMap((m) => {
        const meta = m.metadata as { resolvedModule?: string; requiredNeeds?: StampedNeeds } | undefined;
        return m.kind === "Telo.Import" && meta?.resolvedModule && meta.requiredNeeds ? [[meta.resolvedModule, meta.requiredNeeds] as const] : [];
      }),
    ));
  const byPath = new Map<string, NeedTableEntry>();
  for (const entry of needTable?.entries ?? []) byPath.set(entry.path.join("."), entry);
  /** The entry a dependency's need is at: by its instance's path, or the one
   *  path its module's need has — a shared library's, whichever import of it
   *  the instance is named through. */
  const entryOf = (module: string, instancePath: readonly string[] | undefined, name: string) => {
    const entry = instancePath && byPath.get([...instancePath, name].join("."));
    if (entry?.moduleName === module) return entry;
    const found = (needTable?.entries ?? []).filter((e) => e.moduleName === module && e.need.name === name);
    return new Set(found.map((e) => e.path.join("."))).size === 1 ? found[0] : undefined;
  };
  return {
    callRefusal(caller, qualified) {
      const flags = calls().ofCall(caller, qualified);
      if (!flags) {
        return "reaches no function this module can call; a choice is decided before boot, so every call it makes must reach a function written in CEL";
      }
      if (flags.needsRuntimeHost) {
        return (
          `needs the runtime's host (${renderChain(flags.needsRuntimeHostVia)}): a native function runs only once ` +
          "the application has booted, so it cannot decide a choice before boot"
        );
      }
      if (!flags.deterministic) {
        return (
          `re-evaluates per call (${renderChain(flags.nondeterministicVia)}); a choice decided before boot ` +
          "must read the same value in every check"
        );
      }
      return undefined;
    },
    moduleNames: (caller) => moduleCallNamesOf(callNames(), caller),
    dispatch: (caller) => new LazyDispatch(() => calls().dispatchFor(caller)),
    nameLevel(kind, module) {
      // An import's name is a module instance's, as an `imports:` alias is.
      if (kind === "Telo.Import") return "type";
      const def = resolveDef.in(kind, module);
      if (!def) return undefined;
      return kindRole(def, resolveDef as DefResolver) === "Telo.Type" ? "type" : "value";
    },
    needOf(module, instancePath, name) {
      if (rootModules.has(module)) {
        const need = readNeeds(moduleDocs.get(module)).find((n) => n.name === name);
        return need && reached([name], need.optional, needTypeOf(resolveDef.in(need.kind, module)));
      }
      const entry = entryOf(module, instancePath, name);
      if (entry) return reached(entry.path, entry.need.optional, entry.need.type ? needTypeOf(defs.resolve(entry.need.type)) : undefined);
      if (needTable) return undefined;
      const stamped = importsByTarget().get(module)?.[name];
      return stamped && reached([...(instancePath ?? [module]), name], stamped.optional === true, needTypeOf(resolveDef.in(stamped.kind, module)));
    },
    isNeedType: (kind, module) => needTypeOf(resolveDef.in(kind, module)) !== undefined,
    declarationsOf: (module) => libraries.find((library) => library.module === module)?.manifests ?? [],
  };
}

/** A dispatch table built on the first call an expression makes: a choice
 *  calling no function indexes none. */
class LazyDispatch extends Map<string, (...args: any[]) => unknown> {
  constructor(private readonly table: () => ModuleCallDispatch) {
    super();
  }

  override get(qualified: string) {
    return this.table().get(qualified);
  }

  override has(qualified: string): boolean {
    return this.table().has(qualified);
  }
}
