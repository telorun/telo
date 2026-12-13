import type { AnalysisRegistry } from "@telorun/analyzer";

/** Entries kept; the oldest read goes first. */
const CAPACITY = 512;

const cache = new Map<string, Record<string, unknown> | undefined>();

/**
 * `registry.newDeclaration(kind, schema)`, kept across analyses. The answer is
 * judged against the registry's effective schema of the kind and composed from
 * `schema`, which links in every named shape the kind reads, so both texts and
 * the kind key it exactly and a fresh registry over unchanged kinds costs nothing.
 * A named shape whose content an import's input decides is linked as written, so
 * flipping that input alone does not change the key.
 */
export function cachedNewDeclaration(
  registry: AnalysisRegistry,
  kind: string,
  schema: Record<string, any>,
): Record<string, unknown> | undefined {
  const key = JSON.stringify([kind, schema, registry.effectiveKind(kind)?.schema ?? null]);
  if (cache.has(key)) {
    const known = cache.get(key);
    cache.delete(key);
    cache.set(key, known);
    return known;
  }
  const composed = registry.newDeclaration(kind, schema);
  cache.set(key, composed);
  if (cache.size > CAPACITY) cache.delete(cache.keys().next().value!);
  return composed;
}
