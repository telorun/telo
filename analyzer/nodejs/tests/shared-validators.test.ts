import { describe, expect, it } from "vitest";
import {
  analyzeDependencies,
  analyzeLoadedGraph,
  DependencyVerdictMemo,
  Loader,
  validatorCompiles,
  type LoadedGraph,
} from "../src/index.js";

/** The graph of the entry `main`, `files` read by path. */
function load(files: Readonly<Record<string, readonly string[]>>, main = "/app/telo.yaml"): Promise<LoadedGraph> {
  const source = {
    supports: () => true,
    read: async (url: string) => ({ text: `${files[url]!.join("\n")}\n`, source: url }),
    resolveRelative: (_base: string, relative: string) => relative,
  };
  return new Loader([source]).loadGraph(main, { desugarImports: true });
}

/** A library whose kind `Lamp` holds a named shape, varying where `size` is a choice. */
const fixtures = (size: string): string[] => [
  "kind: Telo.Library",
  "metadata: { name: Fixtures }",
  "variables: { metric: { type: boolean, default: true } }",
  "exports: { kinds: [Lamp] }",
  "---",
  "kind: Telo.JsonSchema",
  "metadata: { name: Size }",
  `schema: ${size}`,
  "---",
  "kind: Telo.Definition",
  "metadata: { name: Lamp }",
  "extends: Telo.Provider",
  "controllers: [pkg:telo/local/js?path=./lamp.mjs#Lamp]",
  'schema: { type: object, additionalProperties: false, properties: { size: { $ref: "telo://Self/Size" } } }',
];

/** An application importing `n` libraries, each declaring one lamp of a shared kind. */
const households = (n: number): Record<string, string[]> => ({
  "/fixtures/telo.yaml": fixtures("{ type: integer }"),
  "/app/telo.yaml": [
    "kind: Telo.Application",
    "metadata: { name: Households }",
    "imports:",
    ...Array.from({ length: n }, (_, i) => `  Room${i}: /room${i}/telo.yaml`),
  ],
  ...Object.fromEntries(
    Array.from({ length: n }, (_, i) => [
      `/room${i}/telo.yaml`,
      [
        "kind: Telo.Library",
        `metadata: { name: Room${i} }`,
        "imports: { Fixtures: /fixtures/telo.yaml }",
        "exports: { resources: [lamp] }",
        "---",
        "kind: Fixtures.Lamp",
        "metadata: { name: lamp }",
        `size: ${i}`,
      ],
    ]),
  ),
});

describe("the validators of the libraries one application loads", () => {
  it("are compiled once for every library holding the same schemas", async () => {
    const compiles = async (n: number) => {
      const graph = await load(households(n));
      const before = validatorCompiles();
      const { diagnostics } = await analyzeDependencies(graph, { memo: new DependencyVerdictMemo() });
      expect(diagnostics).toEqual([]);
      return validatorCompiles() - before;
    };
    const few = await compiles(2);
    expect(few).toBeGreaterThan(0);
    expect(await compiles(6)).toBe(few);
  }, 120_000);

  it("are compiled apart for a schema whose reference names another shape in each configuration", async () => {
    // `size: big` is no integer: refused where `metric` holds, and only there.
    const library = [
      ...fixtures('!if { if: !cel "variables.metric", then: { type: integer }, else: { type: string } }'),
      "---",
      "kind: Self.Lamp",
      "metadata: { name: spare }",
      "size: big",
    ];
    const own = await analyzeLoadedGraph(await load({ "/fixtures/telo.yaml": library }, "/fixtures/telo.yaml"));
    const entry = ["kind: Telo.Application", "metadata: { name: App }", "imports: { Fixtures: { source: /fixtures/telo.yaml, variables: { metric: !cel \"variables.metric\" } } }", "variables: { metric: { env: METRIC, type: boolean } }"];
    const { diagnostics } = await analyzeDependencies(await load({ "/app/telo.yaml": entry, "/fixtures/telo.yaml": library }), {
      memo: new DependencyVerdictMemo(),
    });
    expect(diagnostics.map((d) => [d.code, (d.data as { configurations?: unknown }).configurations])).toEqual([
      ["SCHEMA_VIOLATION", [{ "variables.metric": true }]],
    ]);
    expect(diagnostics).toEqual(own.diagnostics);
  }, 120_000);
});
