import type { ParsedManifest, Workspace } from "../model";

/** `extends: <Alias>.<Kind>` → the module that owns the target and the kind
 *  name, resolved in the DECLARING module's own alias table (`Self` being that
 *  module). Undefined when the prefix resolves to nothing — a `Telo.*` built-in
 *  owns no module, and neither does an import the workspace could not load. */
export function resolveExtendsTarget(
  workspace: Workspace,
  declaring: ParsedManifest,
  extendsField: unknown,
): { module: ParsedManifest; kindName: string } | undefined {
  if (typeof extendsField !== "string") return undefined;
  const dot = extendsField.indexOf(".");
  if (dot === -1) return undefined;
  const alias = extendsField.slice(0, dot);
  const kindName = extendsField.slice(dot + 1);

  if (alias === "Self") return { module: declaring, kindName };

  const target = declaring.imports.find((i) => i.name === alias)?.resolvedPath;
  const targetModule = target ? workspace.modules.get(target) : undefined;
  return targetModule ? { module: targetModule, kindName } : undefined;
}
