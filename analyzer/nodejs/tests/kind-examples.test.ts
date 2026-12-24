import { posix } from "node:path";
import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph, DependencyVerdictMemo, Loader, locateDiagnostic, StaticAnalyzer, type ManifestSource } from "../src/index.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/** CEL beneath the JSON Schema keyword `examples` of a kind document is text: held to its engine
 *  and its syntax, in the module that wrote it, and read by nothing. */

const APP = "/app/telo.yaml";
const LIBRARY = "/lib/telo.yaml";

function sourceOf(files: Record<string, string>): ManifestSource {
  return {
    supports: () => true,
    async read(url) {
      const text = files[url];
      if (text === undefined) throw new Error(`no fixture at ${url}`);
      return { text, source: url };
    },
    resolveRelative: (base, relative) => (relative.startsWith("oci://") ? relative : posix.join(posix.dirname(base), relative, "telo.yaml")),
  };
}

/** What `telo check <entry>` reports, each as its code, its file, its path and its severity. */
async function check(entry: string, files: Record<string, string>) {
  const graph = await new Loader([sourceOf(files)]).loadGraph(entry, { desugarImports: true });
  const { diagnostics } = await analyzeLoadedGraph(graph, { memo: new DependencyVerdictMemo() });
  return diagnostics.map((d) => ({
    code: d.code,
    severity: d.severity,
    file: locateDiagnostic(graph, d)?.source ?? (d.data as { filePath?: string }).filePath,
    path: (d.data as { path?: string }).path,
  }));
}

const app = (source = "../lib", ports = "api: { env: API_PORT, protocol: http, default: 8080 }") => `
kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
imports: { Lib: { source: ${JSON.stringify(source)} } }
ports: { ${ports} }
targets: [!ref x, !ref main]
---
kind: Telo.Value
metadata: { name: x }
value: { port: !cel "ports.api" }
---
kind: Lib.Thing
metadata: { name: main }
`;

const library = (definition: string) => `
kind: Telo.Library
metadata: { name: Lib, version: 1.0.0 }
exports: { kinds: [Thing] }
---
kind: Telo.Definition
metadata: { name: Thing }
extends: Telo.Value
${definition}
`;

const EXAMPLES = library(`base: { value: 1 }
schema:
  type: object
  examples:
    - port: !cel "ports.http"
      name: !interpolate "\${{ module.nope }} \${{ Self.nope(1) }}"
  properties:
    port: { examples: [!cel "resources.x.status.y"] }
`);

describe("CEL in a kind's examples", () => {
  it("is judged against no scope and read by nothing, for an importer and its own module", async () => {
    expect(await check(APP, { [APP]: app(), [LIBRARY]: EXAMPLES })).toEqual([]);
    expect(await check(LIBRARY, { [LIBRARY]: EXAMPLES })).toEqual([]);
  });

  it("leaves a port only an example names unused", async () => {
    const ports = "api: { env: API_PORT, protocol: http, default: 8080 }, http: { env: HTTP_PORT, protocol: http, default: 8081 }";
    expect(await check(APP, { [APP]: app(undefined, ports), [LIBRARY]: EXAMPLES })).toEqual([
      { code: "UNUSED_DECLARATION", severity: 2, file: APP, path: "ports.http" },
    ]);
  });

  it("must parse, reported where it is written and never against the importer", async () => {
    const malformed = library(`base: { value: 1 }
schema:
  type: object
  properties: { port: { examples: [!cel "ports."] } }
`);
    const written = { code: "CEL_SYNTAX_ERROR", severity: 1, file: LIBRARY, path: "schema.properties.port.examples[0]" };
    expect(await check(LIBRARY, { [LIBRARY]: malformed })).toEqual([written]);
    expect(await check(APP, { [APP]: app(), [LIBRARY]: malformed })).toEqual([written]);
    const published = "oci://registry.test/lib@1.0.0";
    expect(await check(APP, { [APP]: app(published), [published]: malformed })).toEqual([
      { code: "CEL_SYNTAX_ERROR", severity: 2, file: APP, path: "imports.Lib" },
    ]);
    // A run compiles the library's documents and leaves the example as written.
    const compiled = await new Loader([sourceOf({ [LIBRARY]: malformed })]).loadGraph(LIBRARY, { desugarImports: true, compile: true });
    expect(compiled.errors).toEqual([]);
  });

  it("must be a tag some engine owns", () => {
    const manifests = [
      { kind: "Telo.Library", metadata: { name: "Lib", source: "telo.yaml" } },
      { kind: "Telo.Definition", metadata: { name: "Thing", module: "Lib" }, extends: "Telo.Value", schema: { examples: [makeTaggedSentinel("nope", "x")] } },
    ] as unknown as ResourceManifest[];
    const found = new StaticAnalyzer().analyze(withSyntheticPositions(manifests));
    expect(found.map((d) => [d.code, (d.data as { path?: string }).path])).toEqual([["UNKNOWN_ENGINE", "schema.examples[0]"]]);
  });

  it("reaches every schema a kind document holds", async () => {
    const need = `
---
kind: Telo.NeedType
metadata: { name: Access }
fields: { url: { type: string, examples: [!cel "module.nope"] } }
parameters: { type: object, properties: { size: { type: string, examples: [!cel "module.nope"] } } }
---
kind: Telo.Definition
metadata: { name: fn }
extends: Telo.Function
params: [{ name: a, schema: { type: integer, examples: [!cel "module.nope"] } }]
returns: { schema: { type: integer, examples: [!cel "module.nope"] } }
---
kind: Telo.Abstract
metadata: { name: Contract }
extends: Telo.Operation
status: { type: object, properties: { at: { type: string, examples: [!cel "module.nope"] } } }
inputType: { type: object, $defs: { A: { type: string, examples: [!cel "module.nope"] } } }
outputType:
  kind: Telo.JsonSchema
  schema: { type: object, allOf: [{ properties: { at: { type: string, examples: [!cel "module.nope"] } } }] }
`;
    expect((await check(LIBRARY, { [LIBRARY]: EXAMPLES + need })).filter((d) => d.code === "CEL_UNKNOWN_FIELD")).toEqual([]);
  });

  it("is the keyword's alone: a property named so, a template body's field and another data keyword are judged", async () => {
    const named = library(`schema:
  type: object
  properties:
    examples: { type: string, default: !cel "module.property" }
    other: { type: string, default: !cel "module.fallback" }
resources:
  - kind: Telo.Value
    metadata: { name: inner }
    value: { examples: [!cel "module.body"] }
provide: { kind: Telo.Value, name: !ref inner }
`);
    const unknown = (await check(LIBRARY, { [LIBRARY]: named })).filter((d) => d.code === "CEL_UNKNOWN_FIELD").map((d) => d.path);
    expect(unknown).toEqual(["schema.properties.examples.default", "schema.properties.other.default", "resources[0].value.examples[0]"]);
  });

  it("is a site of its own beside a choice, varied by none of what it names", async () => {
    const chosen = `
kind: Telo.Application
metadata: { name: App, version: 1.0.0 }
imports: { Lib: { source: ../lib } }
variables: { on: { env: ON, type: boolean, default: false } }
targets: [!ref main]
--- !if
if: !cel "variables.on"
metadata: { name: x }
then: { kind: Telo.Value, value: 1 }
else: { kind: Lib.Thing }
---
kind: Lib.Thing
metadata: { name: main }
`;
    const malformed = EXAMPLES.replace("ports.http", "ports.");
    expect(await check(APP, { [APP]: chosen, [LIBRARY]: EXAMPLES })).toEqual([]);
    expect((await check(APP, { [APP]: chosen, [LIBRARY]: malformed })).map((d) => d.code)).toEqual(["CEL_SYNTAX_ERROR"]);
  });
});
