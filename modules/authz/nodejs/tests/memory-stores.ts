import { celTimestampFromMillis, isCelTimestamp, stampRefIdentity, type CelTimestamp, type ResourceContext } from "@telorun/sdk";
import type { AssignmentFilter, AssignmentStore, StoredAssignment } from "../src/assignment-store-contract.js";
import { create as createAssignments } from "../src/declared-assignments-controller.js";
import { create as createRoles } from "../src/declared-roles-controller.js";
import { create as createPermissions } from "../src/permissions-controller.js";
import { create as createPolicy } from "../src/rbac-policy-controller.js";
import type { Actor, RoleStore, StoredRole } from "../src/role-store-contract.js";

/** A context whose references are the objects themselves. */
export const directCtx = { resolveRef: (value: unknown) => value } as unknown as ResourceContext;

let clock = 1_800_000_000_000;
const now = (): CelTimestamp => {
  const value = celTimestampFromMillis((clock += 1000));
  if (!isCelTimestamp(value)) throw new RangeError("not an instant");
  return value;
};

const byBinary = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The role store contract, in memory: pages by the last name. */
export class MemoryRoleStore implements RoleStore {
  readonly roles = new Map<string, StoredRole>();
  failWith: Error | undefined;
  answer: unknown;

  constructor(private readonly catalog: readonly string[]) {}

  permissionNames() {
    return this.catalog;
  }

  async permissionsOfRoles(names: readonly string[]) {
    const held = names.flatMap((name) => {
      const role = this.roles.get(name);
      return role ? [{ name, permissions: role.permissions }] : [];
    });
    return { outcome: "answered", roles: held } as const;
  }

  async createRole(request: { name: string; permissions: readonly string[]; description: string | null; by: Actor }) {
    if (this.failWith) throw this.failWith;
    if (this.answer !== undefined) return this.answer as never;
    if (this.roles.has(request.name)) return { outcome: "taken" } as const;
    const at = now();
    const role: StoredRole = { ...request, createdAt: at, updatedAt: at, createdBy: request.by, updatedBy: request.by };
    this.roles.set(request.name, role);
    return { outcome: "created", role } as const;
  }

  async getRole(name: string) {
    const role = this.roles.get(name);
    return role ? ({ outcome: "found", role } as const) : ({ outcome: "absent" } as const);
  }

  async updateRole(request: { name: string; permissions?: readonly string[]; description?: string | null; by: Actor }) {
    const role = this.roles.get(request.name);
    if (!role) return { outcome: "absent" } as const;
    const updated: StoredRole = {
      ...role,
      permissions: request.permissions ?? role.permissions,
      description: request.description === undefined ? role.description : request.description,
      updatedAt: now(),
      updatedBy: request.by,
    };
    this.roles.set(request.name, updated);
    return { outcome: "updated", role: updated } as const;
  }

  async deleteRole(name: string) {
    return this.roles.delete(name) ? ({ outcome: "deleted" } as const) : ({ outcome: "absent" } as const);
  }

  async listRoles(request: { limit: number; after?: string }) {
    if (request.after === "unreadable") return { outcome: "cursorInvalid" } as const;
    const names = [...this.roles.keys()].sort(byBinary).filter((n) => request.after === undefined || n > request.after);
    const page = names.slice(0, request.limit);
    return {
      outcome: "page",
      roles: page.map((n) => this.roles.get(n)!),
      ...(names.length > page.length ? { next: page[page.length - 1]! } : {}),
    } as const;
  }
}

/** The assignment store contract, in memory: pages in (issuer, subject, role) order, null issuer first. */
export class MemoryAssignmentStore implements AssignmentStore {
  readonly rows: StoredAssignment[] = [];

  async rolesOf(subject: { issuer: string | null; subject: string }) {
    const roles = this.rows
      .filter((r) => r.issuer === subject.issuer && r.subject === subject.subject)
      .map((r) => r.role);
    return { outcome: "answered", roles } as const;
  }

  private find(row: { issuer: string | null; subject: string; role: string }): number {
    return this.rows.findIndex((r) => r.issuer === row.issuer && r.subject === row.subject && r.role === row.role);
  }

  async assign(request: { issuer: string | null; subject: string; role: string; by: Actor }) {
    if (this.find(request) >= 0) return { outcome: "held" } as const;
    const { by, ...row } = request;
    this.rows.push({ ...row, createdAt: now(), createdBy: by });
    return { outcome: "assigned" } as const;
  }

  async unassign(request: { issuer: string | null; subject: string; role: string }) {
    const at = this.find(request);
    if (at < 0) return { outcome: "absent" } as const;
    this.rows.splice(at, 1);
    return { outcome: "unassigned" } as const;
  }

  async listAssignments(request: { filter: AssignmentFilter; limit: number; after?: string }) {
    const { filter } = request;
    const key = (r: StoredAssignment) => JSON.stringify([r.issuer ?? "", r.subject, r.role]);
    const matching = this.rows
      .filter(
        (r) =>
          (filter.issuer === undefined || r.issuer === filter.issuer) &&
          (filter.subject === undefined || r.subject === filter.subject) &&
          (filter.role === undefined || r.role === filter.role),
      )
      .sort((a, b) => byBinary(key(a), key(b)))
      .filter((r) => request.after === undefined || key(r) > request.after);
    const page = matching.slice(0, request.limit);
    return {
      outcome: "page",
      assignments: page,
      ...(matching.length > page.length ? { next: key(page[page.length - 1]!) } : {}),
    } as const;
  }
}

/** A policy over a declared `owner` and `lead`, with the stores listed after them. */
export async function world() {
  const catalog = ["notes.read", "notes.write", "roles.manage"];
  const roles = new MemoryRoleStore(catalog);
  const assignments = new MemoryAssignmentStore();
  stampRefIdentity(roles, "Acme.RoleStore", "roles");
  stampRefIdentity(assignments, "Acme.AssignmentStore", "assignments");
  const permissions = await createPermissions({ permissions: Object.fromEntries(catalog.map((c) => [c, {}])) });
  const declaredRoles = await createRoles({
    roles: {
      owner: { permissions: catalog },
      lead: { permissions: ["notes.read", "roles.manage"] },
    },
  });
  const declaredAssignments = await createAssignments({ subjects: { root: ["owner"], boss: ["lead"] } });
  const policy = await createPolicy(
    {
      metadata: { name: "rbac" },
      permissions,
      roles: [declaredRoles, roles],
      assignments: [declaredAssignments, assignments],
    } as never,
    directCtx,
  );
  return { catalog, roles, assignments, policy };
}

export const owner: Actor = { issuer: null, subject: "root" };
export const lead: Actor = { issuer: null, subject: "boss" };
