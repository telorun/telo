import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { roleRoster } from "../src/role-roster.js";
import { collectFilePositions } from "../src/diagnostic-location.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * A templated kind's `observed:` is typed over its body entries' declared
 * `status:` and held to its own; it reads the body's entries alone, and an entry
 * it reads must be one the kind's dispatch starts.
 */

function inMemorySource(files: Record<string, string>): ManifestSource {
  return {
    supports() {
      return true;
    },
    async read(url: string) {
      const text = files[url];
      if (text === undefined) throw new Error(`File not found: ${url}`);
      return { text, source: url };
    },
    resolveRelative(base: string, relative: string): string {
      return new URL(relative, `file://${base}`).pathname;
    },
  };
}

async function check(text: string): Promise<string[]> {
  const url = "/app/telo.yaml";
  const graph = await new Loader([inMemorySource({ [url]: text })]).loadGraph(url, { desugarImports: true });
  return new StaticAnalyzer()
    .analyze(flattenForAnalyzer(graph), { positions: collectFilePositions(graph) })
    .filter((d) => d.severity === 1)
    .map((d) => `${d.code} ${(d.data as { path?: string }).path}: ${d.message}`);
}

/** A tally kind whose `observed:` is `mapping`, running `counter` and holding `idle`. */
const tally = (mapping: string, start = "run: !ref counter") => `kind: Telo.Application
metadata: { name: App }
---
kind: Telo.Definition
metadata: { name: Counter }
extends: Telo.Task
controllers:
  - pkg:telo/local/js?path=./counter.mjs#Counter
schema: { type: object, properties: {} }
status:
  type: object
  properties:
    runs: { type: integer }
---
kind: Telo.Definition
metadata: { name: Tally }
extends: Telo.Task
schema: { type: object, properties: {} }
status:
  type: object
  properties:
    total: { type: integer }
resources:
  - { kind: Self.Counter, metadata: { name: counter } }
  - { kind: Self.Counter, metadata: { name: idle } }
${start}
${mapping}
`;

describe("a templated kind's observed: mapping", () => {
  it("is clean when it maps a started entry's status onto status:", async () => {
    expect(await check(tally(`observed: { total: !cel "resources.counter.status.runs" }`))).toEqual([]);
  });

  it("is CEL_TYPE_ERROR where its value does not fit status:", async () => {
    const found = await check(tally(`observed: { total: !cel "string(resources.counter.status.runs)" }`));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^CEL_TYPE_ERROR observed\.total: /);
  });

  it("is CEL_UNKNOWN_FIELD for a read of anything but a body entry", async () => {
    const found = await check(tally(`observed: { total: !cel "resources.elsewhere.status.runs" }`));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^CEL_UNKNOWN_FIELD observed\.total: /);
  });

  it("is refused by the built-in schema on a kind with a controller", async () => {
    const text = tally("", "").replace(
      "resources:\n  - { kind: Self.Counter, metadata: { name: counter } }\n  - { kind: Self.Counter, metadata: { name: idle } }\n",
      "controllers: [pkg:telo/local/js?path=./tally.mjs#Tally]\nobserved: { total: 1 }\n",
    );
    expect(await check(text)).toEqual(["SCHEMA_VIOLATION observed: Telo.Definition/Tally: /observed is not allowed here"]);
  });

  it("is OBSERVED_STATE_NEVER_RUN for an entry nothing the kind dispatches to starts", async () => {
    expect(await check(tally(`observed: { total: !cel "resources.idle.status.runs" }`))).toEqual([
      "OBSERVED_STATE_NEVER_RUN observed.total: Telo.Definition/Tally: 'observed:' reads 'idle', which reports its observed state only while it is running, and nothing this kind dispatches to starts it. Name it in 'targets:' or the dispatch slot, or invoke it from a step of an entry that runs.",
    ]);
  });
});

describe("status: on a kind whose role is never dispatched", () => {
  /** A controller-backed kind of `role` declaring `status:`. */
  const kind = (role: string) => `kind: Telo.Application
metadata: { name: App }
---
kind: Telo.Definition
metadata: { name: Thing }
extends: ${role}
controllers:
  - pkg:telo/local/js?path=./thing.mjs#Thing
schema: { type: object, properties: {} }
status:
  type: object
  properties:
    seen: { type: integer }
`;

  it("refuses every role whose observedState is none, and accepts every other", async () => {
    for (const role of roleRoster().filter((e) => e.role && e.declarable)) {
      const found = (await check(kind(role.name))).filter((line) => line.startsWith("OBSERVED_STATE_"));
      expect(found.map((line) => line.split(":")[0]), role.name).toEqual(
        role.observedState === "none" ? ["OBSERVED_STATE_UNREPORTED status"] : [],
      );
    }
  });

  it("is a templated kind's one refusal, whatever its observed: says", async () => {
    const text = tally(`observed: { total: !cel "resources.counter.status.runs" }`, "mount: !ref plate")
      .replace("metadata: { name: Tally }\nextends: Telo.Task", "metadata: { name: Tally }\nextends: Telo.Mount")
      .replace(
        "  - { kind: Self.Counter, metadata: { name: idle } }\n",
        "  - { kind: Self.Counter, metadata: { name: idle } }\n  - { kind: Self.Plate, metadata: { name: plate } }\n",
      )
      .concat("---\nkind: Telo.Definition\nmetadata: { name: Plate }\nextends: Telo.Mount\ncontrollers: [pkg:telo/local/js?path=./plate.mjs#Plate]\n");
    expect((await check(text)).map((line) => line.split(":")[0])).toEqual(["OBSERVED_STATE_UNREPORTED status"]);
  });
});
