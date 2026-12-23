import { Agent } from "http";
import { errorValueOf, ManualClock, type Stream } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { RECONCILE_SETTLE_TIMEOUT_MS } from "../src/kernel.js";
import { freePort, holdAt, probe, request, running, undo } from "./reconciled-app.js";

/**
 * How a reconcile replaces what an edit reaches: beside what runs and swapped,
 * or restarted where it stands (`replacement-parts.ts`). Which edges bind a
 * holder early is `early-bound-edges.test.ts`'s, and what is started again
 * `reconcile-starts.test.ts`'s.
 */
const served = (port: number, handler = "text: Hello") => `kind: Acme.Server
metadata: { name: server }
port: ${port}
router: !ref api
---
kind: Acme.Router
metadata: { name: api }
label: api
routes:
  - { path: /, handler: !ref greet }
---
kind: Acme.Greeter
metadata: { name: greet }
${handler}
`;
const TARGETS = "targets: [!ref server]\n";
/** An operation held to a named shape. */
const TAKING = `kind: Telo.JsonSchema
metadata: { name: Entry }
schema: { type: object, properties: { n: { type: integer } } }
---
kind: Telo.Sequence
metadata: { name: taking }
inputType: !ref Entry
steps: [{ name: n, value: !cel "inputs.n" }]
`;

describe("a part none of which was started nor acquires", () => {
  it("is swapped beneath a running server, a request in flight ending on the old body", async () => {
    const port = await freePort();
    const app = await running(served(port, "text: Hello\nwaits: hello"), TARGETS);
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    undo.push(() => agent.destroy());
    const kept = [app.instance("server"), app.instance("api")];
    const connected = await request(port, "/", agent);
    expect(connected).toEqual({ status: 200, body: "Hello", reused: false });
    const gate = holdAt("hello");
    const inFlight = request(port, "/");
    await gate.arrived;

    const outcome = await app.reconcile(["text: Hello\nwaits: hello", "text: Hi"]);
    expect(outcome).toEqual({ reinitialized: ["Acme.Greeter/greet"], removed: [] });
    expect(await request(port, "/", agent)).toEqual({ status: 200, body: "Hi", reused: true });
    // Nothing of the old one is undone while it answers.
    expect(probe().log).toEqual(["+Hi"]);
    gate.open();
    expect((await inFlight).body).toBe("Hello");
    await expect.poll(() => probe().log).toEqual(["+Hi", "-Hello"]);
    expect([app.instance("server"), app.instance("api")]).toEqual(kept);
  }, 60_000);

  it("is unwound only once the streams it returned are read", async () => {
    const app = await running(`kind: Acme.Greeter\nmetadata: { name: greet }\ntext: Hello\nstreams: true\n`);
    const { items } = await app.invoke<{ items: Stream<string> }>("greet");
    const gate = holdAt("item");
    const read: string[] = [];
    const reading = (async () => {
      for await (const item of items) read.push(item);
    })();
    await gate.arrived;
    await app.reconcile(["text: Hello", "text: Hi"]);
    expect(await app.invoke("greet")).toBeDefined();
    expect(probe().log).toEqual(["+Hi"]);
    gate.open();
    await reading;
    expect(read).toEqual(["Hello", "Hello again"]);
    await expect.poll(() => probe().log).toEqual(["+Hi", "-Hello"]);
  }, 60_000);

  it("goes on reaching what it was built with while it finishes, a removed resource included", async () => {
    const app = await running(`kind: Acme.Greeter
metadata: { name: greet }
text: Hello
waits: hello
next: !ref more
---
kind: Acme.Greeter
metadata: { name: more }
text: dear
`);
    const gate = holdAt("hello");
    const inFlight = app.invoke("greet");
    await gate.arrived;
    const outcome = await app.reconcile(
      ["text: Hello\nwaits: hello\nnext: !ref more", "text: Hi"],
      ["---\nkind: Acme.Greeter\nmetadata: { name: more }\ntext: dear\n", ""],
    );
    expect(outcome).toEqual({ reinitialized: ["Acme.Greeter/greet"], removed: ["Acme.Greeter/more"] });
    expect(await app.invoke("greet")).toEqual({ text: "Hi" });
    gate.open();
    expect(await inFlight).toEqual({ text: "Hello, dear" });
    await expect.poll(() => probe().log).toEqual(["+Hi", "-Hello", "-dear"]);
  }, 60_000);

  it("is held, as it finishes, to the contract it was built with", async () => {
    const app = await running(`${TAKING}---
kind: Telo.Sequence
metadata: { name: giving }
steps:
  - { name: waited, invoke: !ref wait }
  - { name: given, invoke: !ref taking, inputs: { n: 1 } }
---
kind: Acme.Greeter
metadata: { name: wait }
text: wait
waits: given
`);
    const gate = holdAt("given");
    const inFlight = app.kernel.invoke("Telo.Sequence.giving", {});
    await gate.arrived;
    await app.reconcile(["type: integer", "type: string"], ["{ n: 1 }", "{ n: one }"], ["text: wait", "text: waited"]);
    gate.open();
    await inFlight;
  }, 60_000);

  it("goes on reaching what it was built with where its holder called it itself", async () => {
    const app = await running(`kind: Acme.Greeter
metadata: { name: holder }
text: Well
direct: true
next: !ref greet
---
kind: Acme.Greeter
metadata: { name: greet }
text: Hello
waits: hello
next: !ref more
---
kind: Acme.Greeter
metadata: { name: more }
text: dear
`);
    const gate = holdAt("hello");
    const inFlight = app.invoke("holder");
    await gate.arrived;
    const outcome = await app.reconcile(["text: Hello\nwaits: hello", "text: Hi"], ["text: dear", "text: all"]);
    expect([...outcome.reinitialized].sort()).toEqual(["Acme.Greeter/greet", "Acme.Greeter/more"]);
    gate.open();
    expect([await inFlight, await app.invoke("holder")]).toEqual([{ text: "Well, Hello, dear" }, { text: "Well, Hi, all" }]);
  }, 60_000);

  it("calls the function it was built with while it finishes, and a kind's body the new one", async () => {
    const app = await running(`kind: Telo.Function
metadata: { name: mark }
params: [{ name: text, schema: { type: string } }]
returns: { schema: { type: string } }
body: !cel "text + '!'"
---
kind: Telo.Definition
metadata: { name: Marked }
extends: Telo.Operation
schema: { type: object, properties: { text: { type: string } } }
resources:
  - { kind: Acme.Greeter, metadata: { name: said }, text: !cel "Self.mark(self.text)" }
invoke: !ref said
---
kind: Self.Marked
metadata: { name: marked }
text: Hey
---
kind: Acme.Greeter
metadata: { name: greet }
text: Hello
waits: hello
---
kind: Telo.Sequence
metadata: { name: marking }
steps:
  - { name: greeted, invoke: !ref greet }
outputs: { text: !cel "Self.mark('done')" }
`);
    const marking = () => app.kernel.invoke("Telo.Sequence.marking", {});
    const marked = () => app.kernel.invoke("Self.Marked.marked", {});
    expect(await marked()).toEqual({ text: "Hey!" });
    const gate = holdAt("hello");
    const inFlight = marking();
    await gate.arrived;
    const outcome = await app.reconcile(["'!'", "'?'"]);
    expect([...outcome.reinitialized].sort()).toEqual(["Self.Marked/marked", "Telo.Function/mark", "Telo.Sequence/marking"]);
    expect(await marked()).toEqual({ text: "Hey?" });
    gate.open();
    expect([await inFlight, await marking()]).toEqual([{ text: "done!" }, { text: "done?" }]);
  }, 60_000);

  it("reports nothing over its replacement's status as it finishes", async () => {
    const app = await running(`kind: Acme.Greeter\nmetadata: { name: greet }\ntext: Hello\nwaits: hello\nreports: true\n`);
    const gate = holdAt("hello");
    const inFlight = app.invoke("greet");
    await gate.arrived;
    await app.reconcile(["text: Hello\nwaits: hello", "text: Hi"]);
    await app.invoke("greet");
    gate.open();
    await inFlight;
    expect(app.reading("greet").status.text).toBe("Hi");
  }, 60_000);

  it("is swapped beneath a router that reads it only as it answers", async () => {
    const port = await freePort();
    const texts = "---\nkind: Telo.TextTranslations\nmetadata: { name: polish }\nlang: pl\ntexts: []\n";
    const app = await running(served(port).replace("handler: !ref greet }", 'handler: !ref greet, reply: !cel "resources.polish.lang" }') + texts, TARGETS);
    expect((await request(port, "/")).body).toBe("pl");
    expect((await app.reconcile(["lang: pl", "lang: en"])).reinitialized).toEqual(["Telo.TextTranslations/polish"]);
    expect((await request(port, "/")).body).toBe("en");
  }, 60_000);

  it("compares each edit against the last one that took, not against the first", async () => {
    const app = await running(`kind: Acme.Greeter\nmetadata: { name: greet }\ntext: Hello\n`);
    await app.reconcile(["text: Hello", "text: Hi"]);
    expect((await app.reconcile(["text: Hi", "text: Hello"])).reinitialized).toEqual(["Acme.Greeter/greet"]);
    expect(await app.invoke("greet")).toEqual({ text: "Hello" });
  }, 60_000);

  it("takes in a holder that reads its target while the replacement is built", async () => {
    const app = await running(`kind: Acme.Greeter
metadata: { name: greet }
text: Hello
---
kind: Acme.Greeter
metadata: { name: holder }
text: Well
reads: note
next: !ref greet
`);
    const gate = holdAt("greet");
    const reconciling = app.reconcile(["text: Hello", "text: Hi\nstartsAt: greet"]);
    await gate.arrived;
    expect(await app.invoke("holder")).toEqual({ text: "Well, Hello" });
    gate.open();
    expect((await reconciling).reinitialized).toEqual(["Acme.Greeter/greet", "Acme.Greeter/holder"]);
    expect(await app.invoke("holder")).toEqual({ text: "Well, Hi" });
  }, 60_000);
});

describe("a declaration a resource was handed as it ran", () => {
  const other = `---\nkind: Acme.Greeter\nmetadata: { name: other }\ntext: other\n`;

  it.each([
    ["itself", "asks: other"],
    ["through a resource of a context it opened", "asks: other\nopens: own"],
    ["through a resource of a context opened within that one", "asks: other\nopens: nested"],
    ["through a resource of a context it opened in its module", "asks: other\nopens: module"],
  ])("binds it, %s", async (_, asks) => {
    const app = await running(`kind: Acme.Greeter\nmetadata: { name: greet }\ntext: Hello\n${asks}\n${other}`);
    await app.invoke("greet");
    const outcome = await app.reconcile(["text: other", "text: another"]);
    expect([...outcome.reinitialized].sort()).toEqual(["Acme.Greeter/greet", "Acme.Greeter/other"]);
  }, 60_000);

  it("binds it to the import where a library declares it", async () => {
    const app = await running(
      `kind: Acme.Greeter
metadata: { name: greet }
text: Hello
asks: Lib.said
---
kind: Telo.Import
metadata: { name: Lib }
source: ./lib
variables: { text: said }
`,
      "",
      {
        "lib/telo.yaml": `kind: Telo.Library
metadata: { name: Said }
imports: { Acme: ../acme }
variables: { text: { type: string } }
exports: { resources: [said] }
---
kind: Acme.Greeter
metadata: { name: said }
text: !cel "variables.text"
`,
      },
    );
    await app.invoke("greet");
    expect([...(await app.reconcile(["{ text: said }", "{ text: more }"])).reinitialized].sort()).toEqual(["Acme.Greeter/greet", "Telo.Import/Lib"]);
  }, 60_000);

  it("binds nothing where the resource was replaced since", async () => {
    const app = await running(`kind: Acme.Greeter\nmetadata: { name: greet }\ntext: Hello\nwaits: hello\nasks: other\n${other}`);
    const gate = holdAt("hello");
    const inFlight = app.invoke("greet");
    await gate.arrived;
    await app.reconcile(["text: Hello\nwaits: hello\nasks: other", "text: Hi"]);
    gate.open();
    await inFlight;
    expect((await app.reconcile(["text: other", "text: another"])).reinitialized).toEqual(["Acme.Greeter/other"]);
  }, 60_000);

  const store = "---\nkind: Acme.Store\nmetadata: { name: store }\nfile: one\n";

  it("binds it where a context it opened was handed another before, once something else restarted", async () => {
    const app = await running(
      `kind: Acme.Greeter\nmetadata: { name: greet }\ntext: Hello\nopens: own\nasks: first\nkeeps: other\n${other}---\nkind: Acme.Greeter\nmetadata: { name: first }\ntext: first\n${store}`,
    );
    await app.invoke("greet");
    expect((await app.reconcile(["file: one", "file: two"])).reinitialized).toEqual(["Acme.Store/store"]);
    expect((await app.reconcile(["text: other", "text: another"])).reinitialized).toEqual(["Acme.Greeter/greet", "Acme.Greeter/other"]);
  }, 60_000);

  it("binds it by the attempt that initialized it, where one before failed", async () => {
    const app = await running(
      `kind: Telo.Definition
metadata: { name: Tries }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./tries.mjs#Tries"]
schema: { type: object }
---
kind: Self.Tries
metadata: { name: tries }
${other}${store}`,
      "",
      {
        "tries.mjs": `let failed = false;
export const Tries = {
  create: (_, ctx) => ({
    init: async () => {
      ctx.resolveDeclaredManifest("other");
      if (failed) return;
      failed = true;
      throw new Error("not yet");
    },
    invoke: async () => ({}),
  }),
};
`,
      },
    );
    expect((await app.reconcile(["file: one", "file: two"])).reinitialized).toEqual(["Acme.Store/store"]);
    expect((await app.reconcile(["text: other", "text: another"])).reinitialized).toEqual(["Acme.Greeter/other", "Self.Tries/tries"]);
  }, 60_000);

  describe("by a context opened for no resource", () => {
    /** Has a resource of a context `context` opens, outside any resource's work, be handed `other`. */
    const handedIn = async (context: any) => {
      const child = context.spawnChildContext();
      child.registerManifest({ kind: "Acme.Greeter", metadata: { name: "stray" }, text: "stray", asks: "other" });
      await child.initializeResources();
      await child.invoke("Acme.Greeter", "stray", {});
    };
    const rootOf = (kernel: object) => (kernel as { rootContext: any }).rootContext;

    it("binds it to the application document", async () => {
      const app = await running(other.slice(4));
      await handedIn(rootOf(app.kernel));
      expect(await app.reconcile(["text: other", "text: another"])).toEqual({
        reinitialized: [],
        removed: [],
        restartRequired: "the application document is in the impact set",
      });
    }, 60_000);

    it.each(["isolated", "shared"])("binds it to the import of the library, one that is %s", async (lifecycle) => {
      const app = await running("kind: Telo.Import\nmetadata: { name: Lib }\nsource: ./lib\n", "", {
        "lib/telo.yaml": `kind: Telo.Library\nmetadata: { name: Said }\nlifecycle: ${lifecycle}\nimports: { Acme: ../acme }\n${other}`,
      });
      await handedIn(rootOf(app.kernel).children[0]);
      await app.editFile("lib/telo.yaml", ["text: other", "text: another"]);
      expect((await app.kernel.reconcile()).reinitialized).toEqual(["Telo.Import/Lib"]);
    }, 60_000);
  });
});

describe("a part one of which was started", () => {
  const LIBRARY = `kind: Telo.Library
metadata: { name: Stack }
imports: { Acme: ../acme }
variables: { port: { type: integer } }
resources: { api: { kind: Acme.Router } }
exports: { resources: [stack] }
---
kind: Acme.Server
metadata: { name: server }
port: !cel "variables.port"
router: !ref api
---
kind: Telo.Target
metadata: { name: stack }
targets: [!ref server]
`;
  const router = `kind: Acme.Router
metadata: { name: api }
label: api
routes:
  - { path: /, handler: !ref greet }
---
kind: Acme.Greeter
metadata: { name: greet }
text: Hello
`;

  it.each([
    ["a boot target", (port: number) => [served(port), TARGETS] as const, ["Acme.Router/api", "Acme.Server/server"]],
    [
      "started by a Telo.Target",
      (port: number) => [`${served(port)}---\nkind: Telo.Target\nmetadata: { name: stack }\ntargets: [!ref server]\n`, "targets: [!ref stack]\n"] as const,
      ["Acme.Router/api", "Acme.Server/server"],
    ],
    [
      "started by the Telo.Target a library exports",
      (port: number) => [`kind: Telo.Import
metadata: { name: Stack }
source: ./stack
variables: { port: ${port} }
resources: { api: !ref api }
---
${router}`, "targets: [!ref Stack.stack]\n"] as const,
      ["Acme.Router/api", "Telo.Import/Stack"],
    ],
  ])("is restarted on its port with the server %s", async (_, manifest, names) => {
    const port = await freePort();
    const [resources, application] = manifest(port);
    const app = await running(resources, application, { "stack/telo.yaml": LIBRARY });
    const id = app.kernel.kernelInstanceId;
    const greet = app.instance("greet");
    expect((await request(port, "/")).body).toBe("Hello");

    const outcome = await app.reconcile(["label: api", "label: api2"], ["path: /,", "path: /new,"]);
    expect(outcome).toEqual({ reinitialized: names, removed: [] });
    expect(probe().log).toEqual(["stop server", "-api", "+api2", "run server"]);
    expect((await request(port, "/new")).body).toBe("Hello");
    expect(app.kernel.kernelInstanceId).toBe(id);
    expect(app.instance("greet")).toBe(greet);
  }, 60_000);

  it("takes in the router once what its handler returns changes shape, and not for another text", async () => {
    const port = await freePort();
    const value = (text: string) => `---\nkind: Telo.Value\nmetadata: { name: shaped }\nvalue: ${text}\n`;
    const app = await running(
      served(port).replace("handler: !ref greet }", 'handler: !ref shaped, reply: !cel "result.text" }') + value("{ text: Hello }"),
      TARGETS,
    );
    expect((await app.reconcile(["{ text: Hello }", "{ text: Hi }"])).reinitialized).toEqual(["Telo.Value/shaped"]);
    expect((await request(port, "/")).body).toBe("Hi");
    expect((await app.reconcile(["{ text: Hi }", "{ text: Hi, more: 1 }"])).reinitialized).toEqual([
      "Acme.Router/api",
      "Acme.Server/server",
      "Telo.Value/shaped",
    ]);
  }, 60_000);
});

describe("a part one of which acquires as it initializes", () => {
  const STORED = "text: Rows\nstore: { kind: Acme.Store, file: one }";

  it("is restarted where it stands, a dispatch meanwhile cancelled and the server left alone", async () => {
    const port = await freePort();
    const app = await running(served(port, STORED), TARGETS);
    const kept = [app.instance("server"), app.instance("api")];
    expect((await request(port, "/")).body).toBe("Rows from one");

    const gate = holdAt("store");
    const reconciling = app.reconcile(["file: one", "file: two, startsAt: store"]);
    await gate.arrived;
    expect(await request(port, "/")).toMatchObject({ status: 503, body: "ERR_INVOKE_CANCELLED" });
    gate.open();
    expect(await reconciling).toEqual({
      reinitialized: ["Acme.Greeter/greet", "Acme.Store/greet.store"],
      removed: [],
    });
    expect(probe().log).toEqual(["-Rows", "-one", "+two", "+Rows"]);
    expect((await request(port, "/")).body).toBe("Rows from two");
    expect([app.instance("server"), app.instance("api")]).toEqual(kept);
  }, 60_000);

  it("takes down first what an earlier swap left finishing on it", async () => {
    const app = await running(`kind: Acme.Greeter
metadata: { name: greet }
text: Rows
waits: rows
store: !ref store
---
kind: Acme.Store
metadata: { name: store }
file: one
`);
    const gate = holdAt("rows");
    const inFlight = app.invoke("greet");
    await gate.arrived;
    await app.reconcile(["text: Rows\nwaits: rows", "text: Lines"]);
    await app.reconcile(["file: one", "file: two"]);
    expect(probe().log).toEqual(["+Lines", "-Rows", "-Lines", "-one", "+two", "+Lines"]);
    gate.open();
    await inFlight;
  }, 60_000);

  it("takes down first what still calls one an earlier swap left finishing on it", async () => {
    const app = await running(`kind: Acme.Greeter
metadata: { name: outer }
text: Outer
waits: outer
next: !ref greet
---
kind: Acme.Greeter
metadata: { name: greet }
text: Rows
store: !ref store
---
kind: Acme.Store
metadata: { name: store }
file: one
`);
    const gate = holdAt("outer");
    const inFlight = app.invoke("outer");
    await gate.arrived;
    await app.reconcile(["text: Outer\nwaits: outer", "text: Out"], ["text: Rows", "text: Lines"]);
    const outcome = await app.reconcile(["file: one", "file: two"]);
    expect([...outcome.reinitialized].sort()).toEqual(["Acme.Greeter/greet", "Acme.Store/store"]);
    gate.open();
    await inFlight;
    expect(await app.invoke("outer")).toEqual({ text: "Out, Lines from two" });
  }, 60_000);

  it("leaves the requests to the rest of the application answered meanwhile", async () => {
    const port = await freePort();
    const app = await running(
      `${served(port, STORED).replace("handler: !ref greet }", "handler: !ref greet }\n  - { path: /other, handler: !ref other }")}---\nkind: Acme.Greeter\nmetadata: { name: other }\ntext: Other\n`,
      TARGETS,
    );
    const gate = holdAt("store");
    const reconciling = app.reconcile(["file: one", "file: two, startsAt: store"]);
    await gate.arrived;
    expect(await request(port, "/other")).toMatchObject({ status: 200, body: "Other" });
    gate.open();
    await reconciling;
  }, 60_000);

  it("is ERR_RECONCILE_FAILED once it cannot be rebuilt", async () => {
    const app = await running(`kind: Acme.Store\nmetadata: { name: store }\nfile: one\n`);
    await expect(app.reconcile(["file: one", "file: two\nfails: true"])).rejects.toMatchObject({
      code: "ERR_RECONCILE_FAILED",
      message: expect.stringContaining("Acme.Store/store"),
    });
  }, 60_000);
});

describe("a refused edit", () => {
  const TWO = `kind: Acme.Greeter
metadata: { name: greet }
text: Hello
---
kind: Acme.Store
metadata: { name: store }
file: one
`;

  it("leaves everything running when a replacement does not initialize, a part to restart included", async () => {
    const app = await running(TWO);
    const before = [app.instance("greet"), app.instance("store")];
    await expect(
      app.reconcile(["text: Hello", "text: Hi\nfails: true\nnext: !ref more"], ["file: one\n", "file: two\n---\nkind: Acme.Greeter\nmetadata: { name: more }\ntext: more\n"]),
    ).rejects.toMatchObject({ code: "ERR_RESOURCE_INITIALIZATION_FAILED" });
    expect(probe().log).toEqual(["+more", "-more"]);
    expect([app.instance("greet"), app.instance("store"), app.instance("more")]).toEqual([...before, undefined]);
    expect(await app.invoke("greet")).toEqual({ text: "Hello" });

    probe().log.length = 0;
    const outcome = await app.reconcile(["fails: true\n", ""]);
    expect([...outcome.reinitialized].sort()).toEqual(["Acme.Greeter/greet", "Acme.Greeter/more", "Acme.Store/store"]);
    expect(await app.invoke("greet")).toEqual({ text: "Hi, more" });
  }, 60_000);

  it("leaves a contract first checked while it was built as it runs", async () => {
    const app = await running(`${TAKING}---\nkind: Acme.Greeter\nmetadata: { name: slow }\ntext: one\n`);
    const take = (n: unknown) => app.kernel.invoke("Telo.Sequence.taking", { n });
    const gate = holdAt("slow");
    const refused = app.reconcile(["type: integer", "type: string"], ["text: one", "text: two\nstartsAt: slow\nfails: true"]);
    await gate.arrived;
    await take(1);
    gate.open();
    await expect(refused).rejects.toMatchObject({ code: "ERR_RESOURCE_INITIALIZATION_FAILED" });
    await take(1);
    await expect(take("one")).rejects.toMatchObject({ code: "ERR_INPUT_INVALID" });
  }, 60_000);

  it("leaves nothing it declared for the next one to be read by", async () => {
    const app = await running(TWO);
    const kind = `---\nkind: Telo.Definition\nmetadata: { name: Extra }\nextends: Acme.Greeter\n`;
    await expect(app.reconcile(["file: one\n", `flie: one\n${kind}`])).rejects.toMatchObject({
      code: "ERR_MANIFEST_VALIDATION_FAILED",
    });
    await expect(
      app.reconcile([`flie: one\n${kind}`, "file: one\n"], ["Acme.Greeter", "Self.Extra"]),
    ).rejects.toMatchObject({
      diagnostics: expect.arrayContaining([expect.objectContaining({ code: "UNDEFINED_KIND" })]),
    });
    expect(await app.reconcile(["Self.Extra", "Acme.Greeter"])).toEqual({ reinitialized: [], removed: [] });
  }, 60_000);
});

it("judges what an edit writes by the named shape the same edit changes", async () => {
  const app = await running(`${TAKING}---
kind: Telo.Sequence
metadata: { name: giving }
steps: [{ name: given, invoke: !ref taking, inputs: { n: 1 } }]
`);
  await app.reconcile(["type: integer", "type: string"], ["{ n: 1 }", "{ n: one }"]);
  await app.kernel.invoke("Telo.Sequence.giving", {});
}, 60_000);

it("locates a failure of what stands where an edit moved it to", async () => {
  const fails = `kind: Telo.Sequence
metadata: { name: fails }
steps:
  - name: tries
    invoke: { kind: Telo.Sequence, steps: [{ name: gives, throw: { code: GIVEN_UP, message: gave up } }] }
`;
  const other = "kind: Acme.Greeter\nmetadata: { name: other }\ntext: other\n";
  const app = await running("kind: Acme.Store\nmetadata: { name: store }\nfile: one\n", "include: [one.yaml, two.yaml]\n", {
    "one.yaml": `${fails}---\n${other}`,
    "two.yaml": "kind: Acme.Greeter\nmetadata: { name: more }\ntext: more\n",
  });
  await app.editFile("one.yaml", [`${fails}---\n`, ""], ["text: other", "text: another"]);
  await app.editFile("two.yaml", ["text: more\n", `text: more\n---\n${fails}`]);
  expect((await app.kernel.reconcile()).reinitialized).toEqual(["Acme.Greeter/other"]);
  const error = await app.kernel.invoke("Telo.Sequence.fails", {}).then(() => undefined, (thrown) => thrown);
  expect(errorValueOf(error).frames!.map(({ module, position }) => [module?.split("/").at(-1), position])).toEqual([
    ["two.yaml", { line: 9, column: 44 }],
    ["two.yaml", { line: 8, column: 5 }],
  ]);
}, 60_000);

describe("a boot entry", () => {
  it.each([
    ["whose condition reads a changed resource", '{ ref: !ref job, when: !cel "resources.gate.lang == \'en\'" }', ["lang: en", "lang: pl"]],
    ["whose result a later one reads in a changed shape", "{ name: made, invoke: !ref made }\n  - { name: used, invoke: !ref job, when: !cel \"steps.made.result.go\" }", ["{ go: true }", "{ go: true, more: 1 }"]],
  ] as const)("%s restarts the application", async (_, entry, edit) => {
    const app = await running(
      `kind: Telo.Value
metadata: { name: made }
value: { go: true }
---
kind: Telo.TextTranslations
metadata: { name: gate }
lang: en
texts: []
---
kind: Acme.Greeter
metadata: { name: job }
text: job
`,
      `targets:\n  - ${entry}\n`,
    );
    const outcome = await app.reconcile(edit);
    expect(outcome.restartRequired).toBe("the application document is in the impact set");
  }, 60_000);
});

describe("an application stopped while an edit is being applied", () => {
  it("ends once the reload it waits for had its time, what comes up later undone", async () => {
    const clock = new ManualClock(Date.now());
    const app = await running(`kind: Acme.Greeter\nmetadata: { name: greet }\ntext: Hello\n`, "", {}, { clock });
    const gate = holdAt("greet");
    const refused = expect(app.reconcile(["text: Hello", "text: Hi\nstartsAt: greet"])).rejects.toMatchObject({ code: "ERR_INVOKE_CANCELLED" });
    await gate.arrived;
    const armed = clock.timerCount();
    const stopped = app.kernel.teardown();
    await expect.poll(() => clock.timerCount()).toBeGreaterThan(armed);
    clock.advance(RECONCILE_SETTLE_TIMEOUT_MS);
    await stopped;
    expect(probe().log).toEqual(["-Hello"]);
    gate.open();
    await refused;
    expect(probe().log).toEqual(["-Hello", "+Hi", "-Hi"]);
  }, 60_000);
});
