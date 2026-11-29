import { describe, expect, it } from "vitest";
import { buildMemberDefaultValue } from "./default-value";

const build = (prop: object) => buildMemberDefaultValue(prop as never, []);

describe("buildMemberDefaultValue", () => {
  it("leaves a required scalar unset unless the schema gives its value", () => {
    expect(build({ type: "integer", minimum: 100 })).toBeUndefined();
    expect(build({ type: "number" })).toBeUndefined();
    expect(build({ type: "string", minLength: 1 })).toBeUndefined();
    expect(build({ type: "boolean" })).toBeUndefined();
    expect(build({ type: "string", enum: ["a", "b"] })).toBeUndefined();
  });

  it("takes default, const and a single enum entry", () => {
    expect(build({ type: "integer", default: 200 })).toBe(200);
    expect(build({ type: "string", const: "x" })).toBe("x");
    expect(build({ type: "string", enum: ["only"] })).toBe("only");
  });

  it("still writes an empty object or array, which YAML needs to be valid", () => {
    expect(build({ type: "object", properties: { a: { type: "string" } } })).toEqual({});
    expect(build({ type: "array", items: { type: "string" } })).toEqual([]);
  });
});
