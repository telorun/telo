/**
 * Where the instances of the module contexts stand, for a restart in place: the
 * same place holds an instance before the restart and another one after it.
 */
import { acquiresAtInitOf } from "@telorun/analyzer";
import type { ResourceInstance } from "@telorun/sdk";
import { declarationScopeOf } from "./declaration-scope.js";
import type { EvaluationContext } from "./evaluation-context.js";
import { holderOf, type Holder } from "./holder.js";
import { outermostDeclarationOf } from "./instance-declaration.js";
import { roleOfInstance } from "./instance-entry-point.js";
import { ModuleContext } from "./module-context.js";
import { templateBodyOf } from "./template-body-contexts.js";

export interface StandingInstance {
  readonly context: ModuleContext;
  readonly name: string;
  readonly instance: ResourceInstance;
}

/** The instance `name` of `context` and, of an import, every instance of its
 *  library's own and of the libraries beneath it. */
export function instancesUnder(context: ModuleContext, name: string, seen = new Set<object>()): StandingInstance[] {
  const instance = context.resourceInstances.get(name)?.instance;
  if (!instance || context.isBorrowed(name)) return [];
  const library = context.importedLibrary(name);
  if (!library || seen.has(library)) return [{ context, name, instance }];
  seen.add(library);
  return [{ context, name, instance }, ...[...library.resourceInstances.keys()].flatMap((each) => instancesUnder(library, each, seen))];
}

/** What stands in `context` itself, by name, with whom it runs for. */
export function instancesOf(context: ModuleContext): { name: string; instance: ResourceInstance; holder: Holder | undefined }[] {
  return [...context.resourceInstances].flatMap(([name, { instance }]) =>
    context.isBorrowed(name) ? [] : [{ name, instance, holder: holderOf(instance) }],
  );
}

/** Whether a module declares what `instance` was created as — rather than a
 *  scope run's member, or an entry of a template's body. */
export function declaredByModule(instance: object): boolean {
  const declaration = outermostDeclarationOf(instance);
  return declaration !== undefined && declarationScopeOf(declaration) instanceof ModuleContext;
}

/** Whether a `targets:` entry, or a controller, started `instance`. */
export function wasStarted(instance: ResourceInstance): boolean {
  return (holderOf(instance)?.reaches.length ?? 0) > 0;
}

/** Whether no second instance may be built beside `instance`: it acquires as it
 *  initializes, it was started, or it holds one that does or was. */
export function standsAlone(instance: ResourceInstance): boolean {
  if (acquiresAtInitOf(roleOfInstance(instance)) || wasStarted(instance)) return true;
  const body: EvaluationContext | undefined = templateBodyOf(instance) as EvaluationContext | undefined;
  return body !== undefined && [...body.resourceInstances.values()].some((held) => standsAlone(held.instance));
}
