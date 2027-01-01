/**
 * The module instance a kind's own expression is read in when it is judged on
 * behalf of a resource.
 *
 * A kind document is forwarded once per module, never per instance, so it
 * carries no `metadata.importPath`; a call it writes through one of its
 * module's imports names an instance only once the resource it runs for says
 * which instance of the module it reaches. That instance is the resource's
 * own when the kind is its module's, otherwise the instance its `kind:` alias
 * reaches, followed along the one path of imports from the kind's module to
 * the declaring one.
 *
 * Browser-safe.
 */
import { parseTeloTypeRef, type ResourceDefinition, type ResourceManifest } from "@telorun/sdk";
import { isTaggedSentinel } from "@telorun/templating";
import type { AliasResolver } from "./alias-resolver.js";
import { authoredSchemaRef } from "./authored-schema-refs.js";
import { moduleAliasScope } from "./module-alias-scope.js";
import { refSentinelTarget } from "./ref-sentinel-target.js";
import { isResolvedReference } from "./resolved-reference.js";
import { importPathOf, importPathThrough } from "./scoped-name-resolver.js";

/** The one path of import aliases `from` reaches module `to` along; none when
 *  there is none, or several. Each module is visited once. */
export function importAliasPath(
  from: string,
  to: string,
  aliasesByModule: ReadonlyMap<string, AliasResolver>,
): string[] | undefined {
  const AMBIGUOUS = null;
  const memo = new Map<string, string[] | undefined | typeof AMBIGUOUS>();
  const pathFrom = (module: string): string[] | undefined | typeof AMBIGUOUS => {
    if (memo.has(module)) return memo.get(module);
    // A module on the walk reaches nothing through itself.
    memo.set(module, undefined);
    const table = aliasesByModule.get(module);
    let found: string[] | undefined | typeof AMBIGUOUS;
    const direct = table?.aliasesFor(to).filter((alias) => alias !== "Self") ?? [];
    if (direct.length > 0) found = direct.length === 1 ? [direct[0]!] : AMBIGUOUS;
    else {
      for (const alias of table?.knownAliases() ?? []) {
        const next = table!.moduleForAlias(alias);
        if (next === undefined || next === module) continue;
        const rest = pathFrom(next);
        if (rest === undefined) continue;
        if (rest === AMBIGUOUS || found !== undefined) {
          found = AMBIGUOUS;
          break;
        }
        found = [alias, ...rest];
      }
    }
    memo.set(module, found);
    return found;
  };
  return pathFrom(from) ?? undefined;
}

/** The instance of `module` a resource reaches through its kind, or undefined
 *  where the resource does not decide one. */
function instanceThroughKind(
  subject: ResourceManifest,
  module: string,
  aliases: AliasResolver,
  aliasesByModule: ReadonlyMap<string, AliasResolver>,
): readonly string[] | undefined {
  if ((subject.metadata as { module?: unknown } | undefined)?.module === module) return importPathOf(subject);
  if (typeof subject.kind !== "string") return undefined;
  const dot = subject.kind.indexOf(".");
  if (dot <= 0) return undefined;
  const kindAlias = subject.kind.slice(0, dot);
  const kindModule = moduleAliasScope(subject.metadata, aliases, aliasesByModule).moduleForAlias(kindAlias);
  if (kindModule === undefined) return undefined;
  const through = importPathThrough(subject, kindAlias);
  if (kindModule === module) return through;
  const path = importAliasPath(kindModule, module, aliasesByModule);
  return path ? [...through, ...path] : undefined;
}

const atInstance = new WeakMap<object, Map<string, ResourceManifest>>();

/**
 * `declarer` as read in the instance of its module `subject` reaches — the same
 * object for the same instance, so what is memoised per caller is shared. A
 * declarer of the analysed modules, one already stamped with its instance, or
 * one `subject` decides no instance of, is itself.
 */
export function declarerAtInstance(
  declarer: ResourceManifest,
  subject: ResourceManifest,
  rootModules: ReadonlySet<string>,
  aliases: AliasResolver,
  aliasesByModule: ReadonlyMap<string, AliasResolver>,
): ResourceManifest {
  const module = (declarer.metadata as { module?: unknown } | undefined)?.module;
  if (typeof module !== "string" || rootModules.has(module) || importPathOf(declarer) !== undefined) return declarer;
  const path = instanceThroughKind(subject, module, aliases, aliasesByModule);
  return path === undefined ? declarer : readAt(declarer, path);
}

/** `declarer` stamped with the instance at `path`, one object per instance. */
function readAt(declarer: ResourceManifest, path: readonly string[]): ResourceManifest {
  let byPath = atInstance.get(declarer);
  if (!byPath) atInstance.set(declarer, (byPath = new Map()));
  const key = path.join("/");
  let read = byPath.get(key);
  if (!read) {
    read = { ...declarer, metadata: { ...declarer.metadata, importPath: [...path] } as ResourceManifest["metadata"] };
    byPath.set(key, read);
  }
  return read;
}

/** The alias tables a written name is read in. */
export interface ImportTables {
  readonly aliases: AliasResolver;
  readonly aliasesByModule: ReadonlyMap<string, AliasResolver>;
}

/** Where a document stands: the module writing it, and the instance of that
 *  module it is read in — undefined where nothing written tells which. */
export interface Standing {
  readonly module: string | undefined;
  readonly path: readonly string[] | undefined;
}

const tableOf = (module: string | undefined, { aliases, aliasesByModule }: ImportTables): AliasResolver =>
  moduleAliasScope({ module }, aliases, aliasesByModule);

/** Where the owner of the kind `kind`, written by a document standing at `at`,
 *  stands: through the alias written, then through the one alias of each module
 *  on the way re-exporting it. */
function kindOwnerFrom(kind: string, at: Standing, tables: ImportTables): { readonly canonical: string; readonly standing: Standing } | undefined {
  let table = tableOf(at.module, tables);
  const canonical = table.resolveKind(kind);
  const dot = kind.indexOf(".");
  if (canonical === undefined || dot <= 0) return undefined;
  const owner = canonical.slice(0, canonical.lastIndexOf("."));
  const suffix = kind.slice(dot);
  let alias = kind.slice(0, dot);
  let { path } = at;
  const crossed = new Set<string>();
  for (;;) {
    const target = table.moduleForAlias(alias);
    if (target === undefined || crossed.has(target)) return { canonical, standing: { module: owner, path: undefined } };
    crossed.add(target);
    if (target !== table.moduleForAlias("Self")) path = path && [...path, alias];
    if (target === owner) return { canonical, standing: { module: owner, path } };
    table = tableOf(target, tables);
    const onward = table.knownAliases().filter((each) => table.moduleForAlias(each) !== target && table.resolveKind(`${each}${suffix}`) === canonical);
    if (onward.length !== 1) return { canonical, standing: { module: owner, path: undefined } };
    alias = onward[0]!;
  }
}

/** The definitions `subject`, a declaration standing at `at`, is of — its kind,
 *  then each parent along `extends` — each as its module writes it, and where
 *  it stands: through the alias each `kind:` and `extends:` is written with. */
export function* kindDocumentsAlong(
  subject: ResourceManifest,
  at: Standing,
  defs: { resolve(kind: string): ResourceDefinition | undefined; documentOf(definition: ResourceDefinition): ResourceDefinition },
  tables: ImportTables,
): Generator<{ readonly definition: ResourceDefinition; readonly document: ResourceDefinition; readonly standing: Standing }> {
  let kind: unknown = subject.kind;
  let standing = at;
  const seen = new Set<ResourceDefinition>();
  while (typeof kind === "string") {
    const owner = kindOwnerFrom(kind, standing, tables);
    const definition = owner && defs.resolve(owner.canonical);
    if (!definition || seen.has(definition)) return;
    seen.add(definition);
    const document = defs.documentOf(definition);
    standing = owner.standing;
    yield { definition, document, standing };
    kind = (document as { extends?: unknown }).extends;
  }
}

/**
 * `definition`, one `subject` is of — its kind, or a parent along `extends` —
 * as read in the instance of its module the written names lead to, like
 * {@link declarerAtInstance}: through the alias each `kind:` and `extends:` is
 * written with, so a library two imports reach, or a kind another re-exports,
 * is told apart.
 */
export function definitionAtInstance(
  definition: ResourceManifest,
  subject: ResourceManifest,
  rootModules: ReadonlySet<string>,
  defs: Parameters<typeof kindDocumentsAlong>[2],
  tables: ImportTables,
): ResourceManifest {
  const moduleOf = (m: ResourceManifest) => (m.metadata as { module?: string } | undefined)?.module;
  const declaring = moduleOf(definition);
  if (declaring === undefined || rootModules.has(declaring) || importPathOf(definition) !== undefined) return definition;
  const module = moduleOf(subject);
  const own = module === undefined || rootModules.has(module);
  for (const along of kindDocumentsAlong(subject, { module, path: importPathOf(subject) ?? (own ? [] : undefined) }, defs, tables)) {
    if ((along.definition as unknown) === definition) return along.standing.path ? readAt(definition, along.standing.path) : definition;
  }
  return definition;
}

/** Where the module declaring the named shape `typeName`, reached through
 *  `alias` as a document standing at `at` writes it, stands; undefined for an
 *  alias its module does not import. */
export function shapeOwnerFrom(alias: string, typeName: string, at: Standing, tables: ImportTables): Standing | undefined {
  const table = tableOf(at.module, tables);
  const target = table.moduleForAlias(alias);
  const module = table.declaringModule(alias, typeName);
  if (target === undefined || module === undefined) return undefined;
  if (target === table.moduleForAlias("Self")) return { module, path: at.path };
  const rest = target === module ? [] : importAliasPath(target, module, tables.aliasesByModule);
  return { module, path: at.path && rest && [...at.path, alias, ...rest] };
}

/** A named shape a document writes the name of through an import alias. */
interface AliasedShapeName {
  readonly alias: string;
  readonly name: string;
}

/** Every name `document` writes through an import alias in a form a named shape
 *  is referenced by: `!ref <Alias>.<Type>` and `telo://<Alias>/<Type>`. */
export function shapeNamesThroughAliases(document: object): readonly AliasedShapeName[] {
  const out: AliasedShapeName[] = [];
  const seen = new Set<object>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    const target = refSentinelTarget(node) ?? (isResolvedReference(node) ? node : undefined);
    if (target) {
      if (target.alias !== undefined && target.alias !== "Self") out.push({ alias: target.alias, name: target.name });
      return;
    }
    if (isTaggedSentinel(node)) return;
    const { $ref } = node as { $ref?: unknown };
    const written = parseTeloTypeRef((authoredSchemaRef(node) ?? (typeof $ref === "string" ? $ref : "")).split("#")[0]);
    if (written && written.authority !== "Self") out.push({ alias: written.authority, name: written.typeName });
    for (const [key, child] of Object.entries(node)) if (key !== "metadata") visit(child);
  };
  visit(document);
  return out;
}

/** {@link shapeNamesThroughAliases} of each kind document, which nothing writes to. */
const namesOfDocuments = new WeakMap<object, readonly AliasedShapeName[]>();

/** The instance of `shapeModule` the kinds of `subject` read its shape
 *  `typeName` in: the one its kind's `extends:` chain, or an alias a definition
 *  on it names the shape through, leads to. Undefined where they lead to none,
 *  or to several. */
export function shapeInstanceThroughKinds(
  subject: ResourceManifest,
  shapeModule: string,
  typeName: string,
  defs: Parameters<typeof kindDocumentsAlong>[2],
  tables: ImportTables,
): readonly string[] | undefined {
  const at: Standing = { module: (subject.metadata as { module?: string } | undefined)?.module, path: importPathOf(subject) ?? [] };
  const found = new Map<string, readonly string[] | undefined>();
  const add = (path: readonly string[] | undefined) => found.set(JSON.stringify(path ?? null), path);
  for (const { document, standing } of kindDocumentsAlong(subject, at, defs, tables)) {
    if (standing.module === shapeModule) {
      add(standing.path);
      break;
    }
    let names = namesOfDocuments.get(document);
    if (!names) namesOfDocuments.set(document, (names = shapeNamesThroughAliases(document)));
    for (const { alias, name } of names) {
      if (name !== typeName) continue;
      const owner = shapeOwnerFrom(alias, name, standing, tables);
      if (owner?.module === shapeModule) add(owner.path);
    }
  }
  return found.size === 1 ? [...found.values()][0] : undefined;
}
