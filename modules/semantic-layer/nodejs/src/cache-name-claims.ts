import { InvokeError } from "@telorun/sdk";

interface Claim {
  readonly owner: object;
  readonly describe: string;
}

/**
 * The cache names claimed on each store — the runtime twin of `SEMANTIC_LAYER_CACHE_NAME_DUPLICATE`.
 * Keyed on the store instance, it also sees what no rule can: one library imported twice over one
 * store. It holds this process's datasets only.
 */
const claims = new WeakMap<object, Map<string, Claim>>();

/** Claims `name` on `store` for `owner`; the returned closure releases it. */
export function claimCacheName(store: object, name: string, owner: object, describe: string): () => void {
  let names = claims.get(store);
  if (!names) claims.set(store, (names = new Map()));
  const existing = names.get(name);
  if (existing && existing.owner !== owner) {
    throw new InvokeError(
      "ERR_SEMANTIC_LAYER_CACHE_NAME_DUPLICATE",
      `${describe} keeps its answers under the name '${name}' on its store, which ${existing.describe} already does. ` +
        "Each would be answered with the other's rows — give each a 'cache.name' of its own.",
      { name },
    );
  }
  names.set(name, { owner, describe });
  return () => {
    if (names.get(name)?.owner === owner) names.delete(name);
  };
}
