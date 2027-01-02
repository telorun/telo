// Tests internals on purpose: an answer outside the contract is something no shipped store
// produces, so the readers are fed literal values instead of a store that misbehaves.
import { celTimestampFromMillis, type InvokeError } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import {
  lookupFailure,
  readCreated,
  readDeleted,
  readFound,
  readInvitationFound,
  readInvitationPage,
  readInvitationSaved,
  readLookedUp,
  readLookupAnswer,
  readPage,
  readPasswordSet,
  readUpdated,
  storeFailure,
} from "../src/store-answers.js";

const at = celTimestampFromMillis(0);
const stored = (over: Record<string, unknown> = {}) => ({
  subject: "usr_a",
  identifier: "alice",
  name: null,
  emailVerifiedAt: null,
  passwordHash: null,
  claims: {},
  disabledAt: null,
  createdAt: at,
  updatedAt: at,
  ...over,
});
const code = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return (error as InvokeError).code;
  }
  return undefined;
};

describe("a thrown value", () => {
  it("becomes the unavailable code with the original as cause", () => {
    const original = new Error("reset");
    expect(storeFailure("op", original)).toMatchObject({ code: "ERR_IDENTITY_STORE_UNAVAILABLE", cause: original });
    expect(lookupFailure("op", original)).toMatchObject({ code: "ERR_IDENTITY_LOOKUP_UNAVAILABLE", cause: original });
  });

  it("passes a cancellation through", () => {
    const cancelled = Object.assign(new Error("cancelled"), { code: "ERR_INVOKE_CANCELLED" });
    expect(storeFailure("op", cancelled)).toBe(cancelled);
    expect(lookupFailure("op", cancelled)).toBe(cancelled);
  });
});

describe("an answer outside the contract", () => {
  it("is described without the hash, identifier, name or claims it carries", () => {
    const user = stored({ subject: 7, passwordHash: "$2b$04$hash", foldedIdentifier: "alice", name: "Ada", foldedName: "Ada", claims: { team: "crimson" } });
    const message = (work: () => unknown) => {
      try {
        work();
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    for (const text of [
      message(() => readPage("op", { outcome: "page", users: [user], total: 1 })),
      message(() => readLookupAnswer("op", { outcome: "found", user })),
    ]) {
      expect(text).toContain('"passwordHash":"<string>"');
      expect(text).not.toMatch(/\$2b\$04\$hash|alice|Ada|crimson/);
    }
  });

  it("names no password hash when a store asked as a lookup answers one", () => {
    const answer = { outcome: "found", user: { subject: 7, passwordHash: "$2b$04$hash" } };
    expect(() => readLookedUp("op", answer)).toThrow(
      expect.objectContaining({ code: "ERR_IDENTITY_STORE_INCONSISTENT", message: expect.not.stringContaining("$2b$04$hash") }),
    );
  });

  it("is ERR_IDENTITY_STORE_INCONSISTENT for every operation", () => {
    const inconsistent = "ERR_IDENTITY_STORE_INCONSISTENT";
    const sent = { subject: "usr_a", identifier: "alice" };
    expect(code(() => readCreated("op", { outcome: "maybe" }, sent))).toBe(inconsistent);
    expect(code(() => readCreated("op", { outcome: "created", user: stored({ identifier: "bob" }) }, sent))).toBe(inconsistent);
    expect(code(() => readFound("op", { outcome: "found", user: stored({ subject: "usr_b" }) }, sent))).toBe(inconsistent);
    expect(code(() => readFound("op", undefined, sent))).toBe(inconsistent);
    expect(code(() => readPage("op", { outcome: "page", users: [{}], total: 1 }))).toBe(inconsistent);
    expect(code(() => readPage("op", { outcome: "page", users: [], total: 0, next: 4 }))).toBe(inconsistent);
    expect(code(() => readPage("op", { outcome: "page", users: [] }))).toBe(inconsistent);
    expect(code(() => readUpdated("op", { outcome: "deleted" }, sent))).toBe(inconsistent);
    expect(code(() => readPasswordSet("op", { outcome: "taken" }, sent))).toBe(inconsistent);
    expect(code(() => readDeleted("op", { outcome: "found" }))).toBe(inconsistent);
  });

  it("includes taken for an update that renamed nothing", () => {
    expect(code(() => readUpdated("op", { outcome: "taken" }, { subject: "usr_a" }))).toBe("ERR_IDENTITY_STORE_INCONSISTENT");
    expect(readUpdated("op", { outcome: "taken" }, { subject: "usr_a", identifier: "bob" })).toEqual({ outcome: "taken" });
  });

  it("is ERR_IDENTITY_LOOKUP_UNAVAILABLE for a lookup", () => {
    expect(code(() => readLookupAnswer("op", { outcome: "found", user: { subject: 1 } }))).toBe("ERR_IDENTITY_LOOKUP_UNAVAILABLE");
    expect(code(() => readLookupAnswer("op", null))).toBe("ERR_IDENTITY_LOOKUP_UNAVAILABLE");
  });
});

describe("an answer inside the contract", () => {
  it("is read as it came", () => {
    expect(readLookupAnswer("op", { outcome: "absent" })).toEqual({ outcome: "absent" });
    expect(readCreated("op", { outcome: "taken" }, { subject: "usr_a", identifier: "alice" })).toEqual({ outcome: "taken" });
    expect(readFound("op", { outcome: "found", user: stored() }, { subject: "usr_a" })).toEqual({ outcome: "found", user: stored() });
    expect(readPage("op", { outcome: "page", users: [stored()], total: 2n, next: "alice" })).toEqual({ outcome: "page", users: [stored()], total: 2, next: "alice" });
    expect(readDeleted("op", { outcome: "deleted" })).toEqual({ outcome: "deleted" });
  });
});

describe("an invitation store's answer", () => {
  const invitation = (over: Record<string, unknown> = {}) => ({
    realm: "desk",
    id: "inv_a",
    email: "ada@example.com",
    name: null,
    tokenDigest: "digest-text",
    invitedBy: { issuer: null, subject: "usr_a" },
    createdAt: at,
    sentAt: at,
    expiresAt: at,
    ...over,
  });

  it("is inconsistent when it is another realm's record", () => {
    const inconsistent = "ERR_IDENTITY_STORE_INCONSISTENT";
    const other = invitation({ realm: "shop" });
    const sent = { realm: "desk", email: "ada@example.com", tokenDigest: "digest-text" };
    expect(code(() => readInvitationSaved("op", { outcome: "saved", invitation: other }, sent))).toBe(inconsistent);
    expect(code(() => readInvitationFound("op", { outcome: "found", invitation: other }, { realm: "desk", id: "inv_a" }))).toBe(inconsistent);
    expect(code(() => readInvitationPage("op", { outcome: "page", invitations: [other], total: 1 }, { realm: "desk" }))).toBe(inconsistent);
  });

  it("is inconsistent when it is another record or lacks a member, naming no address or digest", () => {
    const sent = { realm: "desk", email: "ada@example.com", tokenDigest: "digest-text" };
    for (const answered of [invitation({ email: "eve@example.com" }), invitation({ invitedBy: null })]) {
      let message = "";
      let raised: string | undefined;
      try {
        readInvitationSaved("op", { outcome: "saved", invitation: answered }, sent);
      } catch (error) {
        raised = (error as InvokeError).code;
        message = (error as InvokeError).message;
      }
      expect(raised).toBe("ERR_IDENTITY_STORE_INCONSISTENT");
      expect(message).not.toContain("@example.com");
      expect(message).not.toContain("digest-text");
    }
    expect(code(() => readInvitationFound("op", { outcome: "found", invitation: invitation() }, { realm: "desk", id: "inv_b" }))).toBe(
      "ERR_IDENTITY_STORE_INCONSISTENT",
    );
  });
});
