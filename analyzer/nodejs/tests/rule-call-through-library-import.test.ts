import { collectFilePositions } from "../src/diagnostic-location.js";
import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A library's rule calling a function its own import exports runs in an
 * importer's analysis as in the library's own, though the importer never
 * imports that module itself.
 */

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

const TEXT = `kind: Telo.Library
metadata: { name: AcmeText, version: 0.1.0 }
exports:
  resources: [lower]
---
kind: Telo.Function
metadata: { name: lower }
params: [{ name: value, schema: { type: string } }]
returns: { schema: { type: string } }
body: !cel "value.lowerAscii()"
`;

const STORE = `kind: Telo.Library
metadata: { name: AcmeStore, version: 0.1.0 }
imports:
  Text: ../text/telo.yaml
exports:
  kinds: [Users, Login]
---
kind: Telo.Definition
metadata: { name: Users }
capability: Telo.Provider
controllers:
  - pkg:telo/local/js?path=./x.mjs#X
schema:
  type: object
  additionalProperties: false
  properties:
    users: { type: object, additionalProperties: { type: object } }
  x-telo-resource-rules:
    - in: /users
      condition: !cel "Text.lower(key) == key"
      code: USER_NOT_LOWER
      message: is not lower case.
  x-telo-referrer-rules:
    - condition: !cel "Text.lower(referrer.metadata.name) == referrer.metadata.name"
      code: LOGIN_NOT_LOWER
      message: is not lower case.
---
kind: Telo.Definition
metadata: { name: Login }
capability: Telo.Provider
controllers:
  - pkg:telo/local/js?path=./x.mjs#X
schema:
  type: object
  additionalProperties: false
  properties:
    users: { x-telo-ref: { kind: Self.Users, use: dependency } }
`;

const OTHER = `kind: Telo.Library
metadata: { name: AcmeOther, version: 0.1.0 }
imports:
  Text: ../text/telo.yaml
`;

const APP = `kind: Telo.Application
metadata: { name: App }
imports:
  Store: ../store/telo.yaml
  Other: ../other/telo.yaml
---
kind: Store.Users
metadata: { name: users }
users: { Alice: {}, bob: {} }
---
kind: Store.Login
metadata: { name: Admin }
users: !ref users
`;

async function analyzed() {
  const files = { "/text/telo.yaml": TEXT, "/store/telo.yaml": STORE, "/other/telo.yaml": OTHER, "/app/telo.yaml": APP };
  const graph = await new Loader([source(files)]).loadGraph("/app/telo.yaml", { desugarImports: true });
  const manifests = flattenForAnalyzer(graph);
  return new StaticAnalyzer().analyze(
    manifests,
    { moduleDocuments: collectModuleDocuments(graph), positions: collectFilePositions(graph) },
    new AnalysisRegistry(),
  );
}

describe("a library's rule calling its own import's function in an importer's analysis", () => {
  it("evaluates the call and reports the violation alone", async () => {
    const diagnostics = await analyzed();
    const rules = diagnostics
      .filter((d) => (d.data as { rule?: string } | undefined)?.rule === "USER_NOT_LOWER")
      .map((d) => [d.code, (d.data as { path?: string }).path]);
    expect(rules).toEqual([["RESOURCE_RULE_VIOLATED", "users.Alice"]]);
  });

  it("evaluates a referrer rule's call and reports the violation alone", async () => {
    const diagnostics = await analyzed();
    const rules = diagnostics
      .filter((d) => (d.data as { rule?: string } | undefined)?.rule === "LOGIN_NOT_LOWER")
      .map((d) => [d.code, (d.data as { path?: string }).path]);
    expect(rules).toEqual([["REFERRER_RULE_VIOLATED", "users"]]);
  });
});
