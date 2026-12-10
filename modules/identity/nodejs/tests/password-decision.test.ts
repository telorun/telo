// Tests internals on purpose: the cost of a login (exactly one verification, of a hash chosen
// before the outcome is known) is not an output, so only the decision functions can pin it.
import { describe, expect, it } from "vitest";
import { decide, hashToVerify, type Lookup } from "../src/password-decision.js";

const user = (over: Partial<{ passwordHash: string | null; disabled: boolean }> = {}) => ({
  subject: "usr_a",
  passwordHash: "stored" as string | null,
  disabled: false,
  claims: {},
  ...over,
});
const found = (over: Parameters<typeof user>[0] = {}, canReplace = true): Lookup => ({ kind: "found", user: user(over), canReplace });

describe("the hash a login verifies", () => {
  it("is the stored hash of a found user and the dummy for every other path", () => {
    expect(hashToVerify(found(), "dummy")).toBe("stored");
    expect(hashToVerify(found({ disabled: true }), "dummy")).toBe("stored");
    expect(hashToVerify(found({ passwordHash: null }), "dummy")).toBe("dummy");
    expect(hashToVerify({ kind: "absent" }, "dummy")).toBe("dummy");
    expect(hashToVerify({ kind: "invalid" }, "dummy")).toBe("dummy");
  });
});

describe("the answer to a lookup and one verdict", () => {
  it("refuses an invalid or absent identifier as unknown whatever the verdict", () => {
    for (const lookup of [{ kind: "invalid" }, { kind: "absent" }] as Lookup[]) {
      for (const verdict of [{ valid: true, rehash: true }, { valid: false }]) {
        expect(decide(lookup, verdict)).toEqual({ answer: { refused: true, reason: "unknown" } });
      }
    }
  });

  it("refuses a user with no hash, or a wrong password, as mismatch without a re-hash", () => {
    expect(decide(found({ passwordHash: null }), { valid: true })).toEqual({ answer: { refused: true, reason: "mismatch" } });
    expect(decide(found(), { valid: false, rehash: true })).toEqual({ answer: { refused: true, reason: "mismatch" } });
    expect(decide(found({ disabled: true }), { valid: false })).toEqual({ answer: { refused: true, reason: "mismatch" } });
  });

  it("answers disabled only once the password matched", () => {
    expect(decide(found({ disabled: true }), { valid: true })).toEqual({ answer: { refused: true, reason: "disabled" } });
  });

  it("answers the user when the password matched", () => {
    expect(decide(found(), { valid: true })).toEqual({ answer: { user: user() } });
  });

  it("instructs a re-hash from the stored hash only for a matching weaker one on a lookup that can replace, a disabled user included", () => {
    expect(decide(found(), { valid: true, rehash: true })).toEqual({ answer: { user: user() }, rehash: { from: "stored" } });
    expect(decide(found({ disabled: true }), { valid: true, rehash: true })).toEqual({
      answer: { refused: true, reason: "disabled" },
      rehash: { from: "stored" },
    });
    expect(decide(found(), { valid: true, rehash: false })).toEqual({ answer: { user: user() } });
  });

  it("never instructs a re-hash on a lookup with no replace method", () => {
    expect(decide(found({}, false), { valid: true, rehash: true })).toEqual({ answer: { user: user() } });
  });
});
