import type { RefResolver } from "../../resource-schema-form/ref-candidates";

/** Every name a reference may be written with, mapped to the kind it names:
 *  the module's own resources, and each imported instance as `<alias>.<name>`
 *  from the resolver's `importedInstances` — the pool the picker offers. */
export function declaredReferences(
  own: Iterable<{ name: string; kind: string }>,
  resolver: RefResolver | null,
): Map<string, string> {
  const names = new Map<string, string>();
  for (const resource of own) names.set(resource.name, resource.kind);
  for (const instance of resolver?.importedInstances?.() ?? []) {
    if (!names.has(instance.name)) names.set(instance.name, instance.kind);
  }
  return names;
}
