import type { ResourceDefinition } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { kindIsA } from "../src/co-referrer-slot.js";
import { DefinitionRegistry } from "../src/definition-registry.js";

function definition(name: string, extra: Record<string, unknown>, kind = "Telo.Definition"): ResourceDefinition {
  return { kind, metadata: { name, module: "Acme" }, schema: { type: "object" }, ...extra } as unknown as ResourceDefinition;
}

const kindsOf = (defs: ResourceDefinition[]) => defs.map((d) => `${d.metadata.module}.${d.metadata.name}`).sort();

/** Subtyping is the `extends:` chain alone; a kind's role is its effective
 *  capability; one acceptance rule reads both. */
describe("the definition registry's two relations", () => {
  const registry = new DefinitionRegistry();
  registry.register(definition("Handler", { capability: "Telo.Invocable" }));
  registry.register(definition("Store", { capability: "Telo.Provider" }, "Telo.Abstract"));
  registry.register(definition("Memory", { extends: "Acme.Store" }));
  registry.register(definition("Snapshot", { extends: "Acme.Memory" }));
  registry.register(definition("Unrelated", { capability: "Telo.Provider" }));
  registry.register(definition("Job", { capability: "Telo.Runnable", extends: "Acme.Base" }));
  registry.register(definition("Server", { capability: "Telo.Service", extends: "Missing.Base" }));
  registry.register(definition("Orphan", { extends: "Missing.Base" }));

  it("stores a kind with only a capability under no parent", () => {
    expect(kindsOf(registry.subtypes("Telo.Invocable"))).not.toContain("Acme.Handler");
    expect(kindsOf(registry.subtypes("Telo.Executable"))).toEqual(["Telo.Invocable", "Telo.Runnable"]);
  });

  it("accepts a kind at a roster entry by its role", () => {
    expect(kindsOf(registry.assignableKinds("Telo.Executable"))).toContain("Acme.Handler");
    expect(registry.isAssignable("Acme.Handler", "Telo.Executable")).toBe(true);
    expect(registry.isAssignable("Acme.Handler", "Telo.Runnable")).toBe(false);
  });

  it("lists a kind that both declares a role and extends a kind of it once", () => {
    const own = new DefinitionRegistry();
    own.register(definition("Schema", { capability: "Telo.Runnable" }));
    own.register(definition("Migration", { capability: "Telo.Runnable", extends: "Acme.Schema" }));
    // The built-in runnable is registered with every registry.
    expect(kindsOf(own.assignableKinds("Telo.Runnable"))).toEqual(["Acme.Migration", "Acme.Schema", "Telo.Sequence"]);
  });

  it("gives a kind that only extends a role that role", () => {
    const own = new DefinitionRegistry();
    own.register(definition("Echo", { extends: "Telo.Invocable" }));
    expect(own.isAssignable("Acme.Echo", "Telo.Invocable")).toBe(true);
    expect(own.isAssignable("Acme.Echo", "Telo.Executable")).toBe(true);
    expect(own.isAssignable("Acme.Echo", "Telo.Runnable")).toBe(false);
  });

  it("takes no role from extending the executable constraint", () => {
    const own = new DefinitionRegistry();
    own.register(definition("Daemon", { capability: "Telo.Service", extends: "Telo.Executable" }));
    own.register(definition("Shapeless", { extends: "Telo.Executable" }));
    expect(own.isAssignable("Acme.Daemon", "Telo.Executable")).toBe(false);
    expect(own.isAssignable("Acme.Daemon", "Telo.Service")).toBe(true);
    expect(own.isAssignable("Acme.Shapeless", "Telo.Executable")).toBe(false);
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

  it("holds a candidate with an unresolved chain to its declared capability at a roster entry", () => {
    expect(registry.isAssignable("Acme.Server", "Telo.Executable")).toBe(false);
    expect(registry.isAssignable("Acme.Job", "Telo.Executable")).toBe(true);
    expect(registry.isAssignable("Acme.Orphan", "Telo.Executable")).toBe(true);
  });

  it("accepts a candidate with an unresolved chain, or one never registered, at an ordinary constraint", () => {
    expect(registry.isAssignable("Acme.Orphan", "Acme.Store")).toBe(true);
    expect(registry.isAssignable("Acme.Server", "Acme.Store")).toBe(true);
    expect(registry.isAssignable("Acme.Nowhere", "Acme.Store")).toBe(true);
  });
});
