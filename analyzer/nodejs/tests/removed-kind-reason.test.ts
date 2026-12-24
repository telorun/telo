import { describe, expect, it } from "vitest";
import { analyzeLoadedGraph } from "../src/graph-analysis.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

const OLDER = "oci://registry.test/acme@1.0.0";
const NEWER = "oci://registry.test/acme@1.1.0";

/** A version of the library that removed the kind `Gone`, for `reason` where it states one. */
const library = (version: string, reason: string | undefined) => `kind: Telo.Library
metadata: { name: Acme, version: ${version} }
exports: { kinds: [Here] }
${
  reason === undefined
    ? ""
    : `migrations:
  GONE_REMOVED:
    reason: ${reason}
    rules:
      - rewrite: Self.Gone
        match: { type: object, required: [legacy] }
        set: { kind: Self.Here }
`
}---
kind: Telo.Definition
metadata: { name: Here }
extends: Telo.Operation
schema: { type: object }
`;

const AT_KIND = "kind: Acme.Gone\nmetadata: { name: gone }\n";
const AT_REF = `kind: Telo.Definition
metadata: { name: Holder }
extends: Telo.Provider
schema:
  type: object
  properties: { slot: { x-telo-ref: { kind: Acme.Gone, use: call } } }
`;

/** `UNDEFINED_KIND` of an application importing both versions, in the order `imports` writes. */
async function undefinedKinds(imports: string, document: string, older: string | undefined, newer: string | undefined) {
  const files: Record<string, string> = {
    "/app/telo.yaml": `kind: Telo.Application\nmetadata: { name: App }\nimports: { ${imports} }\n---\n${document}`,
    [OLDER]: library("1.0.0", older),
    [NEWER]: library("1.1.0", newer),
  };
  const source: ManifestSource = {
    supports: () => true,
    read: async (url) => ({ text: files[url]!, source: url }),
    resolveRelative: (_base, relative) => relative,
  };
  const graph = await new Loader([source]).loadGraph("/app/telo.yaml", { desugarImports: true });
  const { diagnostics } = await analyzeLoadedGraph(graph);
  return diagnostics.filter((d) => d.code === "UNDEFINED_KIND").map((d) => d.message);
}

const OLDER_FIRST = `Other: "${OLDER}", Acme: "${NEWER}"`;
const NEWER_FIRST = `Acme: "${NEWER}", Other: "${OLDER}"`;
const UNDECLARED = "No Telo.Definition found for kind 'Acme.Gone': module 'Acme' declares no kind 'Gone'.";

describe("why a kind was removed, where two versions of its library are loaded", () => {
  it.each([
    ["a kind, the older loaded first", OLDER_FIRST, AT_KIND, ""],
    ["a kind, the newer loaded first", NEWER_FIRST, AT_KIND, ""],
    ["a reference slot, the older loaded first", OLDER_FIRST, AT_REF, "x-telo-ref at 'schema.properties.slot': "],
    ["a reference slot, the newer loaded first", NEWER_FIRST, AT_REF, "x-telo-ref at 'schema.properties.slot': "],
  ])("is quoted from the version the application loads, at %s", async (_case, imports, document, place) => {
    expect(await undefinedKinds(imports, document, "older reason", "newer reason")).toEqual([
      `${place}${UNDECLARED} It was removed: newer reason`,
    ]);
  });

  it("is not quoted where only the replaced version states it", async () => {
    expect(await undefinedKinds(OLDER_FIRST, AT_KIND, "older reason", undefined)).toEqual([UNDECLARED]);
  });
});
