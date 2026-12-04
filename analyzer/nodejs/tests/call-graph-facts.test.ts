import { join } from "node:path";
import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { observeCallGraphBuilds, observeReferenceWalks, referrerSlotsOf, type CallGraph } from "../src/call-graph.js";
import { keyIsOpen } from "../src/cel-site-judgements.js";
import type { DefinitionLookup } from "../src/definition-registry.js";
import { doorReferrers, doorRequests, type DoorLayers, type DoorScope } from "../src/key-door.js";
import { analysisOrder, type SharedLayer } from "../src/key-parts.js";
import { MANIFEST_READING, ScopedNameResolver } from "../src/scoped-name-resolver.js";
import { buildCallGraphBefore } from "./call-graph-before.js";
import { fileCorpus, loadFile, ROOT } from "./configuration-corpus.js";
import { generatedCorpus, loadGenerated } from "./configuration-cost-fixtures.js";

/**
 * A declaration's outgoing references are a fact of the declaration, walked
 * once; the call graph links them, and a key reads them with no graph.
 */

type Loaded = Awaited<ReturnType<typeof loadFile>>;

const analyse = (loaded: Loaded) =>
  new StaticAnalyzer().analyze(loaded.manifests, { moduleDocuments: loaded.moduleDocuments, positions: loaded.positions });

/** A graph as the previous builder's is compared with it: every node, each
 *  resource's steps, and every edge, in order. */
function graphLines(graph: Pick<CallGraph, "nodes" | "edges" | "steps">): string[] {
  const out: string[] = [];
  for (const [id, node] of graph.nodes) {
    if (node.type === "step") {
      out.push(`step ${JSON.stringify({ ...node, step: undefined })}`);
      continue;
    }
    out.push(`resource ${id} ${node.kind} ${node.name} ${JSON.stringify([node.scoped, node.scopeOwner, node.scopeSite, node.scopeRegions])}`);
    out.push(`steps ${id} ${graph.steps(id).map((step) => step.id).join(" ")}`);
  }
  for (const edge of graph.edges) out.push(`edge ${JSON.stringify(edge)}`);
  return out;
}

/** Where the graph built from facts first differs from the previous builder's
 *  over the same set, or undefined. */
function difference(before: CallGraph, after: CallGraph): string | undefined {
  const expected = graphLines(before);
  const actual = graphLines(after);
  for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
    if (expected[i] !== actual[i]) return `#${i}\n  before ${expected[i]}\n  after  ${actual[i]}`;
  }
  for (const [id, node] of after.nodes) {
    const was = before.nodes.get(id)!;
    if (node.type === "resource" && was.type === "resource" && node.manifest !== was.manifest) return `${id}: another manifest`;
    if (node.type === "step" && was.type === "step" && node.step !== was.step) return `${id}: another step`;
  }
  return undefined;
}

describe("a declaration's references", () => {
  it(
    "are walked once per declaration and registry, linked into the previous builder's graph edge for edge, and read by no key through a graph",
    async () => {
      const inKey: string[] = [];
      const differing: string[] = [];
      const repeated: string[] = [];
      const walked = new WeakMap<object, WeakMap<object, number>>();
      let reading = "";
      let builds = 0;
      let walks = 0;
      const stopBuilds = observeCallGraphBuilds((resources, registry, options, graph) => {
        builds++;
        if (keyIsOpen()) inKey.push(reading);
        const found = difference(buildCallGraphBefore(resources, registry, options) as unknown as CallGraph, graph);
        if (found) differing.push(`${reading} ${found}`);
      });
      const stopWalks = observeReferenceWalks((declaration, registry) => {
        walks++;
        let byDeclaration = walked.get(registry);
        if (!byDeclaration) walked.set(registry, (byDeclaration = new WeakMap()));
        const count = (byDeclaration.get(declaration) ?? 0) + 1;
        byDeclaration.set(declaration, count);
        const m = declaration as ResourceManifest;
        if (count > 1) repeated.push(`${reading}: ${m.kind}/${String(m.metadata?.name)} walked ${count} times`);
      });
      try {
        for (const file of fileCorpus()) {
          reading = file;
          analyse(await loadFile(join(ROOT, file)));
        }
        for (const [name, text] of generatedCorpus()) {
          reading = name;
          analyse(await loadGenerated(name, text));
        }
      } finally {
        stopBuilds();
        stopWalks();
      }
      expect(builds).toBeGreaterThan(0);
      expect(walks).toBeGreaterThan(0);
      expect(inKey).toEqual([]);
      expect(repeated).toEqual([]);
      expect(differing.slice(0, 5)).toEqual([]);
    },
    580_000,
  );
});

/**
 * A door holding `own` over a shared layer of `shared`, covering every
 * referrer, and the call graph the door used to build over both layers.
 */
function doorOver(
  own: readonly ResourceManifest[],
  shared: readonly ResourceManifest[],
  defs: DefinitionLookup,
  options: Parameters<typeof buildCallGraphBefore>[2],
) {
  const sharedLayer = {
    manifests: shared,
    names: new ScopedNameResolver(shared, MANIFEST_READING),
  } as unknown as SharedLayer;
  const hidden = new Set<ResourceManifest>();
  const layers: DoorLayers = {
    own,
    names: new ScopedNameResolver(own, MANIFEST_READING, { resolver: sharedLayer.names, order: analysisOrder, hidden }),
    shared: sharedLayer,
    hidden,
  };
  const names = new Set([...own, ...shared].map((m) => m.metadata?.name).filter((n): n is string => typeof n === "string"));
  const scope = {
    site: "(every referrer)",
    names: { declarationsNamed: () => [] },
    coverage: { names: new Set(), wholeReads: new Map(), named: new Set(), outcomes: new Set(), parts: new Map(), referrers: names, presence: false },
  } as unknown as DoorScope;
  const requests = doorRequests(layers, scope, doorReferrers(defs, options), false, []);
  const ownSet = new Set(own);
  const whole = [...own, ...shared.filter((m) => !ownSet.has(m))].sort(analysisOrder);
  return { requests, graph: buildCallGraphBefore(whole, defs, options) as unknown as CallGraph };
}

const describeSlots = (slots: readonly { manifest: ResourceManifest; path: string }[]) =>
  slots.map((slot) => `${slot.manifest.metadata?.name} ${slot.path}`);

/** The fixtures holding a rule reading a declaration's referrers. */
const REFERRER_FIXTURES = [
  "analyzer/nodejs/tests/__fixtures__/referrer-facts/telo.yaml",
  "analyzer/nodejs/tests/__fixtures__/resource-rule-co-referrers/telo.yaml",
  "analyzer/nodejs/tests/__fixtures__/resource-rule-co-referrers/choice.yaml",
  "analyzer/nodejs/tests/__fixtures__/referrer-variants/telo.yaml",
  "analyzer/nodejs/tests/__fixtures__/context-withheld/destination/choice.yaml",
  "analyzer/nodejs/tests/__fixtures__/co-referrers/scoped/telo.yaml",
  "tests/referrer-rule-co-referrers.yaml",
  "tests/__fixtures__/configurations/referrer-rule-co-referrers-choice.yaml",
];

describe("a door covering every referrer", () => {
  it("answers each declaration's referrers as the call graph over both layers does, in order", async () => {
    const differing: string[] = [];
    let asked = 0;
    for (const file of REFERRER_FIXTURES) {
      const sets: Array<{ resources: ResourceManifest[]; registry: DefinitionLookup; options: Parameters<typeof buildCallGraphBefore>[2] }> = [];
      const stop = observeCallGraphBuilds((resources, registry, options) => {
        if (!keyIsOpen()) sets.push({ resources: [...resources], registry, options });
      });
      try {
        analyse(await loadFile(join(ROOT, file)));
      } finally {
        stop();
      }
      expect(sets.length, file).toBeGreaterThan(0);
      for (const { resources, registry, options } of sets) {
        // Every other declaration the key's own, the rest the shared layer's.
        const own = resources.filter((_, i) => i % 2 === 1);
        const { requests, graph } = doorOver(own, resources, registry, options);
        for (const m of resources) {
          asked++;
          const expected = describeSlots(referrerSlotsOf(graph, m));
          const actual = describeSlots(requests.referrersOf(m));
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            differing.push(`${file} ${m.kind}/${m.metadata?.name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
          }
        }
      }
    }
    expect(asked).toBeGreaterThan(0);
    expect(differing).toEqual([]);
  }, 240_000);

  it("finds a scope member's reference, one through each import of a library imported twice, and no step's dispatch", async () => {
    const loaded = await loadFile(join(ROOT, REFERRER_FIXTURES[0]!));
    let found: { resources: ResourceManifest[]; registry: DefinitionLookup; options: Parameters<typeof buildCallGraphBefore>[2] } | undefined;
    const stop = observeCallGraphBuilds((resources, registry, options) => {
      if (!keyIsOpen() && resources.some((m) => m.metadata?.name === "viaSecond")) found ??= { resources: [...resources], registry, options };
    });
    try {
      analyse(loaded);
    } finally {
      stop();
    }
    const { resources, registry, options } = found!;
    const { requests } = doorOver([], resources, registry, options);
    const named = (name: string, importPath?: string) =>
      resources.find(
        (m) =>
          m.metadata?.name === name &&
          (importPath === undefined || JSON.stringify((m.metadata as { importPath?: unknown }).importPath) === importPath),
      )!;
    expect(describeSlots(requests.referrersOf(named("shared")))).toEqual(["top bucket", "scoped bucket"]);
    expect(describeSlots(requests.referrersOf(named("store", '["First"]')))).toEqual(["viaFirst bucket"]);
    expect(describeSlots(requests.referrersOf(named("store", '["Second"]')))).toEqual(["viaSecond bucket"]);
    expect(describeSlots(requests.referrersOf(named("worker")))).toEqual([]);
  });
});
