import type { ResourceDefinition } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { kindIsA } from "../src/co-referrer-slot.js";
import { DefinitionRegistry } from "../src/definition-registry.js";

function definition(name: string, extra: Record<string, unknown>, kind = "Telo.Definition"): ResourceDefinition {
  return { kind, metadata: { name, module: "Acme" }, schema: { type: "object" }, ...extra } as unknown as ResourceDefinition;
}

const kindsOf = (defs: ResourceDefinition[]) => defs.map((d) => `${d.metadata.module}.${d.metadata.name}`).sort();

/** Subtyping is the `extends:` chain alone, roles being kinds at its roots, and
 *  one acceptance rule reads it. */
describe("the definition registry's two relations", () => {
  const registry = new DefinitionRegistry();
  registry.register(definition("Handler", { extends: "Telo.Operation" }));
  registry.register(definition("Store", { extends: "Telo.Provider" }, "Telo.Abstract"));
  registry.register(definition("Memory", { extends: "Acme.Store" }));
  registry.register(definition("Snapshot", { extends: "Acme.Memory" }));
  registry.register(definition("Unrelated", { extends: "Telo.Provider" }));
  registry.register(definition("Job", { extends: "Acme.Base" }));
  registry.register(definition("Server", { extends: "Missing.Base" }));
  registry.register(definition("Orphan", { extends: "Missing.Base" }));

  it("stores a kind under the role it extends, and each role under the constraint naming it", () => {
    expect(kindsOf(registry.subtypes("Telo.Operation"))).toContain("Acme.Handler");
    expect(kindsOf(registry.subtypes("Telo.Executable"))).toEqual(expect.arrayContaining(["Telo.Operation", "Telo.Task"]));
  });

  it("accepts a kind at a role by its extends chain", () => {
    expect(kindsOf(registry.assignableKinds("Telo.Executable"))).toContain("Acme.Handler");
    expect(registry.isAssignable("Acme.Handler", "Telo.Executable")).toBe(true);
    expect(registry.isAssignable("Acme.Handler", "Telo.Task")).toBe(false);
  });

  it("lists a kind that extends a role and one extending it once each", () => {
    const own = new DefinitionRegistry();
    own.register(definition("Schema", { extends: "Telo.Task" }));
    own.register(definition("Migration", { extends: "Acme.Schema" }));
    expect(kindsOf(own.assignableKinds("Telo.Task"))).toEqual(["Acme.Migration", "Acme.Schema"]);
  });

  it("gives a kind that only extends a role that role", () => {
    const own = new DefinitionRegistry();
    own.register(definition("Echo", { extends: "Telo.Operation" }));
    expect(own.isAssignable("Acme.Echo", "Telo.Operation")).toBe(true);
    expect(own.isAssignable("Acme.Echo", "Telo.Executable")).toBe(true);
    expect(own.isAssignable("Acme.Echo", "Telo.Task")).toBe(false);
  });

  it("reaches no role through the executable constraint", () => {
    const own = new DefinitionRegistry();
    own.register(definition("Daemon", { extends: "Telo.Executable" }));
    expect(own.roleMissingEnd("Acme.Daemon")).toBe("Telo.Executable");
    expect(own.roleMissingEnd("Telo.Sequence")).toBeUndefined();
  });

  it("accepts at an ordinary abstract exactly its extends subtree", () => {
    expect(kindsOf(registry.assignableKinds("Acme.Store"))).toEqual(kindsOf(registry.subtypes("Acme.Store")));
    expect(kindsOf(registry.assignableKinds("Acme.Store"))).toEqual(["Acme.Memory", "Acme.Snapshot"]);
    expect(registry.isAssignable("Acme.Unrelated", "Acme.Store")).toBe(false);
  });

  it("answers the co-referrer question by the same two relations", () => {
    const resolve = (kind: string) => registry.resolve(kind);
    expect(kindIsA("Acme.Handler", "Telo.Executable", resolve)).toBe(true);
    expect(kindIsA("Acme.Snapshot", "Telo.Provider", resolve)).toBe(true);
    expect(kindIsA("Acme.Snapshot", "Acme.Store", resolve)).toBe(true);
    expect(kindIsA("Acme.Unrelated", "Acme.Store", resolve)).toBe(false);
  });

  it("accepts a concrete kind itself and its subtypes", () => {
    expect(kindsOf(registry.assignableKinds("Acme.Memory"))).toEqual(["Acme.Memory", "Acme.Snapshot"]);
  });

  it("accepts a candidate with an unresolved chain at a role", () => {
    expect(registry.isAssignable("Acme.Server", "Telo.Executable")).toBe(true);
    expect(registry.isAssignable("Acme.Job", "Telo.Executable")).toBe(true);
  });

  it("accepts a candidate with an unresolved chain, or one never registered, at an ordinary constraint", () => {
    expect(registry.isAssignable("Acme.Orphan", "Acme.Store")).toBe(true);
    expect(registry.isAssignable("Acme.Server", "Acme.Store")).toBe(true);
    expect(registry.isAssignable("Acme.Nowhere", "Acme.Store")).toBe(true);
  });
});
