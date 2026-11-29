/**
 * The catalog's versioned libraries: the validator, the supply answer, and the pin that holds
 * a released version's membership still. The supply rule is proven on an INJECTED catalog, so
 * no real function has to be added to show a later version is refused under an earlier one.
 */
import { describe, expect, it } from "vitest";
import {
  catalogFunctionSupply,
  catalogKnownLibraries,
  catalogLibraryMembers,
  catalogLibraryProblems,
  CelEnvironment,
  functionCatalog,
  registerFunctionCatalog,
  type CatalogLibraryEntry,
} from "../src/index.js";
import pinned from "./__fixtures__/catalog-libraries.json" with { type: "json" };

const real = functionCatalog();

describe("the catalog's libraries", () => {
  it("are declared exactly where a function is host-backed or non-deterministic", () => {
    expect(catalogLibraryProblems()).toEqual([]);
  });

  it("pin every released version's membership", () => {
    const pins = pinned as Record<string, Record<string, string[]>>;
    expect(catalogKnownLibraries().map((library) => library.name)).toEqual(Object.keys(pins).sort());
    for (const library of catalogKnownLibraries()) {
      expect(library.versions.map(String)).toEqual(Object.keys(pins[library.name]!));
      for (const version of library.versions) {
        expect(catalogLibraryMembers(library.name, version)).toEqual(pins[library.name]![String(version)]);
      }
    }
  });

  it("fail the validator on a missing and on a superfluous library", () => {
    const entry = (name: string, flags: Partial<CatalogLibraryEntry>): CatalogLibraryEntry => ({
      name,
      deterministic: true,
      hostBacked: false,
      ...flags,
    });
    expect(catalogLibraryProblems([entry("a", { hostBacked: true })])).toHaveLength(1);
    expect(catalogLibraryProblems([entry("b", { deterministic: false })])).toHaveLength(1);
    expect(catalogLibraryProblems([entry("c", { library: { name: "x", version: 1 } })])).toHaveLength(1);
    expect(catalogLibraryProblems([entry("d", { hostBacked: true, library: { name: "x", version: 2 } })])).toHaveLength(1);
  });
});

describe("a function's supply", () => {
  const injected: CatalogLibraryEntry[] = [
    ...real,
    { name: "sha384", deterministic: true, hostBacked: true, library: { name: "hashing", version: 2 } },
  ];

  it("answers pure functions and supplied libraries as supplied", () => {
    expect(catalogFunctionSupply("size", {})).toEqual({ supplied: true });
    expect(catalogFunctionSupply("json", { json: 1 })).toEqual({ supplied: true });
    expect(catalogFunctionSupply("sha256", { hashing: 3 })).toEqual({ supplied: true });
  });

  it("names the library missing, and a version a function joined after", () => {
    expect(catalogFunctionSupply("sha256", {})).toEqual({ supplied: false, library: "hashing", joinedAt: 1 });
    expect(catalogFunctionSupply("sha384", { hashing: 1 }, injected)).toEqual({
      supplied: false,
      library: "hashing",
      joinedAt: 2,
      suppliedVersion: 1,
    });
    expect(catalogFunctionSupply("sha384", { hashing: 2 }, injected)).toEqual({ supplied: true });
    expect(catalogKnownLibraries(injected).find((library) => library.name === "hashing")!.versions).toEqual([1, 2]);
  });

  it("registers only the functions of the libraries a host names", () => {
    const environment = new CelEnvironment({ unlistedVariablesAreDyn: true });
    registerFunctionCatalog(environment, { libraries: { base64: 1 }, handlers: { base64Encode: () => "e" } });
    expect(environment.evaluate("base64Encode('a')")).toBe("e");
    expect(environment.check("sha256('a')").valid).toBe(false);
    expect(environment.check("size('a')").valid).toBe(true);
  });
});
