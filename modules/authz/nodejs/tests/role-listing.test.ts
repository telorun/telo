// The listing's internals are reached through the policy instance: a lookup that enumerates
// nothing and a store of more than one page cannot be wired from a manifest.
import { describe, expect, it } from "vitest";
import type { RoleLookup } from "../src/lookup-contract.js";
import { create as createPolicy } from "../src/rbac-policy-controller.js";
import { directCtx, owner, world, MemoryRoleStore } from "./memory-stores.js";

describe("a policy's roles", () => {
  it("reads every page of a store, and lets a lookup that lists nothing shadow what follows it", async () => {
    const w = await world();
    const opaque: RoleLookup = {
      async permissionsOfRoles(names) {
        return { outcome: "answered", roles: names.filter((n) => n === "r0000").map((name) => ({ name, permissions: ["notes.write"] })) };
      },
    };
    const store = new MemoryRoleStore(w.catalog);
    const names = Array.from({ length: 1001 }, (_, i) => `r${String(i).padStart(4, "0")}`);
    for (const name of names) {
      await store.createRole({ name, permissions: ["notes.read", "notes.old"], description: "Stored", by: owner });
    }
    const policy = await createPolicy(
      {
        metadata: { name: "rbac" },
        permissions: { permissionNames: () => w.catalog },
        roles: [opaque, store],
        assignments: [w.assignments],
      } as never,
      directCtx,
    );

    const roles = await policy.policyRoles();

    expect(roles.map((r) => r.name)).toEqual(names);
    expect(roles[0]).toEqual({ name: "r0000", permissions: ["notes.write"], description: null, lookup: opaque });
    expect(roles[1000]).toEqual({ name: "r1000", permissions: ["notes.read"], description: "Stored", lookup: store });
  });
});
