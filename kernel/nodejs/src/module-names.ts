import type { KindSpelling } from "@telorun/analyzer";

/**
 * A kind spelling outside every module's alias table: it spells no kind through
 * an import, and names each module identity by the name `registry` records —
 * how a kernel message names a canonical kind, since a module's identity is
 * never shown.
 */
export function registryKindNames(registry: { moduleNameOf(identity: string): string }): KindSpelling {
  return { spellKind: () => undefined, moduleNameOf: (identity) => registry.moduleNameOf(identity) };
}
