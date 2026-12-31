import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RuntimeError } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { registerLoadedGraph, type RegisteredGraph } from "../src/graph-registration.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { ROOT } from "./configuration-corpus.js";
import { entryFailureRefusal, loadRefusal } from "../src/load-refusal.js";
import { Loader } from "../src/manifest-loader.js";
import { ManifestSourceFailure } from "../src/sources/source-failure.js";
import { DiagnosticSeverity, type AnalysisDiagnostic, type ManifestSource } from "../src/types.js";
import { NEED_TABLE_MARK } from "../src/validate-needs.js";

const ENTRY = "/ws/telo.yaml";

function memorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new ManifestSourceFailure("not-found", `file://${url}`);
      return { text, source: url };
    },
    resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
  };
}

/** The Rust rows are `entry_failure_refusal`'s in `analyzer/rust/src/load_refusal.rs`. */
describe("entryFailureRefusal", () => {
  const platformError = Object.assign(new Error("ENOENT: no such file or directory, open '/ws/telo.yaml'"), { code: "ENOENT" });
  it.each([
    ["a source failure", new ManifestSourceFailure("not-found", "file:///ws/telo.yaml", { cause: platformError }), "ERR_MANIFEST_READ_FAILED"],
    ["a Telo runtime error, under its own code", new RuntimeError("ERR_EGRESS_DENIED", "egress to x.test is denied"), "ERR_EGRESS_DENIED"],
    ["an error with a platform code, never that code", platformError, "ERR_MANIFEST_READ_FAILED"],
    ["a plain error", new Error("No source found for: ftp://x.test/a"), "ERR_MANIFEST_READ_FAILED"],
  ])("refuses %s in its own words, carrying nothing", (_, error, code) => {
    expect(entryFailureRefusal(error)).toEqual({ code, message: error.message, carried: [] });
  });
});

describe("loadRefusal", () => {
  it("raises an import failure whose error is no Telo runtime error under the diagnostic's code", async () => {
    // What Node's fileURLToPath throws for a file URL naming a host, on POSIX.
    const platformError = Object.assign(new TypeError('File URL host must be "localhost" or empty on linux'), {
      code: "ERR_INVALID_FILE_URL_HOST",
    });
    const files = memorySource({
      [ENTRY]: "kind: Telo.Application\nmetadata: { name: App }\nimports: { Lib: file://somehost/x }\n",
    });
    const source: ManifestSource = {
      ...files,
      async read(url: string) {
        if (url.startsWith("file://somehost/")) throw platformError;
        return files.read(url);
      },
    };
    const graph = await new Loader([source]).loadGraph(ENTRY, { desugarImports: true });
    expect(graph.errors[0]?.error).toBe(platformError);
    const refusal = await loadRefusal(graph, ENTRY, {
      buildModuleArtifacts: () => {},
      register: () => ({ manifests: [], rootModuleDocument: undefined }),
      analyze: () => [],
    });
    expect(refusal?.code).toBe("ERR_INVALID_IMPORT_SOURCE");
  });


  it("raises a need-table finding of the analysis under its twin, whatever configurations hold it", async () => {
    const graph = await new Loader([memorySource({ [ENTRY]: "kind: Telo.Application\nmetadata: { name: App }\n" })]).loadGraph(
      ENTRY,
      { desugarImports: true },
    );
    const collision: AnalysisDiagnostic = {
      severity: DiagnosticSeverity.Error,
      code: "DUPLICATE_RESOURCE_NAME",
      message: "Need 'a' collides with resource 'a' declared in module 'App'.",
      data: {
        filePath: ENTRY,
        path: "needs.a",
        resource: { kind: "Telo.Application", name: "App" },
        configurations: [{ "variables.pick": true }],
        [NEED_TABLE_MARK]: true,
      },
    };
    const refusal = await loadRefusal(graph, ENTRY, {
      buildModuleArtifacts: () => {},
      register: () => ({ manifests: [], rootModuleDocument: undefined }),
      analyze: () => [collision],
    });
    expect(refusal).toEqual({
      code: "ERR_DUPLICATE_RESOURCE",
      message: `${ENTRY}: Need 'a' collides with resource 'a' declared in module 'App'. (ERR_DUPLICATE_RESOURCE)`,
      carried: [{ diagnostic: collision, code: "ERR_DUPLICATE_RESOURCE" }],
    });
  });

  describe("a need-table finding over a real graph", () => {
    const FIXTURE = join(ROOT, "tests/__fixtures__/needs/agreement/duplicate");
    const fileSource: ManifestSource = {
      supports: () => true,
      async read(url: string) {
        const path = url.startsWith("file://") ? fileURLToPath(url) : url;
        const file = statSync(path).isDirectory() ? join(path, "telo.yaml") : path;
        return { text: readFileSync(file, "utf8"), source: pathToFileURL(file).href };
      },
      resolveRelative: (base: string, relative: string) => new URL(relative, base).href,
    };

    async function refuse(entry: string) {
      const graph = await new Loader([fileSource]).loadGraph(entry, { desugarImports: true });
      let registered: RegisteredGraph | undefined;
      return loadRefusal(graph, entry, {
        buildModuleArtifacts: () => {},
        register: () => {
          registered = registerLoadedGraph(graph, new AnalysisRegistry());
          return {
            manifests: registered.manifests,
            rootModuleDocument: registered.manifests.find((m) => m.kind === "Telo.Application" || m.kind === "Telo.Library"),
          };
        },
        analyze: () =>
          new StaticAnalyzer().analyzeRegistered(
            registered!.manifests,
            { moduleDocuments: registered!.moduleDocuments, applicationSources: registered!.applicationSources },
            registered!.registration,
          ),
      });
    }

    it("keeps where the library writes a dependency's finding, re-reported at the import", async () => {
      const refusal = await refuse(join(FIXTURE, "telo.yaml"));
      expect(refusal?.code).toBe("ERR_NEED_DUPLICATE");
      const found = refusal?.carried.find(
        (f): f is { diagnostic: AnalysisDiagnostic; code?: string } => "diagnostic" in f && f.diagnostic.code === "NEED_DUPLICATE",
      );
      expect(found?.code).toBe("ERR_NEED_DUPLICATE");
      expect((found?.diagnostic.data as { writtenAt?: unknown }).writtenAt).toEqual({
        filePath: expect.stringMatching(/duplicate\/lib\/telo\.yaml$/),
        path: "needs.second",
        resource: { kind: "Telo.Library", name: "NeedDuplicate" },
      });
    });

    it("carries no written place for a finding in the entry's own module", async () => {
      const refusal = await refuse(join(FIXTURE, "../address-port-unknown/telo.yaml"));
      expect(refusal?.code).toBe("ERR_NEED_PARAMETERS_INVALID");
      const found = refusal?.carried.find((f) => "diagnostic" in f && f.diagnostic.code === "NEED_PARAMETERS_INVALID");
      expect(found).toBeDefined();
      expect((found as { diagnostic: AnalysisDiagnostic }).diagnostic.data).not.toHaveProperty("writtenAt");
    });
  });
});
