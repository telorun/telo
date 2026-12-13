import { checkName } from "@telorun/analyzer";
import type { ParsedManifest } from "./model";
import { moduleDeclarationOptions } from "./components/resource-schema-form/module-declarations";

/**
 * The name a newly-declared resource is offered.
 *
 * One rule, because two surfaces now name resources — creating one to fill an
 * empty ref slot, and extracting one out of an inline declaration — and a
 * second spelling would offer `crudResource` in one and `CrudResource` in the
 * other for the same kind. Case follows what the name DENOTES: a `Telo.Type`
 * instance names a shape, everything else names a value (`Ai.Tools` → `tools`).
 * Only the first character moves, which is also all the naming check reads: the
 * rest may be an acronym (`SQL`, `AI`) that lowercasing whole would mangle.
 */
export function resourceNameBase(kind: string, capability: string | undefined): string {
  const kindName = kind.includes(".") ? kind.slice(kind.lastIndexOf(".") + 1) : kind;
  if (capability === "Telo.Type") return kindName;
  return kindName.charAt(0).toLowerCase() + kindName.slice(1);
}

/**
 * The base name, suffixed `1`, `2`, … until it collides with nothing in `taken`
 * and passes the analyzer's naming check at the level its capability implies.
 */
export function suggestedResourceName(
  kind: string,
  capability: string | undefined,
  taken: Iterable<string>,
): string {
  const base = resourceNameBase(kind, capability);
  const used = new Set(taken);
  const level = capability === "Telo.Type" ? "type" : "value";
  const free = (name: string) => !used.has(name) && !checkName(name, level, "resource");
  if (free(base)) return base;
  let i = 1;
  while (!free(`${base}${i}`)) i++;
  return `${base}${i}`;
}

/**
 * Every name a new resource of `manifest` may not take: its resources (partials
 * included), the names its needs and resource inputs declare, inline
 * declarations' own names, import aliases and the module's own name.
 */
export function declaredNames(manifest: ParsedManifest): string[] {
  const names = new Set<string>([manifest.metadata.name]);
  for (const imp of manifest.imports) names.add(imp.name);
  for (const declaration of moduleDeclarationOptions(manifest)) names.add(declaration.name);
  const walk = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    const inline = (record.metadata as { name?: unknown } | undefined)?.name;
    if (typeof record.kind === "string" && typeof inline === "string") names.add(inline);
    Object.values(record).forEach(walk);
  };
  for (const r of manifest.resources) {
    names.add(r.name);
    walk(r.fields);
  }
  return [...names];
}
