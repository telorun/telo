import { describe, expect, it } from "vitest";
import { decodeAssignmentTail, encodeAssignmentTail } from "../src/assignment-tail.js";

describe("assignment tail", () => {
  it("reads back the key it wrote, a null issuer included", () => {
    for (const tail of [
      { issuer: null, subject: "alice", role: "editor" },
      { issuer: "https://login.acme.example", subject: "248289761001", role: "owner" },
    ]) {
      expect(decodeAssignmentTail(encodeAssignmentTail(tail))).toEqual(tail);
    }
  });

  it("refuses text that is not a tail this store wrote", () => {
    for (const text of ["", "alice", "[]", '["", "a", "b"]', '[1, "a", "b"]', '[null, "a"]', '{"issuer":null}']) {
      expect(decodeAssignmentTail(text)).toBeUndefined();
    }
  });
});
