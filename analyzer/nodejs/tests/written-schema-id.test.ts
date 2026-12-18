import { describe, expect, it } from "vitest";
import { AliasResolver } from "../src/alias-resolver.js";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import { libraryReexports } from "../src/reexport-selection.js";
import { canonicalShapeSchema, resolveSchemaTypeRefs } from "../src/resolve-schema-type-refs.js";
import type { AnalysisDiagnostic, ManifestSource } from "../src/types.js";
import { writtenModuleOf, type WrittenModuleGraph } from "../src/written-schema-id.js";
import type { ResourceManifest } from "@telorun/sdk";

function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative(base: string, relative: string): string {
      const resolved = new URL(relative, `file://${base}`).pathname;
      return /\.[^/]+$/.test(resolved) ? resolved : `${resolved}/telo.yaml`;
    },
  };
}

const load = (files: Record<string, string>) =>
  new Loader([inMemorySource(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });

/** A library named `Shared` declaring a shape `X` whose `output` is of `type`,
 *  and a kind `Client` taking an `X` by its written canonical id. */
const sharedLibrary = (type: string) => `kind: Telo.Library
metadata: { name: Shared, version: 1.0.0 }
exports: { kinds: [Client], resources: [client, X] }
---
kind: Telo.JsonSchema
metadata: { name: X }
schema: { type: object, properties: { output: { type: ${type} } }, required: [output] }
---
kind: Telo.Definition
metadata: { name: Client }
capability: Telo.Invocable
controllers: [pkg:npm/@acme/client@1.0.0#Client]
schema: { type: object }
inputType:
  type: object
  properties: { payload: { $ref: "telo:Shared/X" } }
  required: [payload]
---
kind: Self.Client
metadata: { name: client }
`;

const LIBRARIES = { "/app/a/telo.yaml": sharedLibrary("integer"), "/app/b/telo.yaml": sharedLibrary("string") };

const twoClients = (a: string, b: string, extra = "") => `kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports: { A: ./a, B: ./b }
targets:
  - invoke: !ref A.client
    inputs: { payload: { output: ${a} } }
  - invoke: !ref B.client
    inputs: { payload: { output: ${b} } }
${extra}`;

/** No message names a module by an identity's digest suffix. */
function expectNoIdentityInMessages(diagnostics: readonly AnalysisDiagnostic[]): void {
  for (const d of diagnostics) expect(d.message).not.toMatch(/-[0-9a-f]{12}\b/);
}

describe("a written canonical schema id", () => {
  it("names the writer's own module, so two libraries sharing a name each read their own shape", async () => {
    const matching = await analyzeLoadedGraph(await load({ ...LIBRARIES, "/app/telo.yaml": twoClients("7", "b") }));
    expect(matching.diagnostics).toEqual([]);

    const swapped = await analyzeLoadedGraph(await load({ ...LIBRARIES, "/app/telo.yaml": twoClients("seven", "8") }));
    expect(swapped.diagnostics.map((d) => ({ code: d.code, path: (d.data as { path?: string }).path }))).toEqual([
      { code: "CONTRACT_INPUTS_MISMATCH", path: "targets[0].inputs.payload.output" },
      { code: "CONTRACT_INPUTS_MISMATCH", path: "targets[1].inputs.payload.output" },
    ]);
    expectNoIdentityInMessages(swapped.diagnostics);
  });

  it("is refused where the writer imports two modules of the name", async () => {
    const shape = `---
kind: Telo.JsonSchema
metadata: { name: Wrapped }
schema: { type: object, properties: { x: { $ref: "telo:Shared/X" } } }
`;
    const { diagnostics } = await analyzeLoadedGraph(await load({ ...LIBRARIES, "/app/telo.yaml": twoClients("7", "b", shape) }));
    expect(diagnostics.map((d) => ({ code: d.code, data: d.data }))).toEqual([
      {
        code: "SCHEMA_TYPE_REF_AMBIGUOUS",
        data: { resource: { kind: "Telo.JsonSchema", name: "Wrapped" }, filePath: "/app/telo.yaml", path: "schema.properties.x.$ref" },
      },
    ]);
    expect(diagnostics[0]!.message).toBe(
      "Telo.JsonSchema/Wrapped: schema $ref 'telo:Shared/X' names the module 'Shared', and 2 modules carry that name: " +
        "'/app/a/telo.yaml' and '/app/b/telo.yaml'. Write `telo://<Alias>/X` through the import of the one you mean.",
    );
  });

  it("brings each library's own shape into a re-export selection", async () => {
    const wrapper = (target: string) => `kind: Telo.Library
metadata: { name: Wrapper, version: 1.0.0 }
imports:
  S: { source: ${target}, reexport: true }
---
kind: Telo.Definition
metadata: { name: Use }
capability: Telo.Runnable
controllers: [pkg:npm/@acme/use@1.0.0#Use]
schema:
  type: object
  properties:
    client: { x-telo-ref: { kind: S.Client, use: dependency } }
`;
    const graph = await load({
      ...LIBRARIES,
      "/app/w1/telo.yaml": wrapper("../a"),
      "/app/w2/telo.yaml": wrapper("../b"),
      "/app/telo.yaml": `kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports: { W1: ./w1, W2: ./w2 }
targets:
  - invoke: !ref first
    inputs: { output: 7 }
  - invoke: !ref second
    inputs: { output: 7 }
---
kind: Telo.Definition
metadata: { name: First }
capability: Telo.Invocable
controllers: [pkg:npm/@acme/probe@1.0.0#Probe]
schema: { type: object }
inputType: { $ref: "telo://W1/X" }
---
kind: Telo.Definition
metadata: { name: Second }
capability: Telo.Invocable
controllers: [pkg:npm/@acme/probe@1.0.0#Probe]
schema: { type: object }
inputType: { $ref: "telo://W2/X" }
---
kind: Acme.First
metadata: { name: first }
---
kind: Acme.Second
metadata: { name: second }
`,
    });
    const brought = (source: string) =>
      libraryReexports(graph, graph.modules.get(source)!).entries.filter((entry) => entry.name === "X");
    expect(brought("/app/w1/telo.yaml")).toEqual([{ list: "resources", name: "X", alias: "S", owner: "Shared" }]);
    expect(brought("/app/w2/telo.yaml")).toEqual([{ list: "resources", name: "X", alias: "S", owner: "Shared" }]);
    // W1 brings a's X (an integer `output`), W2 the suffixed b's (a string one).
    const { diagnostics } = await analyzeLoadedGraph(graph);
    expect(diagnostics.map((d) => ({ code: d.code, path: (d.data as { path?: string }).path }))).toEqual([
      { code: "CONTRACT_INPUTS_MISMATCH", path: "targets[1].inputs.output" },
    ]);
    expectNoIdentityInMessages(diagnostics);
  });

  it("in a template body entry names the module whose definition writes the body", async () => {
    /** `sharedLibrary` whose `Client` is templated: its body entry takes an `X`. */
    const templated = (type: string) => `kind: Telo.Library
metadata: { name: Shared, version: 1.0.0 }
exports: { kinds: [Client], resources: [client, X] }
---
kind: Telo.JsonSchema
metadata: { name: X }
schema: { type: object, properties: { output: { type: ${type} } }, required: [output] }
---
kind: Telo.Definition
metadata: { name: Client }
capability: Telo.Invocable
schema: { type: object }
inputType: { type: object, properties: { output: { type: ${type} } }, required: [output] }
resources:
  - kind: Telo.Value
    metadata: { name: answer }
    inputType: { kind: Telo.JsonSchema, schema: { $ref: "telo:Shared/X" } }
    value: { done: true }
invoke: !ref answer
inputs:
  output: !cel "inputs.output"
---
kind: Self.Client
metadata: { name: client }
`;
    const app = (extra = "") => `kind: Telo.Application
metadata: { name: Acme, version: 1.0.0 }
imports: { A: ./a, B: ./b }
targets:
  - !ref check
---
kind: Telo.Sequence
metadata: { name: check }
steps:
  - { name: aDeclared, invoke: { kind: A.Client }, inputs: { output: 7 } }
  - { name: bDeclared, invoke: { kind: B.Client }, inputs: { output: b } }
  - { name: aExported, invoke: !ref A.client, inputs: { output: 8 } }
  - { name: bExported, invoke: !ref B.client, inputs: { output: c } }
${extra}`;
    const files = { "/app/a/telo.yaml": templated("integer"), "/app/b/telo.yaml": templated("string") };

    const consumed = await analyzeLoadedGraph(await load({ ...files, "/app/telo.yaml": app() }));
    expect(consumed.diagnostics).toEqual([]);

    const written = await analyzeLoadedGraph(
      await load({
        ...files,
        "/app/telo.yaml": app(`---
kind: Telo.JsonSchema
metadata: { name: Wrapped }
schema: { type: object, properties: { x: { $ref: "telo:Shared/X" } } }
`),
      }),
    );
    expect(written.diagnostics.map((d) => ({ code: d.code, path: (d.data as { path?: string }).path }))).toEqual([
      { code: "SCHEMA_TYPE_REF_AMBIGUOUS", path: "schema.properties.x.$ref" },
    ]);
  });

  it("keeps the ids canonicalization minted when the passes run again", () => {
    // Two modules named `Shared`: the bare name's holder and a suffixed one,
    // which imports the holder as `Other`.
    const graph: WrittenModuleGraph = {
      nameOf: (id) => (id === "Shared" || id === "Shared-0123456789ab" ? "Shared" : undefined),
      importTargetsOf: (writer) => (writer === "Shared-0123456789ab" ? ["Shared"] : []),
      modulesNamed: (name) => (name === "Shared" ? ["Shared", "Shared-0123456789ab"] : []),
      sourceOf: (id) => `/${id}/telo.yaml`,
    };
    const suffixed = new AliasResolver();
    suffixed.registerUngatedAlias("Self", "Shared-0123456789ab");
    suffixed.registerImport("Other", "Shared");
    suffixed.bindWrittenModules((name, writer) => writtenModuleOf(name, writer, graph));
    const manifest = {
      kind: "Telo.JsonSchema",
      metadata: { name: "Y", module: "Shared-0123456789ab" },
      schema: {
        type: "object",
        properties: { own: { $ref: "telo:Shared/X" }, holder: { $ref: "telo://Other/X" } },
      },
    } as unknown as ResourceManifest;
    const minted = { own: { $ref: "telo:Shared-0123456789ab/X" }, holder: { $ref: "telo:Shared/X" } };

    resolveSchemaTypeRefs([manifest], undefined, new Map([["Shared-0123456789ab", suffixed]]));
    const schema = (manifest as unknown as { schema: Record<string, any> }).schema;
    expect(schema.properties).toEqual(minted);
    resolveSchemaTypeRefs([manifest], undefined, new Map([["Shared-0123456789ab", suffixed]]));
    expect(schema.properties).toEqual(minted);
    expect(canonicalShapeSchema(schema, "Shared-0123456789ab", suffixed).properties).toEqual(minted);
  });
});
