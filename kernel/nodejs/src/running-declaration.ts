import { nodeIdFor } from "@telorun/analyzer";
import type { ResourceManifest } from "@telorun/sdk";
import { declarationScopeOf } from "./declaration-scope.js";
import { EvaluationContext } from "./evaluation-context.js";
import { ModuleContext } from "./module-context.js";
import { moduleScopeId } from "./module-scope-id.js";

/**
 * The node id of the module-scope declaration the resource `name` of `context`
 * runs for: the opener's of a context a resource opened (a scope run, a template
 * body), itself otherwise. Undefined for a name no declaration of the context
 * holds.
 */
export function runningIdOf(context: unknown, name: string): string | undefined {
  if (!(context instanceof EvaluationContext)) return undefined;
  if (!(context instanceof ModuleContext)) return context.opener?.id;
  const declaration = context.declaredManifestFor(name);
  return declaration && moduleScopeId(declaration, context.needPath);
}

/** The node id a resource of the root module declared as `declaration` runs under. */
export function rootDeclarationId(declaration: ResourceManifest): string {
  return moduleScopeId(declaration, []);
}

/** The node id a running kernel knows `declaration` by: that of the declaration
 *  it runs for, or its own where the kernel runs none of it (a kind document). */
export function declarationIdOf(declaration: ResourceManifest): string {
  return runningIdOf(declarationScopeOf(declaration), declaration.metadata.name) ?? nodeIdFor(declaration);
}
