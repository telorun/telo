import { describe, expect, it } from "vitest";
import { createKindDocument } from "./create-kind-document.js";

/** A slot admitting a task while declaring what the holder passes or what it
 *  does with the answer is refused when its kind registers, with no load-time
 *  analysis in front of it. */
const JOB = "kind: Telo.Abstract\nmetadata: { name: Job }\nextends: Telo.Task\n";

const holder = (kind: string, slot: Record<string, unknown>) => ({
  kind,
  metadata: { name: "Holder" },
  extends: "Telo.Type",
  schema: { type: "object", properties: { target: { "x-telo-ref": { use: "call", ...slot } } } },
});

const contract = { type: "object", properties: { time: { type: "string" } } };

describe("the kernel's slot role refusal", () => {
  it.each([
    ["a definition's slot admitting a task with an inputType", holder("Telo.Definition", { kind: "Telo.Executable", inputType: contract }), "ERR_X_TELO_REF_INVALID_INPUT_TYPE", "which is entered with no arguments"],
    ["an abstract's slot naming a module task kind with an outputType", holder("Telo.Abstract", { kind: "Lib.Job", outputType: contract }), "ERR_X_TELO_REF_INVALID_OUTPUT_TYPE", "which answers nothing"],
  ])("refuses %s", async (_, manifest, code, reason) => {
    expect(await createKindDocument(manifest, JOB)).toEqual({ code, message: expect.stringContaining(reason) });
  }, 60_000);

  it("registers a slot naming an operation with an inputType", async () => {
    expect(await createKindDocument(holder("Telo.Definition", { kind: "Telo.Operation", inputType: contract }), JOB)).toBeUndefined();
  }, 60_000);
});
