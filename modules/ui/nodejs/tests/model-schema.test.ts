import type { ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { headerOf, isScalar, modelSchema, modelShape, presentation, schemaAt } from "../src/model-schema.js";

const registry: Record<string, object> = { "telo:App/Todo": { type: "object", properties: { text: { type: "string" } } } };
const ctx = { lookupSchema: (name: string) => registry[name] } as unknown as ResourceContext;

describe("the schema a model slot names", () => {
  it("is read from each form the slot can hold", () => {
    const inline = { type: "object", properties: { id: { type: "integer" } } };
    expect(modelSchema({ kind: "Telo.JsonSchema", schema: inline }, ctx, "t")).toEqual(inline);
    expect(modelSchema(inline, ctx, "t")).toEqual(inline);
    expect(modelSchema({ kind: "Telo.JsonSchema", name: "Todo", $ref: "telo:App/Todo" }, ctx, "t")).toEqual(registry["telo:App/Todo"]);
  });

  it("is refused when the slot names no registered shape", () => {
    expect(() => modelSchema({ kind: "Telo.JsonSchema", name: "Missing" }, ctx, "Ui.Listing 't'")).toThrow(
      "Ui.Listing 't': 'model' does not name a data shape.",
    );
  });
});

describe("the schema a model slot is delivered as", () => {
  const shapes: Record<string, object> = {
    "telo:App/Totals": { type: "object", properties: { count: { type: "integer" }, next: { $ref: "telo:App/Totals" } } },
    "telo:App/Report": { type: "object", $defs: { Port: { "x-telo-type": "Telo.TcpPort" } }, properties: { totals: { $ref: "telo:App/Totals" }, port: { $ref: "#/$defs/Port" }, level: { enum: [1, 2] }, listen: { "x-telo-type": "Telo.TcpPort" }, kind: { enum: ["a", "b"] } } },
  };
  const shapeCtx = { lookupSchema: (name: string) => shapes[name] } as unknown as ResourceContext;
  const closed = modelSchema({ name: "Report", $ref: "telo:App/Report" }, shapeCtx, "t");

  it("holds no reference that leaves it: a named shape is inlined, and one that leads back to itself is a local entry", () => {
    expect(closed.properties.totals).toEqual({ $ref: "#/$defs/S0" });
    expect(closed.$defs).toEqual({ S0: { type: "object", properties: { count: { type: "integer" }, next: { $ref: "#/$defs/S0" } } } });
    expect(JSON.stringify(closed)).not.toContain("telo:");
    expect(closed.properties.port).toEqual({ "x-telo-type": "Telo.TcpPort", type: "integer" });
    expect(modelSchema({ name: "Report", $ref: "telo:App/Report" }, shapeCtx, "t")).toEqual(closed);
  });

  it("says an integer value type and an untyped numeric enum by their plain type", () => {
    expect([closed.properties.level.type, closed.properties.listen.type, closed.properties.kind.type]).toEqual(["integer", "integer", undefined]);
  });
});

describe("an unsigned value type", () => {
  it("is delivered as an integer of the uint64 format, whether it states its type or not", () => {
    const written = { type: "object", properties: { a: { "x-telo-type": "Telo.Uint64" }, b: { "x-telo-type": "Telo.Uint64", type: "integer" } } };
    const closed = modelSchema(written, ctx, "t");
    expect([closed.properties.a, closed.properties.b]).toEqual([
      { "x-telo-type": "Telo.Uint64", type: "integer", format: "uint64" },
      { "x-telo-type": "Telo.Uint64", type: "integer", format: "uint64" },
    ]);
  });
});

describe("a scalar property", () => {
  it("is one plain value, nullable or listed, and never a container", () => {
    expect(isScalar({ type: ["string", "null"] })).toBe(true);
    expect(isScalar({ enum: ["a", "b"] })).toBe(true);
    expect(isScalar({ type: ["string", "array"] })).toBe(false);
    expect(isScalar({})).toBe(false);
  });
});

describe("a member reached through a reference", () => {
  it("is refused when the reference leads back to itself", () => {
    const model = {
      type: "object",
      $defs: { A: { $ref: "#/$defs/B" }, B: { $ref: "#/$defs/A" } },
      properties: { owner: { $ref: "#/$defs/A" } },
    };
    const reader = { ctx, owner: "Ui.Listing 't'" };
    expect(() => schemaAt(modelShape(model, reader, "model"), ["owner"], reader, "model")).toThrow(
      "Ui.Listing 't': 'model.owner' holds a reference ('#/$defs/A') that leads back to itself, so it names no data shape. Point it at a shape that does not lead back here.",
    );
  });

  const reader = { ctx, owner: "Ui.Listing 't'" };

  it("is read as written when it holds a `name` or a `schema` that is no reference", () => {
    const model = {
      type: "object",
      properties: {
        named: { type: "string", title: "Named", name: "Todo" },
        holder: { type: "integer", title: "Holder", schema: { type: "string", title: "Inner" } },
      },
    };
    const at = (member: string) => schemaAt(modelShape(model, reader, "model"), [member], reader, "model");
    expect([headerOf("named", at("named")).text, presentation(at("named"))]).toEqual(["Named", { type: "string" }]);
    expect([headerOf("holder", at("holder")).text, presentation(at("holder"))]).toEqual(["Holder", { type: "integer" }]);
  });

  it("is refused when a pointer token is no URI text", () => {
    const model = { type: "object", properties: { owner: { $ref: "#/$defs/100%" } } };
    expect(() => schemaAt(modelShape(model, reader, "model"), ["owner"], reader, "model")).toThrow(
      "Ui.Listing 't': 'model.owner' holds a reference ('#/$defs/100%') that does not name a data shape. Declare that shape, or correct the reference.",
    );
  });
});
