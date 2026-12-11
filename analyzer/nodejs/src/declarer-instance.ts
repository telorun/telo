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
import type { ResourceManifest } from "@telorun/sdk";
import type { AliasResolver } from "./alias-resolver.js";
import { moduleAliasScope } from "./module-alias-scope.js";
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
  if (path === undefined) return declarer;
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
