import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { forwardReExportManifests } from "../src/re-export-forwarding.js";
import { rootLibraryExports } from "../src/resolve-zone-requirements.js";
import { stampedReexports } from "../src/reexport-selection.js";

const copy = (importPath: string[]): ResourceManifest =>
  ({
    kind: "Acme.Thing",
    metadata: { name: "item", module: "AcmeStore", forwardedExport: true, importPath },
  }) as unknown as ResourceManifest;

describe("re-export forwarding", () => {
  // The app imports the store as `Store` too, beside the library's own `Store`.
  const specs = [{ module: "AcmeLib", alias: "Store", name: "item" }];
  const aliasToModule = (module: string, alias: string) => (module === "AcmeLib" && alias === "Store" ? "AcmeStore" : undefined);

  const forwardedUnder = (instancePaths?: (module: string) => string[][] | undefined) => {
    const result = [copy(["AcmeLib", "Store"]), copy(["Store"])];
    forwardReExportManifests(result, specs, aliasToModule, instancePaths);
    return result.filter((m) => (m.metadata as { module?: string }).module === "AcmeLib").map((m) => (m.metadata as { importPath?: string[] }).importPath);
  };

  it("takes only the copy reached through the re-exporting module's own instance", () => {
    expect(forwardedUnder((module) => (module === "AcmeLib" ? [["AcmeLib"]] : undefined))).toEqual([["AcmeLib"]]);
  });
});

describe("re-export forwarding of a shared source", () => {
  const specs = [{ module: "AcmeLib", alias: "Store", name: "item" }];
  const aliasToModule = (module: string, alias: string) => (module === "AcmeLib" && alias === "Store" ? "AcmeStore" : undefined);

  it("takes the shared instance's copy whatever path reaches the re-exporting module", () => {
    // A shared module is one instance named by the module, not by the alias it is reached through.
    const result = [copy(["AcmeStore"])];
    forwardReExportManifests(result, specs, aliasToModule, () => [["App", "AcmeLib"]], (module) => module === "AcmeStore");
    const forwarded = result.filter((m) => (m.metadata as { module?: string }).module === "AcmeLib");
    expect(forwarded.map((m) => (m.metadata as { importPath?: string[] }).importPath)).toEqual([[]]);
  });
});

describe("an entry library's export surface", () => {
  it("holds the names its marked imports bring beside its written ones", () => {
    const library = {
      kind: "Telo.Library",
      metadata: { name: "AcmeLib", reexports: { kinds: ["Store.Put"], resources: ["Store.Item"] } },
      exports: { resources: ["Own"] },
    } as unknown as ResourceManifest;
    expect(stampedReexports(library).kinds).toEqual(["Store.Put"]);
    expect(rootLibraryExports([library], new Set(["AcmeLib"]))).toEqual([
      { module: "AcmeLib", exportedNames: new Set(["Own", "Item"]) },
    ]);
  });
});
