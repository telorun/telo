import { describe, expect, it, vi } from "vitest";
import { evaluate } from "../src/browser/delegated.js";
import { expressionOf, rootsOf } from "./delegated-support.js";

// The engine a page maps is whatever `@telorun/cel` resolves to: a newer one registers a catalog function this renderer was published without.
vi.mock("@telorun/cel", async (original) => {
  const real = await original<typeof import("@telorun/cel")>();
  return {
    ...real,
    registerFunctionCatalog: (environment: import("@telorun/cel").CelEnvironment, options: Parameters<typeof real.registerFunctionCatalog>[1]) => {
      real.registerFunctionCatalog(environment, options);
      environment.registerFunction("newestOfAll(int): int", { implementation: (_context, value) => (value as bigint) + 1000n });
    },
  };
});

describe("the renderer's expression engine", () => {
  it("is the one the page maps, so a function only that engine registers evaluates", () => {
    expect(evaluate(expressionOf("newestOfAll(row.count)"), rootsOf({ row: { count: 1 } }, { row: { type: "object", properties: { count: { type: "integer" } } } }))).toEqual({ kind: "value", value: 1001 });
  });
});
