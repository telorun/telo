import { describe, expect, it } from "vitest";
import { createKindDocument } from "./create-kind-document.js";

/** The registration half of `THROWS_RETRYABLE_INVALID`: what refuses a
 *  dependency's kind on a load whose analysis did not reach it. */
describe("a code carrying a `retryable` mark", () => {
  const document = (fields: Record<string, unknown>) => ({
    metadata: { name: "Send" },
    extends: "Telo.Operation",
    throws: { codes: { ERR_NOT_SENT: { retryable: true, description: "nothing was sent" } } },
    schema: { type: "object" },
    ...fields,
  });
  const definition = (fields: Record<string, unknown> = {}) => document({ kind: "Telo.Definition", controllers: ["pkg:npm/send@1.0.0"], ...fields });

  it("is refused on a definition whose chain declares no repeat hazard, and taken on an abstract", async () => {
    expect(await createKindDocument(definition())).toMatchObject({ code: "ERR_THROWS_RETRYABLE_INVALID" });
    const hazard = { type: "object", "x-telo-violates-zone": { repeated: "a parcel handed over cannot be taken back" } };
    expect(await createKindDocument(definition({ schema: hazard }))).toBeUndefined();
    expect(await createKindDocument(document({ kind: "Telo.Abstract" }))).toBeUndefined();
  });

  it("is refused where a kind or an abstract it extends marks the code the other way", async () => {
    const parent = JSON.stringify(document({ kind: "Telo.Abstract", metadata: { name: "Sender" } }));
    const throws = { codes: { ERR_NOT_SENT: { retryable: false, description: "nothing is ever sent" } } };
    for (const kind of [definition({ extends: "Self.Sender", throws }), document({ kind: "Telo.Abstract", extends: "Self.Sender", throws })]) {
      expect(await createKindDocument(kind, parent)).toMatchObject({ code: "ERR_THROWS_RETRYABLE_INVALID" });
    }
  });
});
