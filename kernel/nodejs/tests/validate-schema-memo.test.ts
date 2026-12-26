import { describe, expect, it } from "vitest";
import { ResourceContextImpl } from "../src/resource-context.js";

/** `ctx.validateSchema` answers every call as it does the first; that it compiles
 *  once is held by the allocation ceiling (`benchmarks/memory`). */
function context(): ResourceContextImpl {
  return new ResourceContextImpl({} as never, {} as never, { name: "route" });
}

describe("ctx.validateSchema", () => {
  it("serves a schema with an $id repeatedly, accepting and refusing the same way each time", () => {
    const ctx = context();
    const schema = {
      $id: "acme:reply",
      type: "object",
      properties: { name: { type: "string" } },
      required: ["name"],
      additionalProperties: false,
    };
    for (let i = 0; i < 3; i++) {
      ctx.validateSchema({ name: "x", extra: 1 }, schema);
      expect(() => ctx.validateSchema({ name: 1 }, schema)).toThrow(/Invalid value/);
    }
  });

  it("reads two schema objects sharing an $id each by its own content", () => {
    const ctx = context();
    const of = (type: string) => ({ $id: "acme:same", type: "object", properties: { v: { type } } });
    ctx.validateSchema({ v: "s" }, of("string"));
    expect(() => ctx.validateSchema({ v: "s" }, of("number"))).toThrow(/Invalid value/);
  });

  it("widens a bare property map to a closed object", () => {
    const ctx = context();
    const map = { name: { type: "string" } };
    ctx.validateSchema({ name: "x" }, map);
    expect(() => ctx.validateSchema({}, map)).toThrow(/Invalid value/);
  });
});
