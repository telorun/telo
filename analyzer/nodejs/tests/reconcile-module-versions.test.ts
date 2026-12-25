import { describe, expect, it } from "vitest";
import type { ImportEdge, LoadedFile, LoadedModule } from "../src/loaded-types.js";
import { reconcileModuleVersions, replacedImportFinding } from "../src/reconcile-module-versions.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { needGraphFromLoadedGraph, resolveNeedTable } from "../src/need-table.js";
import { inMemorySource } from "./in-memory-manifest-source.js";

function lib(name: string, version: string, imports?: Record<string, string>) {
  const lines = [
    "kind: Telo.Library",
    "metadata:",
    `  name: ${name}`,
    `  version: ${version}`,
  ];
  if (imports) {
    lines.push("imports:");
    for (const [alias, source] of Object.entries(imports)) lines.push(`  ${alias}: ${source}`);
  }
  return lines.join("\n") + "\n";
}

function loaderFor(files: Record<string, string>): Loader {
  return new Loader([inMemorySource(files)]);
}

/** Entry application importing the given alias → ref pairs. */
function app(imports: Record<string, string>) {
  const lines = [
    "kind: Telo.Application",
    "metadata: { name: app, version: 1.0.0 }",
    "imports:",
  ];
  for (const [alias, source] of Object.entries(imports)) lines.push(`  ${alias}: ${source}`);
  return lines.join("\n");
}

describe("reconcileModuleVersions via loadGraph", () => {
  it("hoists a same-major skew to the higher version silently", async () => {
    // app imports oci://ghcr.io/telorun/shared@0.2.0 directly; sub imports oci://ghcr.io/telorun/shared@0.1.0.
    const files: Record<string, string> = {
      "/ws/telo.yaml": app({ Shared: "oci://ghcr.io/telorun/shared@0.2.0", Sub: "oci://ghcr.io/telorun/sub@1.0.0" }),
      "oci://ghcr.io/telorun/shared@0.2.0": lib("shared", "0.2.0"),
      "oci://ghcr.io/telorun/sub@1.0.0": lib("sub", "1.0.0", { Old: "oci://ghcr.io/telorun/shared@0.1.0" }),
      "oci://ghcr.io/telorun/shared@0.1.0": lib("shared", "0.1.0"),
    };

    const graph = await loaderFor(files).loadGraph("/ws/telo.yaml", { desugarImports: true });

    // Additive pre-1.0 hoist: redirect happens, but no diagnostic is emitted.
    expect(graph.versionDiagnostics).toHaveLength(0);

    // Loser (0.1.0) redirected to winner (0.2.0).
    expect(graph.overrides.get("oci://ghcr.io/telorun/shared@0.1.0")).toBe("oci://ghcr.io/telorun/shared@0.2.0");

    // sub's edge was repointed in place at the winner.
    expect(graph.importEdges.get("oci://ghcr.io/telorun/sub@1.0.0")?.get("Old")?.targetSource).toBe(
      "oci://ghcr.io/telorun/shared@0.2.0",
    );
  });

  it("reconciles two versions of the same OCI module", async () => {
    // An OCI module has no registry `<namespace>/<name>`; the ref minus its tag
    // is the location identity, so the skew reconciles like any other.
    const files: Record<string, string> = {
      "/ws/telo.yaml": app({
        Shared: "oci://ghcr.io/acme/shared@0.2.0",
        Sub: "oci://ghcr.io/acme/sub@1.0.0",
      }),
      "oci://ghcr.io/acme/shared@0.2.0": lib("shared", "0.2.0"),
      "oci://ghcr.io/acme/sub@1.0.0": lib("sub", "1.0.0", {
        Old: "oci://ghcr.io/acme/shared@0.1.0",
      }),
      "oci://ghcr.io/acme/shared@0.1.0": lib("shared", "0.1.0"),
    };

    const graph = await loaderFor(files).loadGraph("/ws/telo.yaml", { desugarImports: true });

    expect(graph.versionDiagnostics).toHaveLength(0);
    expect(graph.overrides.get("oci://ghcr.io/acme/shared@0.1.0")).toBe(
      "oci://ghcr.io/acme/shared@0.2.0",
    );
  });

  it("does not reconcile same-named modules published to different origins", async () => {
    // `shared` under two different registry paths is two different modules —
    // reconciling them would drop one and break its kinds.
    const files: Record<string, string> = {
      "/ws/telo.yaml": app({ A: "oci://ghcr.io/telorun/shared@0.1.0", B: "acme/shared@0.2.0" }),
      "oci://ghcr.io/telorun/shared@0.1.0": lib("shared", "0.1.0"),
      "acme/shared@0.2.0": lib("shared", "0.2.0"),
    };

    const graph = await loaderFor(files).loadGraph("/ws/telo.yaml", { desugarImports: true });

    expect(graph.versionDiagnostics).toHaveLength(0);
    expect(graph.overrides.size).toBe(0);
  });

  it("does not reconcile local libraries that merely share a name", async () => {
    // A relative path addresses one file on disk, not a published location, so
    // two local libraries both named `widget` stay distinct.
    const files: Record<string, string> = {
      "/ws/telo.yaml": app({ A: "./a", B: "./b" }),
      "/ws/a/telo.yaml": lib("widget", "0.1.0"),
      "/ws/b/telo.yaml": lib("widget", "0.2.0"),
    };

    const graph = await loaderFor(files).loadGraph("/ws/telo.yaml", { desugarImports: true });

    expect(graph.versionDiagnostics).toHaveLength(0);
    expect(graph.overrides.size).toBe(0);
  });

  it("flags an incompatible major mismatch as an error", async () => {
    const files: Record<string, string> = {
      "/ws/telo.yaml": app({ Shared: "oci://ghcr.io/telorun/shared@2.0.0", Sub: "oci://ghcr.io/telorun/sub@1.0.0" }),
      "oci://ghcr.io/telorun/shared@2.0.0": lib("shared", "2.0.0"),
      "oci://ghcr.io/telorun/sub@1.0.0": lib("sub", "1.0.0", { Old: "oci://ghcr.io/telorun/shared@1.0.0" }),
      "oci://ghcr.io/telorun/shared@1.0.0": lib("shared", "1.0.0"),
    };

    const graph = await loaderFor(files).loadGraph("/ws/telo.yaml", { desugarImports: true });

    expect(graph.versionDiagnostics).toHaveLength(1);
    expect(graph.versionDiagnostics[0].code).toBe("MODULE_VERSION_CONFLICT");
    expect(graph.versionDiagnostics[0].severity).toBe(1); // Error
    // A winner is still chosen (max version) so analysis collapses to one copy.
    expect(graph.overrides.get("oci://ghcr.io/telorun/shared@1.0.0")).toBe("oci://ghcr.io/telorun/shared@2.0.0");
  });

  it("does not emit a spurious DUPLICATE_IMPORT_ALIAS for the skewed shared module", async () => {
    // Mirrors the real bug: two versions of `shared` each carry the same inline
    // import (`Inner`). Pre-reconcile both copies reach analyze() and the alias
    // `Inner` collides in scope `shared`. Post-reconcile only one copy survives.
    const files: Record<string, string> = {
      "/ws/telo.yaml": app({ Shared: "oci://ghcr.io/telorun/shared@0.2.0", Sub: "oci://ghcr.io/telorun/sub@1.0.0" }),
      "oci://ghcr.io/telorun/shared@0.2.0": lib("shared", "0.2.0", { Inner: "oci://ghcr.io/telorun/inner@0.1.0" }),
      "oci://ghcr.io/telorun/sub@1.0.0": lib("sub", "1.0.0", { Old: "oci://ghcr.io/telorun/shared@0.1.0" }),
      "oci://ghcr.io/telorun/shared@0.1.0": lib("shared", "0.1.0", { Inner: "oci://ghcr.io/telorun/inner@0.1.0" }),
      "oci://ghcr.io/telorun/inner@0.1.0": lib("inner", "0.1.0"),
    };

    const graph = await loaderFor(files).loadGraph("/ws/telo.yaml", { desugarImports: true });
    const diagnostics = new StaticAnalyzer().analyze(flattenForAnalyzer(graph));

    expect(diagnostics.find((d) => d.code === "DUPLICATE_IMPORT_ALIAS")).toBeUndefined();
    // The additive skew reconciles silently — no version diagnostic.
    expect(graph.versionDiagnostics).toHaveLength(0);
  });

  it("leaves the losing version, and what only it imports, out of the need table", async () => {
    const missingNeed = "needs:\n  thing:\n    kind: Self.Missing\n";
    const files: Record<string, string> = {
      "/ws/telo.yaml": app({ Shared: "oci://ghcr.io/telorun/shared@0.2.0", Sub: "oci://ghcr.io/telorun/sub@1.0.0" }),
      "oci://ghcr.io/telorun/shared@0.2.0": lib("shared", "0.2.0"),
      "oci://ghcr.io/telorun/sub@1.0.0": lib("sub", "1.0.0", { Old: "oci://ghcr.io/telorun/shared@0.1.0" }),
      "oci://ghcr.io/telorun/shared@0.1.0":
        lib("shared", "0.1.0", { Helper: "oci://ghcr.io/telorun/helper@1.0.0" }) + missingNeed,
      "oci://ghcr.io/telorun/helper@1.0.0": lib("helper", "1.0.0") + missingNeed,
    };

    const graph = await loaderFor(files).loadGraph("/ws/telo.yaml", { desugarImports: true });
    const table = resolveNeedTable(
      needGraphFromLoadedGraph(graph, {
        resolveKind: () => undefined,
        needType: () => undefined,
        isKind: () => false,
      }),
    );

    expect(graph.overrides.has("oci://ghcr.io/telorun/shared@0.1.0")).toBe(true);
    expect(graph.unloaded!.modules.has("oci://ghcr.io/telorun/helper@1.0.0")).toBe(true);
    expect(table.problems).toEqual([]);
  });

  it("keeps what it read and does not load apart, its edges as written", async () => {
    const refused = "/ws/refused/telo.yaml";
    const files: Record<string, string> = {
      "/ws/telo.yaml": app({ Shared: "oci://r.test/shared@0.2.0", Sub: "oci://r.test/sub@1.0.0", Refused: "./refused" }),
      "oci://r.test/shared@0.2.0": lib("Shared", "0.2.0"),
      "oci://r.test/sub@1.0.0": lib("Sub", "1.0.0", { Old: "oci://r.test/shared@0.1.0" }),
      "oci://r.test/shared@0.1.0": lib("Shared", "0.1.0", { Next: "oci://r.test/sub@0.9.0" }),
      "oci://r.test/sub@0.9.0": lib("Sub", "0.9.0", { Old: "oci://r.test/shared@0.1.0" }),
      [refused]: "kind: Telo.Application\nmetadata: { name: Refused }\n",
    };

    const { modules, importEdges, unloaded } = await loaderFor(files).loadGraph("/ws/telo.yaml", { desugarImports: true });
    const targets = (edges: typeof importEdges) =>
      [...edges].flatMap(([file, byAlias]) => [...byAlias].map(([alias, edge]) => [file, alias, edge.targetSource]));

    expect([...modules.keys()]).toEqual(["/ws/telo.yaml", "oci://r.test/shared@0.2.0", "oci://r.test/sub@1.0.0"]);
    expect(targets(importEdges)).toEqual([
      ["/ws/telo.yaml", "Shared", "oci://r.test/shared@0.2.0"],
      ["/ws/telo.yaml", "Sub", "oci://r.test/sub@1.0.0"],
      ["oci://r.test/sub@1.0.0", "Old", "oci://r.test/shared@0.2.0"],
    ]);
    expect([...unloaded!.modules.keys()].sort()).toEqual([refused, "oci://r.test/shared@0.1.0", "oci://r.test/sub@0.9.0"]);
    expect(targets(unloaded!.importEdges)).toEqual([
      ["oci://r.test/shared@0.1.0", "Next", "oci://r.test/sub@0.9.0"],
      ["oci://r.test/sub@0.9.0", "Old", "oci://r.test/shared@0.1.0"],
    ]);
  });

  it("takes the lower spelling of a source reached under two, whichever import is written first", () => {
    const module = (source: string, kind: string, version: string): LoadedModule => ({
      owner: { source, text: "", manifests: [{ kind, metadata: { name: "Acme", version } }] } as unknown as LoadedFile,
      partials: [],
    });
    const edge = (targetSource: string, targetRef: string): ImportEdge => ({
      targetSource,
      targetRef,
      targetModule: "Acme",
      targetNamespace: null,
    });
    for (const [first, second] of [["b", "a"], ["a", "b"]]) {
      const imports = new Map([
        ["One", edge("oci://r.test/acme@1.0.0", `oci://r.test/${first}@1.0.0`)],
        ["Two", edge("oci://r.test/acme@1.0.0", `oci://r.test/${second}@1.0.0`)],
        ["Newer", edge("oci://r.test/acme@2.0.0", "oci://r.test/a@2.0.0")],
      ]);
      const read = {
        rootSource: "/ws/telo.yaml",
        modules: new Map([
          ["/ws/telo.yaml", module("/ws/telo.yaml", "Telo.Application", "1.0.0")],
          ["oci://r.test/acme@1.0.0", module("oci://r.test/acme@1.0.0", "Telo.Library", "1.0.0")],
          ["oci://r.test/acme@2.0.0", module("oci://r.test/acme@2.0.0", "Telo.Library", "2.0.0")],
        ]),
        importEdges: new Map([["/ws/telo.yaml", imports]]),
        scopedImportEdges: new Map(),
      };
      const finding = replacedImportFinding(reconcileModuleVersions(read), "/ws/telo.yaml", imports.get("One")!, "One");
      expect(finding?.message).toMatch(/^Module 'oci:\/\/r\.test\/a' is imported/);
    }
  });
});
