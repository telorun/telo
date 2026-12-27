import type { ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { describedTime } from "../src/value-node.js";

const reader = { ctx: { lookupSchema: () => undefined } as unknown as ResourceContext, owner: "Ui.View 'v'" };
const data = {
  type: "object",
  properties: { note: { type: "string" }, site: { type: "string", format: "uri" } },
};
const timeOf = (member: string) => describedTime({ expression: `data.${member}`, chain: { root: "data", path: [member] } }, { data }, reader, "content[0]");

describe("a time's value", () => {
  it("is refused when it is a string of another format, or of none, naming which", () => {
    expect(() => timeOf("note")).toThrow("'data.note' is a string with no format;");
    expect(() => timeOf("site")).toThrow("'data.site' is a string of format uri;");
  });
});
