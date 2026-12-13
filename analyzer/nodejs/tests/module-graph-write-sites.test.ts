import type { ResourceManifest } from "@telorun/sdk";
import { makeTaggedSentinel } from "@telorun/templating";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { joinConcretePath, parseConcretePath } from "@telorun/sdk";
import { collectModuleDocuments } from "../src/index.js";
import { flattenForAnalyzer } from "../src/flatten-for-analyzer.js";
import { Loader } from "../src/manifest-loader.js";
import type { GraphNode, GraphPort, ModuleGraph } from "../src/module-graph.js";
import type { ManifestSource } from "../src/types.js";

const KINDS = `kind: Telo.Application
metadata: { name: Acme }
targets:
  - !ref job
---
kind: Telo.Definition
metadata: { name: Job }
capability: Telo.Runnable
schema: { type: object }
---
kind: Telo.Definition
metadata: { name: Menu }
capability: Telo.Runnable
schema:
  type: object
  additionalProperties: false
  properties:
    nav:
      type: object
      additionalProperties: false
      required: [mode, items]
      properties:
        mode: { const: bar }
        items:
          type: array
          items:
            oneOf:
              - type: object
                additionalProperties: false
                required: [type, page]
                properties:
                  type: { const: page }
                  page: { x-telo-ref: { kind: Telo.Runnable, use: schema } }
                  text: { type: string }
              - type: object
                additionalProperties: false
                required: [type, target, content]
                properties:
                  type: { const: node }
                  target: { x-telo-ref: { kind: Telo.Runnable, use: schema } }
                  content: { type: array, items: { type: string } }
    links:
      type: array
      items:
        oneOf:
          - type: object
            additionalProperties: false
            required: [type, text, to]
            properties:
              type: { const: link }
              text: { type: string }
              to: { x-telo-ref: { kind: Telo.Runnable, use: schema } }
          - type: object
            additionalProperties: false
            required: [type]
            properties:
              type: { const: divider }
    entries:
      type: array
      items:
        type: object
        additionalProperties: false
        required: [handler, parts]
        properties:
          handler: { x-telo-ref: { kind: Telo.Runnable, use: schema } }
          parts: { type: array, minItems: 1, items: { type: string } }
    lifecycle:
      type: object
      additionalProperties: false
      required: [stage, hooks]
      properties:
        stage: { const: boot }
        hooks:
          type: array
          items:
            type: object
            additionalProperties: false
            required: [run, retries, policy]
            properties:
              run: { x-telo-ref: { kind: Telo.Runnable, use: schema } }
              retries: { type: integer, default: 3 }
              policy:
                type: object
                additionalProperties: false
                required: [mode]
                properties:
                  mode: { enum: [strict] }
    theme.accent: { x-telo-ref: { kind: Telo.Runnable, use: schema } }
    checks:
      type: array
      x-telo-topology-role: entries
      items:
        type: object
        additionalProperties: false
        required: [level]
        properties:
          level: { const: warn }
          run: { x-telo-ref: { kind: Telo.Runnable, use: schema } }
    trigger:
      type: object
      additionalProperties: false
      required: [mode, run]
      properties:
        mode: { const: auto }
        run: { x-telo-ref: { kind: Telo.Runnable, use: schema } }
---
kind: Acme.Job
metadata: { name: job }
`;

/** A module as written, loaded and analysed through the real pipeline. */
async function load(files: Record<string, string>, entry: string) {
  const source: ManifestSource = {
    supports: () => true,
    async read(at: string) {
      const text = files[at];
      if (text === undefined) throw new Error(`File not found: ${at}`);
      return { text, source: at };
    },
    resolveRelative: (base: string, relative: string) => {
      const resolved = new URL(relative, `file://${base}`).pathname;
      return resolved.endsWith(".yaml") ? resolved : `${resolved}/telo.yaml`;
    },
  };
  const loaded = await new Loader([source]).loadGraph(entry, { desugarImports: true });
  expect(loaded.errors).toEqual([]);
  const manifests = flattenForAnalyzer(loaded);
  const moduleDocuments = collectModuleDocuments(loaded);
  const registry = new AnalysisRegistry();
  const diagnostics = new StaticAnalyzer().analyze(manifests, { moduleDocuments }, registry);
  const root = manifests.find(
    (m) => (m.kind === "Telo.Application" || m.kind === "Telo.Library") && m.metadata?.source === loaded.entry.owner.source,
  )!;
  const options = { root, entryModule: root.metadata!.name as string };
  const graph = registry.analysisOf(manifests).moduleGraph(registry.moduleGraphDeps(manifests, options), options);
  return { manifests, moduleDocuments, diagnostics, graph };
}

async function menuGraph(menu: string) {
  return (await load({ "/acme/telo.yaml": `${KINDS}---\nkind: Acme.Menu\nmetadata: { name: menu }\n${menu}` }, "/acme/telo.yaml"))
    .graph;
}

function port(graph: ModuleGraph, slot: string): GraphPort | undefined {
  return graph.nodes.find((n) => n.name === "menu")!.ports.find((p) => p.slot === slot);
}

const WRITTEN_NAV = `nav:
  mode: bar
  items:
    - { type: page, page: !ref job }
    - { type: node, target: !ref job, content: [a] }
`;

const WRITTEN_LIFECYCLE = `lifecycle:
  stage: boot
  hooks: []
`;

describe("what a new value is written with", () => {
  it("writes a tagged union item's tag before its reference", async () => {
    const graph = await menuGraph(WRITTEN_NAV);
    expect(port(graph, "nav.items[].page")).toMatchObject({
      addPath: "nav.items[2].page",
      addMembers: [{ path: "nav.items[2].type", value: "page" }],
    });
  });

  it("writes every required member that has one value: a tag and an empty list", async () => {
    const graph = await menuGraph(WRITTEN_NAV);
    expect(port(graph, "nav.items[].target")?.addMembers).toEqual([
      { path: "nav.items[2].type", value: "node" },
      { path: "nav.items[2].content", value: [] },
    ]);
  });

  it("withholds a site whose item needs a member with no single value", async () => {
    const graph = await menuGraph("links: []\n");
    expect(port(graph, "links[].to")).toBeUndefined();
  });

  it("withholds a site whose item needs a list of at least one entry", async () => {
    const graph = await menuGraph("entries: []\n");
    expect(port(graph, "entries[].handler")).toBeUndefined();
  });

  it("writes a member's declared default", async () => {
    const graph = await menuGraph(WRITTEN_LIFECYCLE);
    expect(port(graph, "lifecycle.hooks[].run")?.addMembers).toContainEqual({
      path: "lifecycle.hooks[0].retries",
      value: 3,
    });
  });

  it("fills a required object with its own required members", async () => {
    const graph = await menuGraph(WRITTEN_LIFECYCLE);
    expect(port(graph, "lifecycle.hooks[].run")?.addMembers).toContainEqual({
      path: "lifecycle.hooks[0].policy",
      value: { mode: "strict" },
    });
  });

  it("creates an absent container above the item with its own members", async () => {
    const graph = await menuGraph("");
    expect(port(graph, "lifecycle.hooks[].run")).toMatchObject({
      addPath: "lifecycle.hooks[0].run",
      addMembers: [
        { path: "lifecycle.stage", value: "boot" },
        { path: "lifecycle.hooks[0].retries", value: 3 },
        { path: "lifecycle.hooks[0].policy", value: { mode: "strict" } },
      ],
    });
  });

  it("writes the members of an unwritten slot's object on the slot it synthesizes", async () => {
    const graph = await menuGraph("");
    expect(port(graph, "trigger.run")?.slots).toEqual([
      { path: "trigger.run", members: [{ path: "trigger.mode", value: "auto" }] },
    ]);
  });

  it("spells a key holding a dot as one quoted key, and states a site there", async () => {
    const slot = port(await menuGraph(""), '["theme.accent"]')!.slots[0]!;
    expect(slot).toEqual({ path: '["theme.accent"]' });
    expect(parseConcretePath(slot.path)).toEqual(["theme.accent"]);
  });

  it("states a list's complete new entry where every required member of its item has one value", async () => {
    const menu = (await menuGraph("")).nodes.find((n) => n.name === "menu")!;
    expect(menu.rowArrays.find((a) => a.field === "checks")?.addEntries).toEqual([
      { path: "checks[0]", members: [{ path: "checks[0]", value: { level: "warn" } }], unfilled: [] },
    ]);
  });

  it("states the boot list's invoke spelling as another spelling of its new entry", async () => {
    const graph = await menuGraph("");
    const targets = graph.root!.ports.find((p) => p.slot === "targets[]")!;
    expect(targets.addPath).toBe("targets[1]");
    expect(targets.addMembers).toBeUndefined();
    expect(targets.addAlternatives).toContainEqual({ path: "targets[1].invoke", refs: ["Telo.Executable"] });
  });
});

const STEPS = `kind: Telo.Application
metadata: { name: Acme }
targets:
  - !ref main
---
kind: Telo.Sequence
metadata: { name: main }
steps:
  - name: first
    invoke: !ref other
  - name: branch
    if: !cel "true"
    then:
      - name: inner
        invoke: !ref other
---
kind: Telo.Sequence
metadata: { name: other }
steps:
  - name: only
    value: 1
`;

describe("where a new step is written", () => {
  const sequence = async (name: string) =>
    (await load({ "/acme/telo.yaml": STEPS }, "/acme/telo.yaml")).graph.nodes.find((n) => n.name === name)!;

  it("writes a step appended to a step list with a name no step of the resource holds", async () => {
    expect((await sequence("other")).ports.find((p) => p.slot === "steps[].invoke")).toMatchObject({
      addPath: "steps[1].invoke",
      addMembers: [{ path: "steps[1].name", value: "step2" }],
      rowOwned: true,
    });
  });

  it("states one new step per grammar branch, named, its other required members written null", async () => {
    const entries = (await sequence("other")).rowArrays.find((a) => a.field === "steps")!.addEntries!;
    expect(entries.map((e) => [e.variant, e.variantLabel, e.unfilled])).toEqual([
      ["invoke", "invoke", ["steps[1].invoke"]],
      ["if+then", "if/then/else", ["steps[1].if"]],
      ["do+while", "while/do", ["steps[1].while"]],
      ["cases+switch", "switch/cases/default", ["steps[1].switch"]],
      ["try", "try/catch/finally", []],
      ["throw", "throw", ["steps[1].throw"]],
      ["rethrow", "rethrow", []],
      ["value", "value", ["steps[1].value"]],
    ]);
    expect(entries[0]!.members).toEqual([{ path: "steps[1]", value: { name: "step2", invoke: null } }]);
  });

  it("states a branch list's new steps where they are written, written or not", async () => {
    const branch = (await sequence("main")).rows.find((r) => r.name === "branch")!;
    expect(branch.branches!.map((b) => [b.path, b.addEntries!.map((e) => e.path)[0], b.addEntries!.length])).toEqual([
      ["steps[1].then", "steps[1].then[1]", 8],
      ["steps[1].else", "steps[1].else[0]", 8],
    ]);
  });

  it("states an add site of its own for a branch list, written or not", async () => {
    const ports = (await sequence("main")).ports.filter((p) => p.slot.startsWith("steps[1]."));
    expect(ports.map((p) => [p.slot, p.addPath, p.addMembers])).toEqual([
      ["steps[1].then[].invoke", "steps[1].then[1].invoke", [{ path: "steps[1].then[1].name", value: "step4" }]],
      ["steps[1].else[].invoke", "steps[1].else[0].invoke", [{ path: "steps[1].else[0].name", value: "step4" }]],
    ]);
  });
});

interface StatedSite {
  node: GraphNode;
  path: string;
  members: { path: string; value: unknown }[];
  reference: boolean;
  unfilled: string[];
}

/** Every site a graph states, with the node it is on: a new reference's, and a
 *  list's new entry, which writes no reference. */
function sitesOf(graph: ModuleGraph): StatedSite[] {
  const out: StatedSite[] = [];
  for (const node of [...(graph.root ? [graph.root] : []), ...graph.nodes]) {
    if (node.external || node.ownership === "imported") continue;
    const entries = [
      ...node.rowArrays.flatMap((array) => array.addEntries ?? []),
      ...node.rows.flatMap((row) => (row.branches ?? []).flatMap((branch) => branch.addEntries ?? [])),
    ];
    for (const entry of entries) {
      out.push({ node, path: entry.path, members: entry.members, reference: false, unfilled: entry.unfilled });
    }
    for (const p of node.ports) {
      if (p.addPath) out.push({ node, path: p.addPath, members: p.addMembers ?? [], reference: true, unfilled: [] });
      for (const alternative of p.addAlternatives ?? []) {
        out.push({ node, path: alternative.path, members: alternative.members ?? [], reference: true, unfilled: [] });
      }
      for (const slot of p.slots) {
        if (slot.target === undefined && !slot.inline) {
          out.push({ node, path: slot.path, members: slot.members ?? [], reference: true, unfilled: [] });
        }
      }
    }
  }
  return out;
}

/** The declaration a node's writes land in, and the path of the node within it. */
function hostOf(graph: ModuleGraph, node: GraphNode): { host: GraphNode; prefix: string } {
  let prefix = "";
  let at = node;
  while (at.ownership === "inline" && at.owner) {
    prefix = joinConcretePath(at.ownerSite!, prefix);
    at = graph.nodeById(at.owner)!;
  }
  return { host: at, prefix };
}

function writeAt(fields: Record<string, unknown>, path: string, value: unknown): void {
  const tokens = parseConcretePath(path)!;
  let holder: any = fields;
  tokens.forEach((token, i) => {
    if (i === tokens.length - 1) {
      holder[token] = value;
      return;
    }
    if (holder[token] === undefined) holder[token] = typeof tokens[i + 1] === "number" ? [] : {};
    holder = holder[token];
  });
}

function vectorFiles(root: string, dir = root, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) vectorFiles(root, path, out);
    else if (name.endsWith(".yaml")) out[`/vector${path.slice(root.length).replace(/\\/g, "/")}`] = readFileSync(path, "utf8");
  }
  return out;
}

const LISTS = `kind: Telo.Application
metadata: { name: Acme }
targets:
  - !ref flow
---
kind: Telo.Definition
metadata: { name: Flow }
capability: Telo.Runnable
schema:
  type: object
  properties:
    stages:
      type: array
      items:
        oneOf:
          - { title: Call it, $ref: "telo://manifest#/$defs/InvokeStep" }
          - title: Wait a while
            type: object
            additionalProperties: false
            required: [wait, unit]
            properties:
              wait: { type: integer }
              unit: { const: seconds }
    slots:
      type: array
      maxItems: 1
      x-telo-topology-role: entries
      items:
        type: object
        additionalProperties: false
        required: [run]
        properties:
          run: { x-telo-ref: { kind: Telo.Runnable, use: call } }
---
kind: Acme.Flow
metadata: { name: flow }
slots:
  - run: !ref job
---
kind: Telo.Sequence
metadata: { name: job }
steps:
  - { name: only, value: 1 }
`;

describe("which new entries a list states", () => {
  const lists = async () => (await load({ "/acme/telo.yaml": LISTS }, "/acme/telo.yaml")).graph;

  it("offers a kind's own body branches under the titles its author wrote", async () => {
    const flow = (await lists()).nodes.find((n) => n.name === "flow")!;
    const entries = flow.rowArrays.find((a) => a.field === "stages")!.addEntries!;
    expect(entries.map((e) => [e.variant, e.variantLabel, e.members, e.unfilled])).toEqual([
      ["invoke", "Call it", [{ path: "stages[0]", value: { invoke: null } }], ["stages[0].invoke"]],
      ["unit+wait", "Wait a while", [{ path: "stages[0]", value: { wait: null, unit: "seconds" } }], ["stages[0].wait"]],
    ]);
  });

  it("withholds an entry whose write breaks more than the members it leaves to fill", async () => {
    const flow = (await lists()).nodes.find((n) => n.name === "flow")!;
    expect(flow.rowArrays.find((a) => a.field === "slots")!.addEntries).toEqual([]);
  });

  it("offers a boot list's object spellings, never the reference the list's own site writes", async () => {
    const entries = (await lists()).root!.rowArrays.find((a) => a.field === "targets")!.addEntries!;
    expect(entries.map((e) => [e.variant, e.members])).toEqual([
      ["ref", [{ path: "targets[1]", value: { ref: null } }]],
      ["invoke", [{ path: "targets[1]", value: { invoke: null } }]],
    ]);
  });
});

const VECTORS = fileURLToPath(new URL("../../outline-conformance/vectors/", import.meta.url));
const MODULES: [string, Record<string, string>, string][] = [
  ...readdirSync(VECTORS).map(
    (vector) => [vector, vectorFiles(join(VECTORS, vector)), "/vector/telo.yaml"] as [string, Record<string, string>, string],
  ),
  ["write-site kinds", { "/acme/telo.yaml": `${KINDS}---\nkind: Acme.Menu\nmetadata: { name: menu }\n${WRITTEN_NAV}` }, "/acme/telo.yaml"],
  ["step lists", { "/acme/telo.yaml": STEPS }, "/acme/telo.yaml"],
  ["new entries", { "/acme/telo.yaml": LISTS }, "/acme/telo.yaml"],
];

describe("every site the graph states", () => {
  for (const [label, files, entry] of MODULES) {
    it(`takes its members and a reference with no schema violation but at a member left to fill: ${label}`, async () => {
      const { manifests, moduleDocuments, diagnostics, graph } = await load(files, entry);
      const violations = (found: readonly { code?: unknown; data?: unknown }[], unfilled: readonly string[] = []) =>
        found.filter((d) => {
          const path = (d.data as { path?: string } | undefined)?.path ?? "";
          return d.code === "SCHEMA_VIOLATION" && !unfilled.some((u) => path === u || path.startsWith(`${u}.`) || path.startsWith(`${u}[`));
        });
      expect(violations(diagnostics)).toEqual([]);
      // A reference to a resource the module declares, else to an imported
      // instance through its alias, so only the shape is judged.
      const own = graph.nodes.find((node) => node.ownership === "named");
      const imported = graph.nodes.find((node) => node.external && node.alias);
      const named = own ? own.name : `${imported!.alias}.${imported!.name}`;
      for (const site of sitesOf(graph)) {
        const { host, prefix } = hostOf(graph, site.node);
        const written = structuredClone(manifests) as ResourceManifest[];
        const declaration = written.find((m) => m.kind === host.kind && m.metadata?.name === host.name)!;
        const at = (path: string) => joinConcretePath(prefix, path);
        for (const member of site.members) writeAt(declaration as Record<string, unknown>, at(member.path), member.value);
        if (site.reference) writeAt(declaration as Record<string, unknown>, at(site.path), makeTaggedSentinel("ref", named));
        const after = new StaticAnalyzer().analyze(written, { moduleDocuments }, new AnalysisRegistry());
        expect(violations(after, site.unfilled.map(at)), `${host.name} ${at(site.path)}`).toEqual([]);
      }
    }, 120_000);
  }
});
