import type { InvokeContext } from "@telorun/sdk";
import { resolveRoleGrants, permissionsWithin, type EffectiveSources } from "./effective-permissions.js";
import type { RoleLookup } from "./lookup-contract.js";
import { isRoleStore, isStoredRole, type RoleStore, type StoredRole } from "./role-store-contract.js";
import { callStore, storeInconsistent } from "./store-failure.js";

/** A role of a policy, as the policy resolves its name. */
export interface PolicyRole {
  readonly name: string;
  /** The permissions it grants under the policy, inside its catalog, in name order. */
  readonly permissions: readonly string[];
  readonly description: string | null;
  /** The lookup that decides the name. */
  readonly lookup: RoleLookup;
}

export type RolePage =
  | { readonly outcome: "page"; readonly roles: readonly StoredRole[]; readonly next?: string }
  | { readonly outcome: "cursorInvalid" };

/** One page of a role store's own rows, held to the store contract. */
export async function readRolePage(
  describe: string,
  store: RoleStore,
  request: { limit: number; after?: string },
  ctx?: InvokeContext,
): Promise<RolePage> {
  const page = await callStore(describe, () => store.listRoles(request, ctx));
  if (page?.outcome === "cursorInvalid") return page;
  if (
    page?.outcome !== "page" ||
    !Array.isArray(page.roles) ||
    page.roles.length > request.limit ||
    !page.roles.every(isStoredRole) ||
    (page.next !== undefined && typeof page.next !== "string")
  ) {
    throw storeInconsistent(describe, `${JSON.stringify(page)} for a listing`);
  }
  return page;
}

const PAGE = 1000;

async function storedRoles(describe: string, store: RoleStore, ctx?: InvokeContext): Promise<StoredRole[]> {
  const roles: StoredRole[] = [];
  let after: string | undefined;
  do {
    const page = await readRolePage(describe, store, { limit: PAGE, ...(after === undefined ? {} : { after }) }, ctx);
    // The tail is the one this store just answered, so it can neither refuse it nor repeat it.
    if (page.outcome !== "page" || (page.next !== undefined && page.next === after)) {
      throw storeInconsistent(describe, "a tail of its own that it cannot continue from, for a listing");
    }
    roles.push(...page.roles);
    after = page.next;
  } while (after !== undefined);
  return roles;
}

/**
 * Every role of the sources' lookups, declared and stored, lookup by lookup in their
 * order; the first holding a name decides it. A lookup that lists nothing (neither
 * `declaredRoles()` nor a role store) still shadows the names it holds, so it is asked
 * about the names the lookups after it list.
 */
export async function listPolicyRoles(sources: EffectiveSources, ctx?: InvokeContext): Promise<readonly PolicyRole[]> {
  const listed: (readonly { name: string; description: string | null }[] | undefined)[] = [];
  for (const lookup of sources.roles) {
    if (lookup.declaredRoles) listed.push(lookup.declaredRoles());
    else if (isRoleStore(lookup)) listed.push(await storedRoles(sources.describe, lookup, ctx));
    else listed.push(undefined);
  }

  const roles: PolicyRole[] = [];
  const taken = new Set<string>();
  for (const [index, lookup] of sources.roles.entries()) {
    const own = listed[index];
    const candidates = own ?? listed.slice(index + 1).flatMap((later) => later ?? []);
    const open = new Map<string, string | null>();
    for (const role of candidates) {
      // A lookup that lists nothing knows no description of the roles it holds.
      if (!taken.has(role.name) && !open.has(role.name)) open.set(role.name, own ? role.description : null);
    }
    if (open.size === 0) continue;
    // Asked of this lookup alone, so the grants are the ones the policy's decision reads.
    const granted = await resolveRoleGrants({ ...sources, roles: [lookup] }, open.keys(), ctx);
    for (const [name, description] of open) {
      const permissions = granted.get(name);
      if (permissions === undefined) continue;
      taken.add(name);
      roles.push({ name, permissions: permissionsWithin(sources.catalog, permissions), description, lookup });
    }
  }
  return roles;
}
