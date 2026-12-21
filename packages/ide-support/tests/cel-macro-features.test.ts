import type { ResourceDefinition, ResourceManifest } from "@telorun/sdk";
import { AnalysisRegistry } from "@telorun/analyzer";
import { describe, expect, it } from "vitest";
import { buildCompletions } from "../src/completions/build.js";
import { buildHover } from "../src/hover/build-hover.js";
import { buildSignatureHelp } from "../src/signature-help/build-signature-help.js";

const APP: ResourceManifest = {
  kind: "Telo.Application",
  metadata: { name: "TestApp", module: "test-app" },
  variables: {
    names: { env: "NAMES", type: "array", items: { type: "string" } },
    labels: { env: "LABELS", type: "object", additionalProperties: { type: "string" } },
  },
} as unknown as ResourceManifest;

const HANDLER = {
  kind: "Telo.Definition",
  metadata: { name: "Handler", module: "test-app" },
  extends: "Telo.Operation",
  schema: { type: "object", properties: { url: { type: "string", "x-telo-eval": "runtime" } } },
} as unknown as ResourceDefinition;

/** The document with its cursor at `|`, and the analysis of a matching set. */
function at(body: string) {
  const registry = new AnalysisRegistry();
  registry.registerModuleIdentity("std", "test-app");
  registry.registerImport("Test", "test-app", ["Handler"]);
  registry.registerDefinition(HANDLER);
  const resource = {
    kind: "Test.Handler",
    metadata: { name: "handler", module: "test-app" },
    url: { __cel: "''" },
  } as unknown as ResourceManifest;
  const marked = `kind: Telo.Application
metadata:
  name: TestApp
---
kind: Test.Handler
metadata:
  name: handler
url: !cel "${body}"
`;
  const offset = marked.indexOf("|");
  const before = marked.slice(0, offset).split("\n");
  return {
    text: marked.slice(0, offset) + marked.slice(offset + 1),
    line: before.length - 1,
    character: before[before.length - 1]!.length,
    registry,
    analysis: registry.analysisOf([APP, resource]),
  };
}

async function complete(body: string) {
  const { text, line, character, registry, analysis } = at(body);
  return buildCompletions(text, line, character, registry, undefined, undefined, analysis);
}

async function labels(body: string) {
  return (await complete(body)).map((r) => r.label);
}

describe("CEL macro completion", () => {
  it("offers the list macros after a list, computed receivers included", async () => {
    for (const body of ["variables.names.|", "[1, 2].filter(x, x > 1).ma|"]) {
      const found = await labels(body);
      expect(found).toEqual(expect.arrayContaining(["map", "filter", "transformList"]));
      expect(found).not.toContain("optMap");
    }
    const map = (await complete("variables.names.|")).find((r) => r.label === "map")!;
    expect(map.detail).toBe("list<T>.map(e, transform): list<U>  (+1 overloads)");
    expect(map.sortText).toBe("~map");
  });

  it("offers the optional macros after an optional, and none after a string", async () => {
    expect((await labels("optional.of(1).|")).sort()).toEqual(["optFlatMap", "optMap"]);
    expect(await labels("'a'.|")).toEqual([]);
  });

  it("offers a map's forms after a map, and no macro among a record's fields", async () => {
    const all = (await complete("variables.labels.|")).find((r) => r.label === "all")!;
    expect(all.documentation).toContain("map<K, V>.all(k, v, predicate): bool");
    expect(all.documentation).not.toContain("list<T>");
    expect((await labels("variables.|")).sort()).toEqual(["labels", "names"]);
  });

  it("offers `has` at a root position and `bind` under `cel.`", async () => {
    expect(await labels("h|")).toContain("has");
    expect(await labels("cel.|")).toEqual(["bind"]);
  });
});

describe("CEL macro hover and signature help", () => {
  it("describes a macro from the listing, for the receiver it is called on", () => {
    const { text, line, character, registry, analysis } = at("variables.names.fil|ter(n, n != '')");
    expect(buildHover(text, line, character, registry, undefined, analysis)?.contents).toBe(
      "```\nlist<T>.filter(e, predicate): list<T>\n```\n\nThe elements of a list, or the keys of a map, for which the predicate holds, in order.",
    );
  });

  it("marks the argument being written, in the first form that takes it", () => {
    const { text, line, character, analysis } = at("variables.names.map(n, n != '', |");
    const help = buildSignatureHelp(text, line, character, undefined, analysis)!;
    expect(help.signatures.map((s) => s.label)).toEqual([
      "list<T>.map(e, transform): list<U>",
      "list<T>.map(e, filter, transform): list<U>",
    ]);
    expect(help.activeSignature).toBe(1);
    expect(help.activeParameter).toBe(2);
  });
});
