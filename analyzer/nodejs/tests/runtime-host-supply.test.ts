import { catalogLibraryMembers } from "@telorun/cel";
import { celFunctionCatalog, DIALECT_SUPPLIED_LIBRARIES } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { runtimeHostFunctions } from "../src/runtime-host-supply.js";

describe("the catalog calls that need the running host", () => {
  it("are the host-backed catalog functions less the members of the dialect-supplied libraries", () => {
    const supplied = new Set(
      Object.entries(DIALECT_SUPPLIED_LIBRARIES).flatMap(([name, version]) => catalogLibraryMembers(name, version)),
    );
    const expected = celFunctionCatalog()
      .filter((entry) => entry.hostBacked && !supplied.has(entry.name))
      .map((entry) => entry.name);
    expect([...runtimeHostFunctions()].sort()).toEqual(expected.sort());
    expect(supplied.size).toBeGreaterThan(0);
  });
});
