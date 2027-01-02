import { describe, expect, it } from "vitest";
import { create as createAssign } from "../src/assign-controller.js";
import { create as createCreateRole } from "../src/create-role-controller.js";
import { create as createDeleteRole } from "../src/delete-role-controller.js";
import { create as createGetRole } from "../src/get-role-controller.js";
import { create as createListAssignments } from "../src/list-assignments-controller.js";
import { create as createListRoles } from "../src/list-roles-controller.js";
import { create as createUnassign } from "../src/unassign-controller.js";
import { create as createUpdateRole } from "../src/update-role-controller.js";
import { directCtx, lead, owner, world, MemoryAssignmentStore, MemoryRoleStore } from "./memory-stores.js";

const named = (name: string, fields: Record<string, unknown>) => ({ metadata: { name }, ...fields });

async function operations() {
  const w = await world();
  const bounded = { store: w.roles, policy: w.policy };
  return {
    ...w,
    create: await createCreateRole(named("create", bounded), directCtx),
    get: await createGetRole(named("get", { store: w.roles }), directCtx),
    update: await createUpdateRole(named("update", bounded), directCtx),
    remove: await createDeleteRole(named("remove", bounded), directCtx),
    list: await createListRoles(named("list", { store: w.roles }), directCtx),
    assign: await createAssign(named("assign", { store: w.assignments, policy: w.policy }), directCtx),
    unassign: await createUnassign(named("unassign", { store: w.assignments, policy: w.policy }), directCtx),
    listAssignments: await createListAssignments(named("listAssignments", { store: w.assignments }), directCtx),
  };
}

describe("role operations", () => {
  it("creates a role once, merges updates and reports who changed it", async () => {
    const ops = await operations();
    const created = (await ops.create.invoke({ name: "editor", permissions: ["notes.write", "notes.read"], description: "Writes", by: owner })) as any;
    expect(created.permissions).toEqual(["notes.read", "notes.write"]);
    expect(created.createdBy).toEqual(owner);
    await expect(ops.create.invoke({ name: "editor", permissions: [], by: owner })).rejects.toMatchObject({ code: "ERR_AUTHZ_ROLE_EXISTS" });

    const narrowed = (await ops.update.invoke({ name: "editor", permissions: ["notes.read"], by: owner })) as any;
    expect(narrowed).toMatchObject({ permissions: ["notes.read"], description: "Writes" });
    expect(((await ops.update.invoke({ name: "editor", description: null, by: lead })) as any)).toMatchObject({
      permissions: ["notes.read"],
      description: null,
      updatedBy: lead,
      createdBy: owner,
    });
    await expect(ops.update.invoke({ name: "ghost", by: owner })).rejects.toMatchObject({ code: "ERR_AUTHZ_ROLE_NOT_FOUND" });
    await expect(ops.get.invoke({ name: "ghost" })).rejects.toMatchObject({ code: "ERR_AUTHZ_ROLE_NOT_FOUND" });
    expect(await ops.remove.invoke({ name: "editor", by: owner })).toEqual({ deleted: true });
    expect(await ops.remove.invoke({ name: "editor", by: owner })).toEqual({ deleted: false });
  });

  it("refuses an unknown permission first, then a grant beyond what the caller holds, and writes nothing", async () => {
    const ops = await operations();
    await expect(ops.create.invoke({ name: "r", permissions: ["notes.wrte", "notes.write"], by: lead })).rejects.toMatchObject({
      code: "ERR_AUTHZ_PERMISSION_UNKNOWN",
      data: { permissions: ["notes.wrte"] },
    });
    await expect(ops.create.invoke({ name: "r", permissions: ["notes.read", "notes.write"], by: lead })).rejects.toMatchObject({
      code: "ERR_AUTHZ_PERMISSION_NOT_HELD",
      data: { permissions: ["notes.write"] },
    });
    expect(ops.roles.roles.size).toBe(0);

    await ops.create.invoke({ name: "reader", permissions: ["notes.read"], by: lead });
    await expect(ops.update.invoke({ name: "reader", permissions: ["notes.write"], by: lead })).rejects.toMatchObject({
      code: "ERR_AUTHZ_PERMISSION_NOT_HELD",
    });
    expect(ops.roles.roles.get("reader")!.permissions).toEqual(["notes.read"]);
    // an update that grants nothing new is not bounded
    await expect(ops.update.invoke({ name: "reader", description: "Reads", by: { issuer: null, subject: "nobody" } })).resolves.toBeTruthy();
  });

  it("pages roles in name order by a cursor bound to the operation and store", async () => {
    const ops = await operations();
    for (const name of ["c", "a", "b"]) await ops.create.invoke({ name, permissions: [], by: owner });
    const first = (await ops.list.invoke({ limit: 2 })) as { roles: { name: string }[]; next: string | null };
    expect(first.roles.map((r) => r.name)).toEqual(["a", "b"]);
    const second = (await ops.list.invoke({ limit: 2, cursor: first.next })) as { roles: { name: string }[]; next: string | null };
    expect(second).toMatchObject({ roles: [{ name: "c" }], next: null });

    // an undeclared store has no name to bind a cursor to
    await expect(createListRoles(named("unnamed", { store: new MemoryRoleStore([]) }), directCtx)).rejects.toThrow(/no declared name/);
    await expect(ops.list.invoke({ cursor: "bm90LWEtY3Vyc29y" })).rejects.toMatchObject({ code: "ERR_AUTHZ_CURSOR_INVALID" });
  });
});

describe("assignment operations", () => {
  it("assigns only a role the policy holds, within what the caller holds, once per row", async () => {
    const ops = await operations();
    const row = { issuer: "https://login.acme.example", subject: "alice" };
    await expect(ops.assign.invoke({ ...row, role: "ghost", by: owner })).rejects.toMatchObject({ code: "ERR_AUTHZ_ROLE_NOT_FOUND" });
    await ops.create.invoke({ name: "editor", permissions: ["notes.read", "notes.write"], by: owner });
    await ops.create.invoke({ name: "reader", permissions: ["notes.read"], by: owner });
    await expect(ops.assign.invoke({ ...row, role: "editor", by: lead })).rejects.toMatchObject({
      code: "ERR_AUTHZ_PERMISSION_NOT_HELD",
      data: { permissions: ["notes.write"] },
    });
    expect(ops.assignments.rows).toHaveLength(0);
    expect(await ops.assign.invoke({ ...row, role: "reader", by: lead })).toEqual({ assigned: true });
    expect(await ops.assign.invoke({ ...row, role: "reader", by: lead })).toEqual({ assigned: false });
    expect(ops.assignments.rows[0]!.createdBy).toEqual(lead);
    expect(await ops.unassign.invoke({ ...row, role: "reader", by: lead })).toEqual({ unassigned: true });
    expect(await ops.unassign.invoke({ ...row, role: "reader", by: lead })).toEqual({ unassigned: false });
    // a declared assignment is the policy's, not the store's
    expect(await ops.unassign.invoke({ issuer: null, subject: "root", role: "owner", by: owner })).toEqual({ unassigned: false });
  });

  it("lists assignments by a cursor bound to the filter, telling any issuer from the null one", async () => {
    const ops = await operations();
    await ops.create.invoke({ name: "reader", permissions: ["notes.read"], by: owner });
    for (const [issuer, subject] of [[null, "a"], ["x", "a"], ["x", "b"]] as const) {
      await ops.assign.invoke({ issuer, subject, role: "reader", by: owner });
    }
    const first = (await ops.listAssignments.invoke({ role: "reader", limit: 2 })) as { assignments: any[]; next: string | null };
    expect(first.assignments.map((a) => [a.issuer, a.subject])).toEqual([[null, "a"], ["x", "a"]]);
    const second = (await ops.listAssignments.invoke({ role: "reader", limit: 2, cursor: first.next })) as { assignments: any[]; next: null };
    expect(second.assignments.map((a) => a.subject)).toEqual(["b"]);

    await expect(ops.listAssignments.invoke({ role: "reader", issuer: null, limit: 2, cursor: first.next })).rejects.toMatchObject({
      code: "ERR_AUTHZ_CURSOR_INVALID",
    });
  });
});

describe("the store guard and the policy twin", () => {
  it("raises a failing store as unavailable and a contract-breaking answer as inconsistent", async () => {
    const ops = await operations();
    const cause = new Error("disk offline");
    ops.roles.failWith = cause;
    await expect(ops.create.invoke({ name: "r", permissions: [], by: owner })).rejects.toMatchObject({
      code: "ERR_AUTHZ_STORE_UNAVAILABLE",
      cause,
    });
    ops.roles.failWith = undefined;
    ops.roles.answer = { outcome: "created" };
    await expect(ops.create.invoke({ name: "r", permissions: [], by: owner })).rejects.toMatchObject({
      code: "ERR_AUTHZ_STORE_INCONSISTENT",
    });
  });

  it("lets a cancellation through the guard unchanged", async () => {
    const ops = await operations();
    const cancelled = Object.assign(new Error("cancelled"), { code: "ERR_INVOKE_CANCELLED" });
    ops.roles.failWith = cancelled;
    await expect(ops.create.invoke({ name: "r", permissions: [], by: owner })).rejects.toBe(cancelled);
  });

  it("refuses at creation a store its policy does not list", async () => {
    const w = await world();
    const outside = { code: "ERR_AUTHZ_STORE_OUTSIDE_POLICY" };
    for (const create of [createAssign, createUnassign]) {
      const stray = { store: new MemoryAssignmentStore(), policy: w.policy };
      await expect(create(named("stray", stray), directCtx)).rejects.toMatchObject(outside);
    }
    const stray = { store: new MemoryRoleStore(w.catalog), policy: w.policy };
    await expect(createDeleteRole(named("stray", stray), directCtx)).rejects.toMatchObject(outside);
  });
});
