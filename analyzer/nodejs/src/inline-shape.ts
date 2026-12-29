import type { ResourceDefinition } from "@telorun/sdk";
import type { DefinitionRegistry } from "./definition-registry.js";
import { definitionInScope, type KindResolver } from "./module-alias-scope.js";
import type { RefUse } from "./ref-slot.js";
import { entryPointOf } from "./role-roster.js";

/**
 * Whether what is written inline at a slot of a template body stays there: a
 * `use: schema` slot holding a kind nothing enters, whose shape is read where it
 * is written. Every other inline declaration is a resource of its own, created
 * beside its holder and evaluated by its own kind's rules, so both halves draw
 * it out — the analyzer's normalization and the kernel's expansion of a body.
 */
export function isShapeReadInPlace(
  uses: readonly RefUse[],
  declaration: unknown,
  /** Of the resource holding the slot: its kinds are spelled in that module. */
  holder: { module?: unknown } | undefined,
  registry: Pick<DefinitionRegistry, "resolve" | "effectiveKindOf">,
  aliases: KindResolver | undefined,
  aliasesByModule: ReadonlyMap<string, KindResolver> | undefined,
): boolean {
  if (!uses.includes("schema")) return false;
  const kind = (declaration as { kind?: unknown } | null | undefined)?.kind;
  if (typeof kind !== "string") return false;
  const definition = definitionInScope<ResourceDefinition>(registry, kind, holder, aliases, aliasesByModule);
  return entryPointOf(registry.effectiveKindOf(definition)?.role) === "none";
}
