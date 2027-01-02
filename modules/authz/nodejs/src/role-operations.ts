import { InvokeError, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { cursorBinding, cursorInvalid, decodeCursor, encodeCursor, pageLimit } from "./cursor-envelope.js";
import type { AdministeredPolicy } from "./effective-permissions.js";
import {
  isRoleStore,
  isStoredRole,
  type Actor,
  type RoleStore,
  type StoredRole,
} from "./role-store-contract.js";
import {
  ERR_AUTHZ_ROLE_EXISTS,
  ERR_AUTHZ_ROLE_NOT_FOUND,
  actorOf,
  assertStoreInPolicy,
  boundStoreName,
  describeOperation,
  refuseBeyondHeld,
  refuseBeyondRole,
  refuseUnknownPermissions,
  resolvePolicy,
  sortedUnique,
  type OperationResource,
} from "./store-operation.js";
import { readRolePage } from "./role-listing.js";
import { callStore, storeInconsistent } from "./store-failure.js";

/** A role as an operation reports it. */
export function roleRecord(role: StoredRole) {
  return {
    name: role.name,
    permissions: [...role.permissions],
    description: role.description,
    createdAt: role.createdAt,
    updatedAt: role.updatedAt,
    createdBy: actorOf(role.createdBy),
    updatedBy: actorOf(role.updatedBy),
  };
}

function resolveStore(resource: OperationResource, ctx: ResourceContext, describe: string): RoleStore {
  return ctx.resolveRef(resource.store, isRoleStore, () => `${describe}: 'store'`, "Authz.RoleStore");
}

interface Bound {
  readonly describe: string;
  readonly store: RoleStore;
  readonly policy: AdministeredPolicy | undefined;
}

function bind(kind: string, resource: OperationResource, ctx: ResourceContext, bounded: boolean): Bound {
  const describe = describeOperation(kind, resource);
  const store = resolveStore(resource, ctx, describe);
  if (!bounded) return { describe, store, policy: undefined };
  const policy = resolvePolicy(resource, ctx, describe);
  assertStoreInPolicy(describe, store, policy.roleLookups(), "roles");
  return { describe, store, policy };
}

function permissionCatalog(bound: Bound): Promise<readonly string[]> {
  return callStore(bound.describe, async () => bound.store.permissionNames());
}

function expectRole(bound: Bound, answer: unknown, name: string, what: string): StoredRole {
  const role = (answer as { role?: unknown }).role;
  if (!isStoredRole(role) || role.name !== name) {
    throw storeInconsistent(bound.describe, `${JSON.stringify(answer)} for ${what}`);
  }
  return role;
}

function notFound(describe: string, name: string): InvokeError {
  return new InvokeError(ERR_AUTHZ_ROLE_NOT_FOUND, `${describe}: the store holds no role "${name}".`);
}

/** The store's own row of `name`; null when it holds none. */
async function ownRole(bound: Bound, name: string, invokeCtx?: InvokeContext): Promise<StoredRole | null> {
  const { describe, store } = bound;
  const answer = await callStore(describe, () => store.getRole(name, invokeCtx));
  if (answer?.outcome === "absent") return null;
  if (answer?.outcome !== "found") throw storeInconsistent(describe, `${JSON.stringify(answer)} for a read`);
  return expectRole(bound, answer, name, "a read");
}

abstract class RoleOperation implements ResourceInstance {
  constructor(protected readonly bound: Bound) {}
  snapshot(): Record<string, unknown> {
    return {};
  }
}

interface CreateInputs {
  name: string;
  permissions: string[];
  description?: string | null;
  by: Actor;
}

class CreateRole extends RoleOperation {
  async invoke(inputs: CreateInputs, invokeCtx?: InvokeContext) {
    const { describe, store, policy } = this.bound;
    const permissions = sortedUnique(inputs.permissions);
    const by = actorOf(inputs.by);
    refuseUnknownPermissions(describe, await permissionCatalog(this.bound), permissions);
    await refuseBeyondHeld(describe, policy!, by, permissions, invokeCtx);
    // Whatever their order, a lookup holding the name would shadow the row or be shadowed by it.
    if ((await policy!.grantsOf(inputs.name, invokeCtx)) !== null) {
      throw new InvokeError(ERR_AUTHZ_ROLE_EXISTS, `${describe}: a role lookup of the policy already holds a role "${inputs.name}".`);
    }
    const answer = await callStore(describe, () =>
      store.createRole({ name: inputs.name, permissions, description: inputs.description ?? null, by }, invokeCtx),
    );
    if (answer?.outcome === "taken") {
      throw new InvokeError(ERR_AUTHZ_ROLE_EXISTS, `${describe}: the store already holds a role "${inputs.name}".`);
    }
    if (answer?.outcome !== "created") throw storeInconsistent(describe, `${JSON.stringify(answer)} for a create`);
    return roleRecord(expectRole(this.bound, answer, inputs.name, "a create"));
  }
}

class GetRole extends RoleOperation {
  async invoke(inputs: { name: string }, invokeCtx?: InvokeContext) {
    const role = await ownRole(this.bound, inputs.name, invokeCtx);
    if (role === null) throw notFound(this.bound.describe, inputs.name);
    return roleRecord(role);
  }
}

interface UpdateInputs {
  name: string;
  permissions?: string[];
  description?: string | null;
  by: Actor;
}

class UpdateRole extends RoleOperation {
  async invoke(inputs: UpdateInputs, invokeCtx?: InvokeContext) {
    const { describe, store, policy } = this.bound;
    const by = actorOf(inputs.by);
    const permissions = inputs.permissions === undefined ? undefined : sortedUnique(inputs.permissions);
    if (permissions !== undefined) {
      refuseUnknownPermissions(describe, await permissionCatalog(this.bound), permissions);
      const current = await ownRole(this.bound, inputs.name, invokeCtx);
      if (current === null) throw notFound(describe, inputs.name);
      // What the change takes out of the role is bounded as what it leaves in.
      const touched = policy!.withinCatalog([...permissions, ...current.permissions]);
      await refuseBeyondRole(policy!, by, inputs.name, touched, invokeCtx);
    }
    const answer = await callStore(describe, () =>
      store.updateRole(
        {
          name: inputs.name,
          by,
          ...(permissions === undefined ? {} : { permissions }),
          ...(inputs.description === undefined ? {} : { description: inputs.description }),
        },
        invokeCtx,
      ),
    );
    if (answer?.outcome === "absent") throw notFound(describe, inputs.name);
    if (answer?.outcome !== "updated") throw storeInconsistent(describe, `${JSON.stringify(answer)} for an update`);
    return roleRecord(expectRole(this.bound, answer, inputs.name, "an update"));
  }
}

class DeleteRole extends RoleOperation {
  async invoke(inputs: { name: string; by: Actor }, invokeCtx?: InvokeContext) {
    const { describe, store, policy } = this.bound;
    const current = await ownRole(this.bound, inputs.name, invokeCtx);
    if (current === null) return { deleted: false };
    const granted = policy!.withinCatalog(current.permissions);
    await refuseBeyondRole(policy!, actorOf(inputs.by), inputs.name, granted, invokeCtx);
    const answer = await callStore(describe, () => store.deleteRole(inputs.name, invokeCtx));
    if (answer?.outcome === "deleted") return { deleted: true };
    if (answer?.outcome === "absent") return { deleted: false };
    throw storeInconsistent(describe, `${JSON.stringify(answer)} for a delete`);
  }
}

class ListRoles extends RoleOperation {
  private readonly binding: string;

  constructor(bound: Bound, private readonly kind: string) {
    super(bound);
    this.binding = cursorBinding([kind, boundStoreName(bound.store, bound.describe)]);
  }

  async invoke(inputs: { limit?: number | bigint; cursor?: string | null }, invokeCtx?: InvokeContext) {
    const { describe, store } = this.bound;
    const limit = pageLimit(inputs.limit);
    let after: string | undefined;
    if (inputs.cursor !== undefined && inputs.cursor !== null) {
      after = decodeCursor(inputs.cursor, this.binding);
      if (after === undefined) throw cursorInvalid(describe, "this store's roles");
    }
    const page = await readRolePage(describe, store, { limit, ...(after === undefined ? {} : { after }) }, invokeCtx);
    if (page.outcome === "cursorInvalid") throw cursorInvalid(describe, "this store's roles");
    return {
      roles: page.roles.map(roleRecord),
      next: page.next === undefined ? null : encodeCursor(this.binding, page.next),
    };
  }
}

export async function createRole(resource: OperationResource, ctx: ResourceContext) {
  return new CreateRole(bind("Authz.CreateRole", resource, ctx, true));
}
export async function createGetRole(resource: OperationResource, ctx: ResourceContext) {
  return new GetRole(bind("Authz.GetRole", resource, ctx, false));
}
export async function createUpdateRole(resource: OperationResource, ctx: ResourceContext) {
  return new UpdateRole(bind("Authz.UpdateRole", resource, ctx, true));
}
export async function createDeleteRole(resource: OperationResource, ctx: ResourceContext) {
  return new DeleteRole(bind("Authz.DeleteRole", resource, ctx, true));
}
export async function createListRoles(resource: OperationResource, ctx: ResourceContext) {
  return new ListRoles(bind("Authz.ListRoles", resource, ctx, false), "Authz.ListRoles");
}
