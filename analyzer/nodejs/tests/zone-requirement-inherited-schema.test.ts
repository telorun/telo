import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A kind that `extends` another with no `base:` declares no zone annotations of
 * its own and holds its parent's. An application with a choice in it is checked
 * by configuration, which must read them as the unconditional check does.
 */

const LIBRARY = `kind: Telo.Library
metadata: { name: Acme }
exports: { kinds: [Scope, ChildScope, Wait, ChildWait] }
---
kind: Telo.Definition
metadata: { name: Scope }
extends: Telo.Task
controllers: ["pkg:npm/acme"]
schema:
  type: object
  properties:
    steps:
      type: array
      items: { $ref: "telo://manifest#/$defs/Step" }
      x-telo-provides-zone: {}
---
kind: Telo.Definition
metadata: { name: ChildScope }
extends: Self.Scope
---
kind: Telo.Definition
metadata: { name: Wait }
extends: Telo.Task
controllers: ["pkg:npm/acme"]
schema:
  type: object
  x-telo-requires-zone: { zone: Self.Scope, reason: nothing would resume it }
---
kind: Telo.Definition
metadata: { name: ChildWait }
extends: Self.Wait
`;

const application = (targets: string) => `kind: Telo.Application
metadata: { name: App }
imports: { Acme: ../acme/telo.yaml }
variables: { flag: { env: FLAG, type: boolean, default: false } }
targets: ${targets}
---
{ kind: Acme.ChildWait, metadata: { name: pause } }
---
kind: Acme.ChildScope
metadata: { name: scoped }
steps: [{ name: wait, invoke: !ref pause }]
---
kind: Telo.Sequence
metadata: { name: varying }
steps:
  - { name: pick, value: !if { if: !cel "variables.flag", then: 1, else: 2 } }
`;

const source = (files: Record<string, string>): ManifestSource => ({
  supports: () => true,
  async read(url: string) {
    const text = files[url];
    if (text === undefined) throw new Error(`File not found: ${url}`);
    return { text, source: url };
  },
  resolveRelative: (base: string, relative: string) => new URL(relative, `file://${base}`).pathname,
});

async function errors(targets: string): Promise<string[]> {
  const url = "/app/telo.yaml";
  const files = { [url]: application(targets), "/acme/telo.yaml": LIBRARY };
  const graph = await new Loader([source(files)]).loadGraph(url, { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { positions: collectFilePositions(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { resource: { name: string } }).resource.name}`);
}

describe("zone annotations inherited by a merge-form child, beside a choice", () => {
  it("holds the child to the parent's requirement", async () => {
    expect(await errors("[!ref pause, !ref varying]")).toEqual([
      "ZONE_REQUIREMENT_UNSATISFIED App",
    ]);
  });

  it("opens the parent's zone around the child's body", async () => {
    expect(await errors("[!ref scoped, !ref varying]")).toEqual([]);
  });
});
