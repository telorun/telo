// Tests internals on purpose: an answer outside the contract is something no shipped store
// produces, so the readers are fed literal values instead of a store that misbehaves.
import { celTimestampFromMillis, type InvokeError } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import {
  lookupFailure,
  readCreated,
  readDeleted,
  readFound,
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
  it("is ERR_IDENTITY_STORE_INCONSISTENT for every operation", () => {
    const inconsistent = "ERR_IDENTITY_STORE_INCONSISTENT";
    const sent = { subject: "usr_a", identifier: "alice" };
    expect(code(() => readCreated("op", { outcome: "maybe" }, sent))).toBe(inconsistent);
    expect(code(() => readCreated("op", { outcome: "created", user: stored({ identifier: "bob" }) }, sent))).toBe(inconsistent);
    expect(code(() => readFound("op", { outcome: "found", user: stored({ subject: "usr_b" }) }, sent))).toBe(inconsistent);
    expect(code(() => readFound("op", undefined, sent))).toBe(inconsistent);
    expect(code(() => readPage("op", { outcome: "page", users: [{}] }))).toBe(inconsistent);
    expect(code(() => readPage("op", { outcome: "page", users: [], next: 4 }))).toBe(inconsistent);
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
    expect(readPage("op", { outcome: "page", users: [stored()], next: "alice" })).toEqual({ outcome: "page", users: [stored()], next: "alice" });
    expect(readDeleted("op", { outcome: "deleted" })).toEqual({ outcome: "deleted" });
  });
});
