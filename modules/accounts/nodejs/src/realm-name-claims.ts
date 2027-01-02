import { InvokeError } from "@telorun/sdk";

export const ERR_ACCOUNTS_REALM_NAME_DUPLICATE = "ERR_ACCOUNTS_REALM_NAME_DUPLICATE";

interface Claim {
  readonly owner: object;
  readonly describe: string;
}

/**
 * The names claimed on each invitation store by the realms bound to it — the
 * runtime twin of the `ACCOUNTS_REALM_NAME_DUPLICATE` rule. Keyed on the store
 * INSTANCE, and holding this process's own realms only.
 */
const claims = new WeakMap<object, Map<string, Claim>>();

/** Claims `name` on `store` for `owner`; the returned closure releases it. */
export function claimRealmName(store: object, name: string, owner: object, describe: string): () => void {
  let names = claims.get(store);
  if (!names) claims.set(store, (names = new Map()));
  const existing = names.get(name);
  if (existing && existing.owner !== owner) {
    throw new InvokeError(
      ERR_ACCOUNTS_REALM_NAME_DUPLICATE,
      `${describe} claims the name '${name}' on its invitation store, which ${existing.describe} already claims. ` +
        "Each would replace the other's invitations, and its administrators would see and revoke them — " +
        "give each realm a name of its own.",
      { name },
    );
  }
  names.set(name, { owner, describe });
  return () => {
    if (names.get(name)?.owner === owner) names.delete(name);
  };
}
