import type { AliasResolver } from "./alias-resolver.js";
import type { DefinitionRegistry } from "./definition-registry.js";
import { definitionInScope } from "./module-alias-scope.js";

const scopeFieldsByDefinition = new WeakMap<object, readonly string[]>();

/** The top-level fields a declaration of `holder`'s kind declares a scope at
 *  (`x-telo-scope`), its kind read in the module that declared it. */
export function scopeFieldsOf(
  defs: DefinitionRegistry,
  holder: { readonly kind: unknown; readonly metadata: unknown },
  aliases: AliasResolver,
  aliasesByModule: Map<string, AliasResolver>,
): readonly string[] {
  if (typeof holder.kind !== "string") return [];
  const definition = definitionInScope(defs, holder.kind, holder.metadata as Record<string, unknown> | undefined, aliases, aliasesByModule);
  if (!definition) return [];
  let known = scopeFieldsByDefinition.get(definition as unknown as object);
  if (!known) {
    const schema = defs.effectiveSchemaOf(definition) as Record<string, any> | undefined;
    const properties = (schema?.properties ?? {}) as Record<string, unknown>;
    known = Object.keys(properties).filter((field) => {
      const node = properties[field];
      return !!node && typeof node === "object" && "x-telo-scope" in node;
    });
    scopeFieldsByDefinition.set(definition as unknown as object, known);
  }
  return known;
}
