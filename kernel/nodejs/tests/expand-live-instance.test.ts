import { describe, expect, it } from "vitest";
import { buildCelEnvironment, compileExpression } from "@telorun/templating";
import { EvaluationContext } from "../src/evaluation-context.js";
import { handleOfInstance, mintResourceHandle } from "../src/resource-handle.js";

/**
 * A live instance a template forward places in a resource's tree — one a
 * controller created as a plain object included — reaches the controller as
 * itself when the resource's fields are expanded, so its handle, and the
 * declaration read through it, survive.
 */
describe("expanding a tree holding a live instance", () => {
  it("passes a plain-object instance through by reference", () => {
    const ctx = new EvaluationContext("test", {}, async () => null, new Set(), async () => {});
    const instance = { invoke: async () => ({ samples: [] }) };
    mintResourceHandle(instance, "Acme.Source", "probe");
    const expanded = ctx.expandPaths(
      { model: { kind: "Acme.Derived", source: instance }, label: compileExpression("'a' + 'b'", buildCelEnvironment()) },
      ["**"],
    ) as { model: { source: object }; label: string };
    expect(expanded.label).toBe("ab");
    expect(expanded.model.source).toBe(instance);
    expect(handleOfInstance(expanded.model.source)).toBeDefined();
  });
});
