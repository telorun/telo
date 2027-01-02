import { describe, expect, it } from "vitest";
import { signInLine } from "../src/deploy/control-plane-sign-in.js";

describe("signInLine", () => {
  it("names a token principal as a token, not an account", () => {
    const line = signInLine({ address: "https://cp.example", verified: true, role: "admin", principal: { type: "token", id: "tok_1", name: "ci" } });
    expect(line).toBe("Signed in to https://cp.example as a token (ci) (admin)");
  });

  it("names a person by name, then their account's id", () => {
    const line = signInLine({ address: "https://cp.example", verified: true, role: null, principal: { type: "user", id: "u1", name: "alice" } });
    expect(line).toBe("Signed in to https://cp.example as alice, u1");
  });
});
