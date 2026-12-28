import type { ResourceContext } from "@telorun/sdk";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * Which holders an edit of what they hold rebuilds with it, by what they read as
 * they ran — beside what the analysis read (`analyzer/nodejs/tests/load-reads.test.ts`).
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(here, "__fixtures__/early-bound-edges");

const undo: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

const kernelOf = (): Kernel => {
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {} });
  undo.push(() => kernel.teardown());
  return kernel;
};

/** The fixture's kinds with `resources`, booted in a directory of its own. */
async function booted(resources: string) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-early-bound-")));
  undo.push(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.cp(FIXTURE, dir, { recursive: true });
  const file = path.join(dir, "telo.yaml");
  const kinds = await fs.readFile(file, "utf-8");
  await fs.writeFile(file, `${kinds}---\n${resources}`);
  const kernel = kernelOf();
  await kernel.load(file);
  await kernel.boot();
  const edit = async (from: string, to: string) => {
    const text = await fs.readFile(file, "utf-8");
    expect(text).toContain(from);
    await fs.writeFile(file, text.replace(from, to));
  };
  return {
    kernel,
    file,
    edit,
    /** What a reconcile rebuilds once the file is edited `from` → `to`. */
    rebuiltBy: async (from: string, to: string) => {
      await edit(from, to);
      return (await kernel.reconcile()).reinitialized;
    },
    holder: (name: string) => (globalThis as { __earlyBoundHolders?: Record<string, ResourceContext> }).__earlyBoundHolders![name]!,
  };
}

const TAKES = (n: string) => `inputType: { kind: Telo.JsonSchema, schema: { type: object, properties: { ${n}: { type: string } } } }`;
const HANDLED = `kind: Self.Handler
metadata: { name: handler }
note: first
${TAKES("n")}
---
kind: Self.Holder
metadata: { name: holder }
handler: !ref handler
`;

describe("a contract a resource was answered", () => {
  it("rebuilds it once the next load answers another, and not before", async () => {
    const app = await booted(HANDLED);
    app.holder("holder").resolveContract!("/handler");
    expect(await app.rebuiltBy("note: first", "note: second")).toEqual(["Self.Handler/handler"]);
    expect(await app.rebuiltBy(TAKES("n"), TAKES("m"))).toContain("Self.Holder/holder");
  }, 60_000);

  it("rebuilds nothing of one that did not ask", async () => {
    const app = await booted(HANDLED);
    expect(await app.rebuiltBy(TAKES("n"), TAKES("m"))).not.toContain("Self.Holder/holder");
  }, 60_000);
});

describe("the kinds a resource was answered a stored document may hold", () => {
  it("rebuild it once the next load answers others, and not before", async () => {
    const app = await booted(HANDLED);
    app.holder("holder").resolveDeclarationKinds!("Self.Label");
    expect(await app.rebuiltBy("title: { type: string }", "title: { type: string, minLength: 1 }")).toEqual(["Telo.Definition/Rule"]);
    expect(await app.rebuiltBy("text: { type: string }", "text: { type: string, minLength: 1 }")).toEqual(["Self.Holder/holder", "Telo.Definition/Label"]);
  }, 60_000);
});

describe("a declaration a resource was handed", () => {
  it("rebuilds a holder nothing it writes refers to the declaration by", async () => {
    const app = await booted(`kind: Self.Label
metadata: { name: label }
text: first
---
kind: Self.Holder
metadata: { name: holder }
`);
    app.holder("holder").resolveDeclaredManifest!("label");
    expect(await app.rebuiltBy("text: first", "text: second")).toEqual(["Self.Holder/holder", "Self.Label/label"]);
  }, 60_000);
});

describe("a prepared declaration", () => {
  const rule = (name: string, title = "x") => `kind: Self.Rule\nmetadata: { name: ${name} }\ntitle: ${title}\n`;
  const MAPPED = { references: { "/source": "/handler" } };

  it.each([
    ["prepared", "x", []],
    ["refused", "[1]", ["SCHEMA_VIOLATION"]],
  ])("rebuilds its caller with every declaration it reached, its kind's document included, one %s", async (_, title, codes) => {
    const app = await booted(HANDLED);
    const prepare = async () => (await app.holder("holder").prepareDeclaration!(rule("stored", title), MAPPED)).diagnostics.map((d) => d.code);
    expect(await prepare()).toEqual(codes);
    expect(await app.rebuiltBy("note: first", "note: second")).toEqual(["Self.Handler/handler", "Self.Holder/holder"]);
    await prepare();
    expect(await app.rebuiltBy("title: { type: string }", "title: { type: string, minLength: 1 }")).toEqual(["Self.Holder/holder", "Telo.Definition/Rule"]);
  }, 60_000);

  it("adds nothing to what is held for each further document", async () => {
    const app = await booted(HANDLED);
    const prepare = (name: string) => app.holder("holder").prepareDeclaration!(rule(name), MAPPED);
    await prepare("first");
    const held = () =>
      [...app.kernel.runtimeReads.entries()].reduce(
        (count, { contracts, declarations, reached }) => count + [...contracts].length + declarations.size + reached.size,
        0,
      );
    const once = held();
    expect(once).toBeGreaterThan(0);
    for (let i = 0; i < 199; i++) await prepare(`stored${i}`);
    expect(held()).toBe(once);
  }, 60_000);
});

describe("a native function's data view", () => {
  it("rebuilds the function with every declaration the view was read off, one viewed before included", async () => {
    const app = await booted(`kind: Self.Label
metadata: { name: base }
text: Base
---
kind: Self.Label
metadata: { name: top }
text: Top
peer: !ref base
---
kind: Self.Read
metadata: { name: readTop }
source: !ref top
---
kind: Self.Read
metadata: { name: readAgain }
source: !ref top
`);
    expect(await app.rebuiltBy("text: Base", "text: Other")).toEqual(["Self.Label/base", "Self.Label/top", "Self.Read/readAgain", "Self.Read/readTop"]);
  }, 60_000);
});

describe("a resource resolved by name while another is initialized", () => {
  it("rebuilds the one that resolved it", async () => {
    const app = await booted(`kind: Self.Label
metadata: { name: label }
text: first
---
kind: Self.Holder
metadata: { name: holder }
named: label
`);
    expect(await app.rebuiltBy("text: first", "text: second")).toEqual(["Self.Holder/holder", "Self.Label/label"]);
  }, 60_000);
});

describe("a member read through a slot that only dispatches", () => {
  it("rebuilds the holder that read it", async () => {
    const app = await booted(HANDLED.replace("name: holder }", "name: holder }\nreads: note"));
    expect(await app.rebuiltBy("note: first", "note: second")).toEqual(["Self.Handler/handler", "Self.Holder/holder"]);
  }, 60_000);
});

describe("a holder of a declaration that stands", () => {
  it("is left alone where a reconcile rebuilds the holder of another", async () => {
    const app = await booted(`kind: Self.Label
metadata: { name: first }
text: a
---
kind: Self.Label
metadata: { name: second }
text: b
---
kind: Self.Holder
metadata: { name: byName }
named: first
---
kind: Self.Holder
metadata: { name: handed }
`);
    app.holder("handed").resolveDeclaredManifest!("second");
    expect(await app.rebuiltBy("text: b", "text: c")).toEqual(["Self.Holder/handed", "Self.Label/second"]);
  }, 60_000);
});

describe("a contract naming a shape nothing refers to it by", () => {
  it("has a reconcile rebuild the resource whose contract it is", async () => {
    const app = await booted(`kind: Telo.JsonSchema
metadata: { name: Entry }
schema: { type: object, properties: { n: { type: string } } }
---
kind: Self.Handler
metadata: { name: handler }
inputType: { kind: Telo.JsonSchema, schema: { type: object, properties: { entry: { $ref: "telo://Self/Entry" } } } }
`);
    expect(await app.rebuiltBy("{ n: { type: string } }", "{ m: { type: string } }")).toContain("Self.Handler/handler");
  }, 60_000);
});

describe("a load whose analysis kept no reads of the declarations that run", () => {
  const GREETED = (greeting: string) => `kind: Telo.Value
metadata: { name: greet }
value: ${greeting}
---
kind: Telo.Sequence
metadata: { name: api }
steps:
  - { name: greeted, invoke: !ref greet }
  - { name: said, value: !cel "steps.greeted.result.text" }
`;

  it("is read when its verdict was stamped by an earlier run", async () => {
    const first = await booted(GREETED("{ text: Hello }"));
    expect(await fs.readdir(path.join(path.dirname(first.file), ".telo/cache/analysis"))).toHaveLength(1);
    // The same bytes, already judged: this kernel validates nothing.
    const stamped = kernelOf();
    await stamped.load(first.file);
    await stamped.boot();
    await first.edit("{ text: Hello }", "{ text: Hello, count: 1 }");
    expect((await stamped.reconcile()).reinitialized).toEqual(["Telo.Sequence/api", "Telo.Value/greet"]);
  }, 60_000);

  it("is read as it runs when its manifest holds a choice", async () => {
    const chosen = GREETED('!if { if: !cel "module.name == \'EarlyBound\'", then: { text: Hello }, else: { text: Bye } }');
    const app = await booted(chosen);
    expect(await app.rebuiltBy("text: Hello", "text: Hi")).toEqual(["Telo.Value/greet"]);
    expect(await app.rebuiltBy("{ text: Hi }", "{ text: Hi, count: 1 }")).toEqual(["Telo.Sequence/api", "Telo.Value/greet"]);
  }, 60_000);
});
