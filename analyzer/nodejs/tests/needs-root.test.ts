import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectModuleDocuments, flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/** A module's needs are read as `needs.<name>`; `resources.<need>` is refused
 *  naming that root, however the read is spelled. */

const HINT = "'site' is a need — write 'needs.site'";

/** An application needing `site`, holding `value` in its one resource. */
const app = (value: string) => `kind: Telo.Application
metadata: { name: Newsletter }
ports: { http: { env: PORT, default: 8080, protocol: http } }
needs: { site: { kind: Telo.PublicUrl, optional: true, parameters: { port: http } } }
---
kind: Telo.Value
metadata: { name: letter }
value: ${value}
`;

async function load(text: string) {
  const source: ManifestSource = {
    supports: () => true,
    read: async (url) => ({ text, source: url }),
    resolveRelative: (base) => base,
  };
  const graph = await new Loader([source]).loadGraph("/telo.yaml", { desugarImports: true });
  return { manifests: flattenForAnalyzer(graph), moduleDocuments: collectModuleDocuments(graph) };
}

async function findings(value: string) {
  const { manifests, moduleDocuments } = await load(app(value));
  return new StaticAnalyzer().analyze(manifests, { moduleDocuments }).map((d) => ({ code: d.code, message: d.message }));
}

describe("a need read under `resources`", () => {
  it.each([
    "resources.site.url",
    "resources.?site",
    "resources['site']",
    "resources[?'site']",
    "has(resources.site)",
    "has(resources.site.url)",
  ])("is refused in a field naming `needs`: %s", async (read) => {
    expect(await findings(`!cel "${read}"`)).toEqual([
      { code: "CEL_UNKNOWN_FIELD", message: `Telo.Value/letter: !cel: 'resources.site' is not defined: ${HINT}` },
    ]);
  });

  it.each([
    "resources.site != null",
    "resources.?site.hasValue()",
    "resources['site'] != null",
    "resources[?'site'].hasValue()",
    "has(resources.site)",
    "resources.site.url.host == 'news.example'",
  ])("is refused once in a choice naming its presence test: %s", async (read) => {
    expect(await findings(`!if { if: !cel "${read}", then: linked, else: plain }`)).toEqual([
      { code: "BRANCH_UNDECIDABLE", message: expect.stringContaining(`and ${HINT} ('needs.site != null' tests its presence).`) },
    ]);
  });
});

it("puts a module's needs in scope, closed over its entries and the fields of each type", async () => {
  const { manifests, moduleDocuments } = await load(app("Hello"));
  const registry = new AnalysisRegistry();
  new StaticAnalyzer().analyze(manifests, { moduleDocuments }, registry);
  const letter = manifests.find((m) => m.metadata?.name === "letter")!;
  const { properties } = registry.analysisOf(manifests).celScope.scopeAt(letter, "value").contextSchema!;
  expect(properties.needs).toMatchObject({
    properties: { site: { type: ["object", "null"], properties: { url: {} }, additionalProperties: false } },
    additionalProperties: false,
  });
  expect(Object.keys(properties.resources.properties)).toEqual(["letter"]);
});
