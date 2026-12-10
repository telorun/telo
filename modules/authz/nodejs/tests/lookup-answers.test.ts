import { describe, expect, it } from "vitest";
import { resolveEffective } from "../src/effective-permissions.js";

const sources = (permissionsOfRoles: () => Promise<unknown>) => ({
  describe: "Authz.RbacPolicy \"rbac\"",
  catalog: new Set(["notes.read"]),
  roles: [{ permissionsOfRoles } as never],
  assignments: [{ rolesOf: async () => ({ outcome: "answered", roles: ["editor"] }) } as never],
});

describe("a lookup answering outside its contract", () => {
  it("is ERR_AUTHZ_LOOKUP_UNAVAILABLE, never a raw TypeError", async () => {
    const answer = async () => ({ outcome: "answered", roles: [{ name: "editor", permissions: "notes.read" }] });
    await expect(resolveEffective(sources(answer), { issuer: null, subject: "alice" })).rejects.toMatchObject({
      code: "ERR_AUTHZ_LOOKUP_UNAVAILABLE",
      message: expect.stringContaining("outside its contract"),
    });
  });
});
