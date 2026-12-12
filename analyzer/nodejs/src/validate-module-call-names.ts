/**
 * **An import alias that a kind has already put in CEL scope.**
 *
 * A module's imports are the names a CEL call resolves a MODULE through:
 * `Billing.format(x)` calls the function `Billing` names. A kind's
 * `x-telo-context` can declare a variable of the same name — and where both
 * hold, the call resolves to the module and the context variable is unreachable
 * through one, silently.
 *
 * Reported at the import, not at the kind: the kind's author declared a
 * context long before this consumer existed, cannot know the aliases their
 * consumers will choose, and a published dependency's file is not the
 * consumer's to change. Renaming the alias is the one repair, and it is the
 * consumer's to make — so the diagnostic lands on the line that holds it.
 *
 * Scoped to the entry's own modules for the same reason, and only for a kind
 * some declaration of that module actually writes: a context in a kind nothing
 * uses puts nothing in scope. A `Telo.Import` declared as a scope member is no
 * import of the module (`module-imports.ts`) and collides with nothing here.
 *
 * Judged once over every declaration of every configuration (`moduleCallNames`
 * pass), each held where it is present: a finding is one per (module, alias),
 * held where some declaration whose kind puts the alias in scope is, and names
 * the kind of the first such declaration in source order.
 *
 * Browser-safe: no Node built-ins.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import type { LoopLogic } from "./dependency-graph.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { compareCodePoints, type FindingOrder } from "./finding-order.js";
import { definitionInScope } from "./module-alias-scope.js";
import { declaringModuleKey, moduleImports, ROOT_MODULE_KEY, type ModuleImport } from "./module-imports.js";
import { DiagnosticSeverity, type AnalysisDiagnostic } from "./types.js";
import { extractContextsFromSchema } from "./validate-cel-context.js";

const SOURCE = "telo-analyzer";

/** A declaration of the analysis, held where it is present. */
export interface HeldDeclaration<T> {
  readonly manifest: ResourceManifest;
  readonly held: T;
}

/** A name a kind's contexts declare, held where it is in scope. */
export interface HeldContextName<T> {
  readonly name: string;
  readonly held: T;
}

export interface ModuleCallNameInputs<T> {
  readonly logic: LoopLogic<T>;
  /** Every declaration: top level, extracted, scope members, forward views. */
  readonly declarations: readonly HeldDeclaration<T>[];
  readonly imports: readonly ModuleImport[];
  readonly registry: DefinitionRegistry;
  readonly aliases: AliasResolver;
  readonly aliasesByModule: ReadonlyMap<string, AliasResolver>;
  readonly rootModules: ReadonlySet<string>;
  readonly order: FindingOrder;
  /** The names `schema`'s contexts declare, each where it holds. */
  namesOf(schema: Record<string, any>): readonly HeldContextName<T>[];
}

/** The names the contexts of `schema` declare, its named shapes read as the
 *  registry holds them: each held everywhere. */
export function contextNamesOf(schema: Record<string, any>, registry: DefinitionRegistry): string[] {
  const collected = new Set<string>();
  for (const { schema: context } of extractContextsFromSchema(schema, registry.shapeLookup)) {
    for (const name of Object.keys(context.properties ?? {})) collected.add(name);
  }
  return [...collected];
}

/**
 * Every (module, alias) some declaration's kind shadows, with where it holds
 * and what it says there: the finding names the kind of the first present such
 * declaration in source order — declaration i under Pi ∧ ¬(P1 ∨ … ∨ Pi−1) — so
 * one finding per distinct kind.
 */
export function moduleCallNameFindings<T>(inputs: ModuleCallNameInputs<T>): { diagnostic: AnalysisDiagnostic; held: T }[] {
  const { logic, registry, aliases, aliasesByModule, rootModules, order } = inputs;
  // The imports of the entry's own modules: only these can be renamed by the
  // author reading the diagnostic.
  const importsByModule = new Map<string, Map<string, ResourceManifest>>();
  for (const { alias, manifest, module } of inputs.imports) {
    if (manifest.kind !== "Telo.Import" || module === undefined) continue;
    if (module !== ROOT_MODULE_KEY && !rootModules.has(module)) continue;
    const byAlias = importsByModule.get(module) ?? new Map<string, ResourceManifest>();
    byAlias.set(alias, manifest);
    importsByModule.set(module, byAlias);
  }
  if (importsByModule.size === 0) return [];

  // The declarations putting each (module, alias) in scope, each where it does.
  const puts = new Map<string, { module: string; alias: string; entries: { manifest: ResourceManifest; held: T }[] }>();
  for (const { manifest: m, held } of inputs.declarations) {
    if (typeof m.kind !== "string" || logic.isFalse(held)) continue;
    const module = declaringModuleKey(m);
    const byAlias = importsByModule.get(module);
    if (!byAlias) continue;
    const definition = definitionInScope<{ schema?: unknown }>(registry, m.kind, m.metadata, aliases, aliasesByModule);
    const schema = definition?.schema;
    if (!schema || typeof schema !== "object") continue;
    for (const { name, held: nameHeld } of inputs.namesOf(schema as Record<string, any>)) {
      if (!byAlias.has(name)) continue;
      const presence = logic.and(held, nameHeld);
      if (logic.isFalse(presence)) continue;
      const key = JSON.stringify([module, name]);
      const group = puts.get(key) ?? { module, alias: name, entries: [] };
      puts.set(key, group);
      group.entries.push({ manifest: m, held: presence });
    }
  }

  const out: { diagnostic: AnalysisDiagnostic; held: T }[] = [];
  for (const { module, alias, entries } of puts.values()) {
    const declaration = importsByModule.get(module)!.get(alias)!;
    const byKind = new Map<string, T>();
    let before = logic.FALSE;
    const sorted = order.sortBy(
      entries,
      (a, b) => order.compareDeclarations(a.manifest, b.manifest) || compareCodePoints(String(a.manifest.kind), String(b.manifest.kind)),
    );
    for (const { manifest, held } of sorted) {
      const first = logic.and(held, logic.not(before));
      before = logic.or(before, held);
      if (logic.isFalse(first)) continue;
      const kind = manifest.kind as string;
      byKind.set(kind, logic.or(byKind.get(kind) ?? logic.FALSE, first));
    }
    for (const [kind, held] of byKind) {
      out.push({
        held,
        diagnostic: {
          severity: DiagnosticSeverity.Error,
          code: "IMPORT_ALIAS_SHADOWS_CONTEXT",
          source: SOURCE,
          message:
            `Import alias '${alias}' is also a CEL variable ${kind} puts in scope. A call ` +
            `written '${alias}.f(…)' resolves to the imported module, so the variable cannot be ` +
            `reached through one. Rename the alias.`,
          data: {
            resource: { kind: "Telo.Import", name: alias },
            filePath: (declaration.metadata as { source?: string } | undefined)?.source,
            path: "metadata.name",
          },
        },
      });
    }
  }
  return out;
}

/** The plain analysis of one set of declarations, every one present. */
export function validateModuleCallNames(
  manifests: readonly ResourceManifest[],
  registry: DefinitionRegistry,
  aliases: AliasResolver,
  aliasesByModule: ReadonlyMap<string, AliasResolver>,
  rootModules: ReadonlySet<string>,
  order: FindingOrder,
  /** The declarations the set reads kinds of: those a run's graph holds a node for. */
  declarations: readonly ResourceManifest[] = manifests,
): AnalysisDiagnostic[] {
  const names = new Map<object, readonly HeldContextName<boolean>[]>();
  return moduleCallNameFindings<boolean>({
    logic: {
      TRUE: true,
      FALSE: false,
      and: (a, b) => a && b,
      or: (a, b) => a || b,
      not: (a) => !a,
      isFalse: (a) => !a,
    },
    declarations: declarations.map((manifest) => ({ manifest, held: true })),
    imports: moduleImports(manifests),
    registry,
    aliases,
    aliasesByModule,
    rootModules,
    order,
    namesOf: (schema) => {
      let known = names.get(schema);
      if (!known) names.set(schema, (known = contextNamesOf(schema, registry).map((name) => ({ name, held: true }))));
      return known;
    },
  }).map((found) => found.diagnostic);
}
