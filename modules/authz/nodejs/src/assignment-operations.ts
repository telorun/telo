import { InvokeError, type InvokeContext, type ResourceContext, type ResourceInstance } from "@telorun/sdk";
import { cursorBinding, cursorInvalid, decodeCursor, encodeCursor, pageLimit } from "./cursor-envelope.js";
import type { AdministeredPolicy } from "./effective-permissions.js";
import {
  isAssignmentStore,
  isStoredAssignment,
  type AssignmentFilter,
  type AssignmentStore,
  type StoredAssignment,
} from "./assignment-store-contract.js";
import type { Actor } from "./role-store-contract.js";
import {
  ERR_AUTHZ_ROLE_NOT_FOUND,
  actorOf,
  assertStoreInPolicy,
  boundStoreName,
  describeOperation,
  refuseBeyondHeld,
  refuseBeyondRole,
  resolvePolicy,
  type OperationResource,
} from "./store-operation.js";
import { callStore, storeInconsistent } from "./store-failure.js";

/** An assignment as an operation reports it. */
export function assignmentRecord(row: StoredAssignment) {
  return {
    issuer: row.issuer,
    subject: row.subject,
    role: row.role,
    createdAt: row.createdAt,
    createdBy: actorOf(row.createdBy),
  };
}

interface Bound {
  readonly describe: string;
  readonly store: AssignmentStore;
  readonly policy: AdministeredPolicy | undefined;
}

function bind(kind: string, resource: OperationResource, ctx: ResourceContext, bounded: boolean): Bound {
  const describe = describeOperation(kind, resource);
  const store = ctx.resolveRef(resource.store, isAssignmentStore, () => `${describe}: 'store'`, "Authz.AssignmentStore");
  if (!bounded) return { describe, store, policy: undefined };
  const policy = resolvePolicy(resource, ctx, describe);
  assertStoreInPolicy(describe, store, policy.assignmentLookups(), "assignments");
  return { describe, store, policy };
}

abstract class AssignmentOperation implements ResourceInstance {
  constructor(protected readonly bound: Bound) {}
  snapshot(): Record<string, unknown> {
    return {};
  }
}

interface RowInputs {
  issuer: string | null;
  subject: string;
  role: string;
}

class Assign extends AssignmentOperation {
  async invoke(inputs: RowInputs & { by: Actor }, invokeCtx?: InvokeContext) {
    const { describe, store, policy } = this.bound;
    const by = actorOf(inputs.by);
    // A role no lookup of the policy holds is refused, so a limited administrator
    // cannot assign an unknown name and inherit whatever is later created under it.
    const granted = await policy!.grantsOf(inputs.role, invokeCtx);
    if (granted === null) {
      throw new InvokeError(
        ERR_AUTHZ_ROLE_NOT_FOUND,
        `${describe}: no role lookup of the policy holds a role "${inputs.role}".`,
      );
    }
    await refuseBeyondHeld(describe, policy!, by, granted, invokeCtx);
    const answer = await callStore(describe, () =>
      store.assign({ issuer: inputs.issuer, subject: inputs.subject, role: inputs.role, by }, invokeCtx),
    );
    if (answer?.outcome === "assigned") return { assigned: true };
    if (answer?.outcome === "held") return { assigned: false };
    throw storeInconsistent(describe, `${JSON.stringify(answer)} for an assign`);
  }
}

class Unassign extends AssignmentOperation {
  async invoke(inputs: RowInputs & { by: Actor }, invokeCtx?: InvokeContext) {
    const { describe, store, policy } = this.bound;
    // A role no lookup holds grants nothing, so its leftover assignments can always go.
    const granted = await policy!.grantsOf(inputs.role, invokeCtx);
    if (granted !== null) await refuseBeyondRole(policy!, actorOf(inputs.by), inputs.role, granted, invokeCtx);
    const answer = await callStore(describe, () =>
      store.unassign({ issuer: inputs.issuer, subject: inputs.subject, role: inputs.role }, invokeCtx),
    );
    if (answer?.outcome === "unassigned") return { unassigned: true };
    if (answer?.outcome === "absent") return { unassigned: false };
    throw storeInconsistent(describe, `${JSON.stringify(answer)} for an unassign`);
  }
}

interface ListInputs {
  issuer?: string | null;
  subject?: string;
  role?: string;
  limit?: number | bigint;
  cursor?: string | null;
}

class ListAssignments extends AssignmentOperation {
  private readonly storeName: string;

  constructor(bound: Bound) {
    super(bound);
    this.storeName = boundStoreName(bound.store, bound.describe);
  }

  async invoke(inputs: ListInputs, invokeCtx?: InvokeContext) {
    const { describe, store } = this.bound;
    const filter: AssignmentFilter = {
      ...(inputs.issuer === undefined ? {} : { issuer: inputs.issuer }),
      ...(inputs.subject === undefined ? {} : { subject: inputs.subject }),
      ...(inputs.role === undefined ? {} : { role: inputs.role }),
    };
    // JSON drops an absent member and keeps a null issuer, so "any issuer" and
    // "this application's own" bind differently.
    const binding = cursorBinding(["Authz.ListAssignments", this.storeName, filter]);
    const limit = pageLimit(inputs.limit);
    let after: string | undefined;
    if (inputs.cursor !== undefined && inputs.cursor !== null) {
      after = decodeCursor(inputs.cursor, binding);
      if (after === undefined) throw cursorInvalid(describe, "these assignments");
    }
    const page = await callStore(describe, () =>
      store.listAssignments({ filter, limit, ...(after === undefined ? {} : { after }) }, invokeCtx),
    );
    if (page?.outcome === "cursorInvalid") throw cursorInvalid(describe, "these assignments");
    if (
      page?.outcome !== "page" ||
      !Array.isArray(page.assignments) ||
      page.assignments.length > limit ||
      !page.assignments.every(isStoredAssignment) ||
      (page.next !== undefined && typeof page.next !== "string")
    ) {
      throw storeInconsistent(describe, `${JSON.stringify(page)} for a listing`);
    }
    return {
      assignments: page.assignments.map(assignmentRecord),
      next: page.next === undefined ? null : encodeCursor(binding, page.next),
    };
  }
}

export async function createAssign(resource: OperationResource, ctx: ResourceContext) {
  return new Assign(bind("Authz.Assign", resource, ctx, true));
}
export async function createUnassign(resource: OperationResource, ctx: ResourceContext) {
  return new Unassign(bind("Authz.Unassign", resource, ctx, true));
}
export async function createListAssignments(resource: OperationResource, ctx: ResourceContext) {
  return new ListAssignments(bind("Authz.ListAssignments", resource, ctx, false));
}
