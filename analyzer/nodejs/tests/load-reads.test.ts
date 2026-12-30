import { beforeAll, describe, expect, it } from "vitest";
import { AnalysisRegistry } from "../src/analysis-registry.js";
import { StaticAnalyzer } from "../src/analyzer.js";
import { registerLoadedGraph } from "../src/graph-registration.js";
import type { LoadReads } from "../src/load-reads.js";
import { Loader } from "../src/manifest-loader.js";
import type { ManifestSource } from "../src/types.js";

/**
 * Which edges of one load bind their holder to the declaration it was built
 * with, once another load replaces it — decided by what each analyzer reader
 * derived across the edge, recorded through the one ledger.
 */

const KINDS = `
---
kind: Telo.Definition
metadata: { name: Router }
extends: Telo.Mount
controllers: ["pkg:npm/@acme/kinds@1.0.0#router"]
schema:
  type: object
  properties:
    routes:
      type: array
      items:
        type: object
        properties:
          handler: { x-telo-ref: { kind: Telo.Executable, use: call, inputs: /inputs } }
          inputs: { type: object, x-telo-eval: runtime, default: {} }
          reply:
            x-telo-context:
              type: object
              additionalProperties: false
              properties:
                result: { x-telo-context-ref-from: handler/outputType }
---
kind: Telo.Definition
metadata: { name: Listener }
extends: Telo.Service
controllers: ["pkg:npm/@acme/kinds@1.0.0#listener"]
schema:
  type: object
  properties:
    mounts: { type: array, items: { x-telo-ref: { kind: Telo.Mount, use: call } } }
    port: { type: integer }
status:
  type: object
  properties: { open: { type: integer } }
---
kind: Telo.Definition
metadata: { name: Store }
extends: Telo.Provider
controllers: ["pkg:npm/@acme/kinds@1.0.0#store"]
schema:
  type: object
  properties:
    url: { type: string }
    messageType: { type: object }
---
kind: Telo.Definition
metadata: { name: Lookup }
extends: Telo.Operation
controllers: ["pkg:npm/@acme/kinds@1.0.0#lookup"]
schema:
  type: object
  properties:
    store: { x-telo-ref: { kind: Self.Store, use: dependency } }
---
kind: Telo.Definition
metadata: { name: Publish }
extends: Telo.Task
controllers: ["pkg:npm/@acme/kinds@1.0.0#publish"]
schema:
  type: object
  properties:
    handler: { x-telo-ref: { kind: Telo.Operation, use: call } }
    settings: { x-telo-schema-from: handler/inputType }
    message: { x-telo-value-schema-from: /handler/inputType }
---
kind: Telo.Definition
metadata: { name: Batch }
extends: Telo.Mount
controllers: ["pkg:npm/@acme/kinds@1.0.0#batch"]
schema:
  type: object
  properties:
    handler: { x-telo-ref: { kind: Telo.Operation, use: call } }
    summary:
      x-telo-context:
        type: object
        additionalProperties: false
        properties:
          result: { x-telo-context-ref-from: handler/outputType }
---
kind: Telo.Definition
metadata: { name: Cell }
extends: Telo.Component
controllers: ["pkg:npm/@acme/kinds@1.0.0#cell"]
schema:
  type: object
  properties:
    text:
      x-telo-context:
        type: object
        additionalProperties: false
        properties:
          result: { x-telo-context-from-referrer: result }
---
kind: Telo.Definition
metadata: { name: Panel }
extends: Telo.Component
controllers: ["pkg:npm/@acme/kinds@1.0.0#panel"]
schema:
  type: object
  properties:
    loader: { x-telo-ref: { kind: Telo.Operation, use: call } }
    cell:
      x-telo-ref: { kind: Self.Cell, use: call }
      x-telo-context:
        type: object
        additionalProperties: false
        properties:
          result: { x-telo-context-ref-from: loader/outputType }
---
kind: Telo.Definition
metadata: { name: Relay }
extends: Telo.Mount
schema:
  type: object
  properties:
    handler: { x-telo-ref: { kind: Telo.Operation, use: call } }
resources:
  - kind: Self.Batch
    metadata: { name: batch }
    handler: !cel "self.handler"
    summary: !cel "result"
mount: !ref batch
---
kind: Telo.Definition
metadata: { name: Keeper }
extends: Telo.Mount
controllers: ["pkg:npm/@acme/kinds@1.0.0#keeper"]
schema:
  type: object
  properties:
    handler: { x-telo-ref: { kind: Telo.Operation, use: dependency } }
---
kind: Telo.Definition
metadata: { name: Holding }
extends: Telo.Mount
schema:
  type: object
  properties:
    handler: { x-telo-ref: { kind: Telo.Operation, use: call } }
resources:
  - kind: Self.Keeper
    metadata: { name: keeper }
    handler: !cel "self.handler"
mount: !ref keeper
---
kind: Telo.Definition
metadata: { name: MappedKeeper }
extends: Self.Keeper
base: { handler: !cel "self.target" }
schema:
  type: object
  properties:
    target: { x-telo-ref: { kind: Telo.Operation, use: call } }
---
kind: Telo.Definition
metadata: { name: MappedBatch }
extends: Self.Batch
base: { handler: !cel "self.target" }
schema:
  type: object
  properties:
    target: { x-telo-ref: { kind: Telo.Operation, use: call } }
---
kind: Telo.Definition
metadata: { name: Table }
extends: Telo.Provider
controllers: ["pkg:npm/@acme/kinds@1.0.0#table"]
x-telo-schema-projection: { entries: /columns, key: type }
schema:
  type: object
  properties:
    columns:
      type: object
      additionalProperties:
        type: object
        properties:
          type: { type: string, x-telo-schema-map: { text: { type: string }, number: { type: number } } }
---
kind: Telo.Definition
metadata: { name: Seed }
extends: Telo.Task
controllers: ["pkg:npm/@acme/kinds@1.0.0#seed"]
schema:
  type: object
  properties:
    table: { x-telo-ref: { kind: Self.Table, use: call } }
    row: { x-telo-schema-projection-from: /table }
---
kind: Telo.Definition
metadata: { name: Recording }
extends: Telo.Type
schema:
  type: object
  properties:
    source: { x-telo-ref: { kind: Telo.Operation, use: call } }
  x-telo-synthesized-schema: { omit: { from: 0/source/inputType }, names: [n] }
---
kind: Telo.Definition
metadata: { name: Choosing }
extends: Telo.Mount
schema:
  type: object
  properties:
    loud: { type: boolean, x-telo-eval: compile }
    handler: { x-telo-ref: { kind: Telo.Operation, use: call } }
resources:
  - !if
    metadata: { name: batch }
    if: !cel "self.loud"
    then: { kind: Self.Batch, handler: !cel "self.handler" }
    else: { kind: Self.Batch }
mount: !ref batch
`;

const GREET = `
---
kind: Telo.Value
metadata: { name: greet }
value: { text: Hello }
`;

const URL_ = "/app/telo.yaml";
const APP = `kind: Telo.Application
metadata: { name: Acme }
`;

function source(text: string, files: Record<string, string> = {}): ManifestSource {
  return {
    supports: () => true,
    read: async (url) => ({ text: files[url] ?? text, source: url }),
    resolveRelative: (base, relative) => new URL(relative, `file://${base}/`.replace(/telo.yaml.$/, "")).pathname,
  };
}

/** What one load's declarations read, asked as a host asks it. */
async function readsOf(text: string, options?: { skipValidation: boolean }, files?: Record<string, string>): Promise<LoadReads> {
  const graph = await new Loader([source(text, files)]).loadGraph(URL_, { desugarImports: true });
  const { registration, manifests, moduleDocuments, applicationSources } = registerLoadedGraph(graph, new AnalysisRegistry());
  const analyzer = new StaticAnalyzer();
  const found = analyzer.analyzeRegistered(manifests, { moduleDocuments, applicationSources, ...options }, registration);
  expect(found.filter((d) => d.severity === 1).map((d) => `${String(d.code)}: ${d.message}`)).toEqual([]);
  return analyzer.readsOf({ manifests, registration, moduleDocuments, applicationSources });
}

const nameOf = (id: string | undefined) => (id === undefined ? "*" : id.slice(id.lastIndexOf("\0") + 1));

/** `<holder> -> <target>: <why>` of every early-bound edge between two loads. */
async function early(before: string, after: string): Promise<string[]> {
  const edges = (await readsOf(before)).earlyBoundAgainst(await readsOf(after));
  return edges
    .map(({ holder, target, because }) => `${nameOf(holder)} -> ${nameOf(target)}: ${because.by}${"fact" in because ? ` ${because.fact}` : ""}`)
    .filter((line, at, all) => all.indexOf(line) === at)
    .sort();
}

/** The early-bound edges replacing `from` by `to` in `text` adds or removes
 *  beside those an unchanged load holds. */
async function changedBy(text: string, from: string, to: string): Promise<string[]> {
  expect(text.includes(from)).toBe(true);
  const standing = new Set(await early(text, text));
  return (await early(text, text.replace(from, to))).filter((line) => !standing.has(line));
}

const app = (body: string, targets = "") => `${APP}${targets}${KINDS}${body}`;

describe("an edge that only dispatches its target", () => {
  const text = app(
    `${GREET}---
kind: Self.Router
metadata: { name: api }
routes: [{ handler: !ref greet, reply: !cel "result.text" }]
---
kind: Self.Listener
metadata: { name: server }
mounts: [!ref api]
`,
    "targets: [!ref server]\n",
  );

  it("is late-bound while its target answers what it answered", async () => {
    expect(await early(text, text.replace("text: Hello", "text: Hi"))).toEqual([]);
  });

  it("is early-bound once its target answers another shape, however far the holder is from it", async () => {
    expect(await changedBy(text, "{ text: Hello }", "{ text: Hello, count: 1 }")).toEqual(["api -> *: change scope"]);
  });

  it("is late-bound across a comment and a move", async () => {
    expect(await early(text, text.replace("kind: Telo.Value\n", "# Greets.\n\n\nkind: Telo.Value\n"))).toEqual([]);
  });

  it("is early-bound once its slot holds another declaration", async () => {
    const other = `${text}---
kind: Telo.Value
metadata: { name: other }
value: { text: Other }
`;
    expect(await changedBy(other, "handler: !ref greet", "handler: !ref other")).toEqual([
      "api -> greet: change inputType",
      "api -> greet: change reference",
      "api -> other: change inputType",
      "api -> other: change reference",
    ]);
  });
});

describe("an edge typed by a contract its target's kind inherits", () => {
  const text = app(`---
kind: Telo.Definition
metadata: { name: Fetch }
extends: Telo.Operation
controllers: ["pkg:npm/@acme/kinds@1.0.0#fetch"]
x-telo-schema-projection: { entries: /fields, key: type }
outputType: { type: object, properties: { row: { x-telo-schema-projection-from: "" } } }
schema:
  type: object
  properties:
    note: { type: string }
    fields:
      type: object
      additionalProperties:
        type: object
        properties:
          type: { type: string, x-telo-schema-map: { text: { type: string }, number: { type: number } } }
---
kind: Telo.Definition
metadata: { name: FetchOne }
extends: Self.Fetch
schema: { type: object }
---
kind: Self.FetchOne
metadata: { name: fetch }
note: first
fields: { id: { type: text } }
---
kind: Self.Router
metadata: { name: api }
routes: [{ handler: !ref fetch, reply: !cel "result.row.id" }]
`);

  it("is early-bound once an entry the contract projects changes, and not for another field", async () => {
    expect(await changedBy(text, "{ id: { type: text } }", "{ id: { type: number } }")).toContain("api -> *: change scope");
    expect(await changedBy(text, "note: first", "note: second")).toEqual([]);
  });
});

describe("an edge that holds its target", () => {
  it("is early-bound whatever changes", async () => {
    const text = app(`---
kind: Self.Store
metadata: { name: store }
url: "a"
---
kind: Self.Lookup
metadata: { name: lookup }
store: !ref store
`);
    expect(await early(text, text)).toEqual(["lookup -> store: use"]);
  });

  it("is early-bound where the kind's body holds what the consumer only dispatches", async () => {
    const text = app(`${GREET}---
kind: Self.Holding
metadata: { name: holding }
handler: !ref greet
`);
    expect(await early(text, text)).toEqual(["holding -> greet: use"]);
  });
});

describe("an edge whose kind maps what it holds onto its parent's configuration", () => {
  it("is what the parent's slot does with the target", async () => {
    const holding = (kind: string) => app(`${GREET}---
kind: Self.${kind}
metadata: { name: mapped }
target: !ref greet
`);
    expect(await early(holding("MappedKeeper"), holding("MappedKeeper"))).toEqual(["mapped -> greet: use"]);
    expect(await early(holding("MappedBatch"), holding("MappedBatch"))).toEqual([]);
  });
});

describe("what a holder derived from its target", () => {
  const TYPED = `
---
kind: Telo.Value
metadata: { name: take }
inputType: { kind: Telo.JsonSchema, schema: { type: object, additionalProperties: false, properties: { n: { type: integer } } } }
value: 1
`;
  const widened = ["{ n: { type: integer } }", "{ n: { type: integer }, m: { type: string } }"] as const;

  const cases: Array<{ reader: string; text: string; from: string; to: string; edges: string[] }> = [
    {
      reader: "the arguments a call is judged by",
      text: app(`${TYPED}---
kind: Self.Router
metadata: { name: api }
routes: [{ handler: !ref take, inputs: { n: 1 } }]
`),
      from: widened[0],
      to: widened[1],
      edges: ["api -> take: change inputType", "take -> *: change inputType", "take -> *: change shapes"],
    },
    {
      reader: "a schema read off the target's declaration, and a value held to it",
      text: app(`${TYPED}---
kind: Self.Publish
metadata: { name: publish }
handler: !ref take
settings: { n: 1 }
message: { n: 2 }
`),
      from: widened[0],
      to: widened[1],
      edges: ["publish -> *: change schema", "publish -> take: change schema", "take -> *: change inputType", "take -> *: change shapes"],
    },
    {
      reader: "a binding its own referrer types",
      text: app(`${GREET}---
kind: Self.Cell
metadata: { name: cell }
text: !cel "result.text"
---
kind: Self.Panel
metadata: { name: panel }
loader: !ref greet
cell: !ref cell
`),
      from: "{ text: Hello }",
      to: "{ text: Hello, count: 1 }",
      edges: ["cell -> *: change scope"],
    },
    {
      reader: "what the body of its kind reads of the value it forwards",
      text: app(`${GREET}---
kind: Self.Relay
metadata: { name: relay }
handler: !ref greet
`),
      from: "{ text: Hello }",
      to: "{ text: Hello, count: 1 }",
      edges: ["relay -> *: change scope"],
    },
    {
      reader: "a function's signature",
      text: app(`---
kind: Telo.Function
metadata: { name: twice }
params: [{ name: n, schema: { type: integer } }]
returns: { schema: { type: integer } }
body: !cel "n * 2"
---
kind: Telo.Value
metadata: { name: doubled }
value: !cel "Self.twice(2)"
`),
      from: "params: [{ name: n, schema: { type: integer } }]",
      to: "params: [{ name: n, schema: { type: integer, minimum: 1 } }]",
      edges: ["doubled -> twice: change signature", "twice -> *: change scope"],
    },
    {
      reader: "a named shape beneath a reference that reads as it did",
      text: app(`---
kind: Telo.JsonSchema
metadata: { name: Entry }
schema: { type: object, properties: { n: { type: integer } } }
---
kind: Telo.Value
metadata: { name: take }
inputType: { kind: Telo.JsonSchema, schema: { type: object, properties: { entry: { $ref: "telo://Self/Entry" } } } }
value: 1
---
kind: Self.Router
metadata: { name: api }
routes: [{ handler: !ref take, inputs: { entry: { n: 1 } } }]
`),
      from: "properties: { n: { type: integer } }",
      to: "properties: { n: { type: integer }, m: { type: string } }",
      edges: ["api -> take: change inputType", "take -> *: change inputType", "take -> *: change shapes", "take_inputType -> *: change shapes"],
    },
    {
      reader: "a configuration held to the columns its target declares",
      text: app(`---
kind: Self.Table
metadata: { name: table }
columns: { n: { type: number } }
---
kind: Self.Seed
metadata: { name: seed }
table: !ref table
row: { n: 1 }
`),
      from: "n: { type: number }",
      to: "n: { type: number }, label: { type: text }",
      edges: ["seed -> *: change schema"],
    },
    {
      reader: "a named shape computed from what its target takes",
      text: app(`${TYPED}---
kind: Self.Recording
metadata: { name: Recorded }
source: !ref take
`),
      from: widened[0],
      to: widened[1],
      edges: ["Recorded -> *: change shape", "take -> *: change inputType", "take -> *: change shapes"],
    },
    {
      reader: "a named shape a kind's schema and a module document's input name",
      text: app(
        `---
kind: Telo.JsonSchema
metadata: { name: Entry }
schema: { type: object, properties: { n: { type: integer } } }
---
kind: Telo.Definition
metadata: { name: Entered }
extends: Self.Batch
schema: { type: object, properties: { entry: { $ref: "telo://Self/Entry" } } }
`,
        `variables: { entry: { type: object, env: ENTRY, properties: { at: { $ref: "telo://Self/Entry" } } } }\n`,
      ),
      from: "{ n: { type: integer } }",
      to: "{ n: { type: integer, minimum: 1 } }",
      edges: ["Acme -> *: change shapes", "Entered -> *: change shapes"],
    },
    {
      reader: "the result of an inline boot step",
      text: app(
        GREET,
        `targets:
  - { name: hello, invoke: !ref greet }
  - { ref: !ref greet, when: !cel "steps.hello.result.text == 'Hello'" }
`,
      ),
      from: "{ text: Hello }",
      to: "{ text: Hello, count: 1 }",
      edges: ["Acme -> *: change scope"],
    },
  ];

  for (const { reader, text, from, to, edges } of cases) {
    it(`binds it: ${reader}`, async () => {
      expect(await changedBy(text, from, to)).toEqual(edges);
    });
  }
});

describe("what a holder reads its target publish", () => {
  it("binds the application's document where a boot condition reads it", async () => {
    const text = app(
      `${GREET}---
kind: Self.Store
metadata: { name: store }
url: "a"
`,
      `targets: [{ ref: !ref greet, when: !cel "resources.store.url == 'a'" }]\n`,
    );
    expect(await early(text, text)).toEqual(["Acme -> store: reading"]);
  });

  const STORE = `---
kind: Self.Store
metadata: { name: store }
url: "a"
`;

  it("binds a target whose condition reads it, once, as it starts", async () => {
    const text = app(`${GREET}${STORE}---
kind: Telo.Target
metadata: { name: stack }
targets: [{ ref: !ref greet, when: !cel "resources.store.url == 'a'" }]
`);
    expect(await early(text, text)).toEqual(["stack -> store: reading"]);
  });

  it("binds a holder that reads it at each request once it is published in another type", async () => {
    const text = app(
      `${GREET}---
kind: Self.Listener
metadata: { name: server }
port: 1
---
kind: Self.Router
metadata: { name: api }
routes: [{ handler: !ref greet, reply: !cel "resources.server.status.open" }]
`,
      "targets: [!ref server]\n",
    );
    expect(await early(text, text.replace("port: 1", "port: 2"))).toEqual([]);
    expect(await changedBy(text, "{ open: { type: integer } }", "{ open: { type: string } }")).toEqual(["api -> server: change reading"]);
  });
});

it.each([
  ["an application", APP],
  ["a library", "kind: Telo.Library\nmetadata: { name: Acme }\n"],
])("an instance %s hands a library in its `imports:` map binds the import, not the module's document", async (_, document) => {
  const reads = await readsOf(
    `${document}imports: { Kinds: ./kinds, Lib: { source: ./kept, resources: { store: !ref store } } }
---
kind: Kinds.Store
metadata: { name: store }
`,
    undefined,
    {
      "/app/kept": "kind: Telo.Library\nmetadata: { name: Kept }\nimports: { Kinds: ../kinds }\nresources: { store: { kind: Kinds.Store } }\n",
      "/app/kinds": `kind: Telo.Library
metadata: { name: Kinds }
exports: { kinds: [Store] }
---
kind: Telo.Definition
metadata: { name: Store }
extends: Telo.Provider
controllers: ["pkg:npm/@acme/kinds@1.0.0#store"]
schema: { type: object }
`,
    },
  );
  expect(reads.earlyBoundAgainst(reads)).toEqual([
    { holder: "Acme\0Telo.Import\0Lib", target: "Acme\0Kinds.Store\0store", because: { by: "use", place: "resources.store" } },
  ]);
});

describe("a load whose analysis read no single set of declarations", () => {
  it("binds every edge of a holder whose kind's body it cannot decide", async () => {
    const text = `${APP}variables: { loud: { type: boolean, env: LOUD } }
${KINDS}${GREET}---
kind: Self.Choosing
metadata: { name: choosing }
loud: !cel "variables.loud"
handler: !ref greet
`;
    expect(await early(text, text)).toEqual(["choosing -> *: unread"]);
  });

  const ROUTED = `---
kind: Self.Router
metadata: { name: api }
routes: [{ handler: !ref greet, reply: !cel "result.text" }]
`;

  it("answers what an unvalidated load's declarations read", async () => {
    const before = await readsOf(app(GREET + ROUTED), { skipValidation: true });
    const same = await readsOf(app(GREET + ROUTED).replace("Hello", "Hi"), { skipValidation: true });
    const wider = await readsOf(app(GREET + ROUTED).replace("{ text: Hello }", "{ text: Hello, count: 1 }"), { skipValidation: true });
    expect(before.earlyBoundAgainst(same)).toEqual([]);
    expect(before.earlyBoundAgainst(wider).map((edge) => nameOf(edge.holder))).toEqual(["api"]);
  });
});
