import * as fs from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { RuntimeError, RuntimeIsolation } from "@telorun/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { Kernel } from "../src/kernel.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";
import { CHILD_COMMAND } from "./runtime-child-command.js";

/**
 * What a reconcile does with the applications this one runs
 * (`kernel/specs/runtime-seam.md` §4), the same whichever process runs them. How
 * one kernel replaces its own resources is `reconcile-parts.test.ts`'s.
 */
const KINDS = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__/reconcile-children");
const ISOLATIONS: RuntimeIsolation[] = ["none", "process"];

const undo: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const asked = async (port: number) =>
  (await (await fetch(`http://127.0.0.1:${port}/`)).json()) as { text: string; id: string; generation?: string };

/** `files` written beside the fixture's kinds, `telo.yaml` of them run. `{log}`,
 *  `{dir}` and `{isolation}` are filled in every one. */
async function running(isolation: RuntimeIsolation, files: Record<string, string>) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-reconcile-children-")));
  undo.push(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.cp(KINDS, path.join(dir, "acme"), { recursive: true });
  const log = path.join(dir, "log");
  await fs.writeFile(log, "");
  // A YAML double-quoted value reads a backslash as an escape.
  const slashed = (file: string) => file.replaceAll("\\", "/");
  const filled = (text: string) => text.replaceAll("{log}", slashed(log)).replaceAll("{dir}", slashed(dir)).replaceAll("{isolation}", isolation);
  for (const [name, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await fs.writeFile(path.join(dir, name), filled(text));
  }
  const kernel = new Kernel({ sources: [new LocalFileSource()], env: {}, watchGeneration: "g1", childCommand: CHILD_COMMAND });
  undo.push(() => kernel.teardown());
  await kernel.load(path.join(dir, "telo.yaml"));
  await kernel.boot();
  await kernel.runTargets();
  const lines = async () => (await fs.readFile(log, "utf-8")).split("\n").filter(Boolean);
  const edit = async (...edits: (readonly [file: string, from: string, to: string])[]) => {
    for (const [file, from, to] of edits) {
      const text = await fs.readFile(path.join(dir, file), "utf-8");
      expect(text).toContain(from);
      await fs.writeFile(path.join(dir, file), text.replace(from, filled(to)));
    }
  };
  return {
    kernel,
    dir,
    lines,
    edit,
    /** What was recorded since the last call. */
    recorded: async () => {
      const all = await lines();
      await fs.writeFile(log, "");
      return all;
    },
    /** Waits until `line` was recorded. */
    seen: (line: string) => expect.poll(lines, { timeout: 60_000 }).toContain(line),
    touch: (name: string) => fs.writeFile(path.join(dir, name), ""),
    reconcile: async (...edits: (readonly [file: string, from: string, to: string])[]) => {
      await edit(...edits);
      return kernel.reconcile({ watchGeneration: "g2" });
    },
  };
}

const parent = (resources: string, targets: string) =>
  `kind: Telo.Application\nmetadata: { name: App }\nimports: { Acme: ./acme }\ntargets: [${targets}]\n---\n${resources}`;
const runner = (name: string, rest = "") =>
  `kind: Acme.Runner\nmetadata: { name: ${name} }\nsource: ./${name}\nlog: "{log}"\nisolation: {isolation}\n${rest}`;
/** An application answering `Hello` on `port`, a second greeter beside it. */
const served = (port: number, more = "", targets = "!ref server") => `kind: Telo.Application
metadata: { name: Web }
imports: { Acme: ../acme }
targets: [${targets}]
---
kind: Acme.Server
metadata: { name: server }
port: ${port}
handler: !ref greet
---
kind: Acme.Greeter
metadata: { name: greet }
text: Hello
log: "{log}"
---
kind: Acme.Greeter
metadata: { name: other }
text: other
log: "{log}"
${more}`;
const once = (text: string, more = "") => `kind: Telo.Application
metadata: { name: Job }
imports: { Acme: ../acme }
targets: [!ref job]
---
kind: Acme.Once
metadata: { name: job }
text: ${text}
log: "{log}"
${more}`;
const two = `${runner("web")}---\n${runner("shop")}`;

describe.each(ISOLATIONS)("a child application under isolation: %s", (isolation) => {
  it("replaces the handler edited in it, and nothing else of it or its parent", async () => {
    const port = await freePort();
    const app = await running(isolation, { "telo.yaml": parent(runner("web"), "!ref web"), "web/telo.yaml": served(port) });
    const before = await asked(port);
    expect(before).toMatchObject({ text: "Hello", generation: "g1" });
    await app.recorded();

    expect(await app.reconcile(["web/telo.yaml", "text: Hello", "text: Hi"])).toEqual({
      reinitialized: ["Acme.Greeter/web/greet"],
      removed: [],
    });
    // The generation is a notification, so under a process of its own it lands after the outcome.
    await expect.poll(() => asked(port)).toEqual({ text: "Hi", id: before.id, generation: "g2" });
    await app.seen("-Hello");
    expect(await app.recorded()).toEqual(["+Hi", "-Hello"]);
  }, 120_000);

  it("keeps everything, the generation included, on an edit that changes nothing", async () => {
    const port = await freePort();
    const app = await running(isolation, { "telo.yaml": parent(runner("web"), "!ref web"), "web/telo.yaml": served(port) });
    const before = await asked(port);
    await app.recorded();
    expect(await app.reconcile(["web/telo.yaml", "text: Hello", "# said first\ntext: Hello"])).toEqual({ reinitialized: [], removed: [] });
    expect(await asked(port)).toEqual(before);
    expect(await app.recorded()).toEqual([]);
  }, 120_000);

  it("names what an application it runs in turn replaced, one level further in", async () => {
    const [port, inner] = [await freePort(), await freePort()];
    const app = await running(isolation, {
      "telo.yaml": parent(runner("web"), "!ref web"),
      "web/telo.yaml": served(port, `---\n${runner("inner").replace("./inner", "../inner")}`, "!ref server, !ref inner"),
      "inner/telo.yaml": served(inner),
    });
    const before = [await asked(port), await asked(inner)];
    expect(await app.reconcile(["inner/telo.yaml", "text: Hello", "text: Hi"])).toEqual({
      reinitialized: ["Acme.Greeter/web/inner/greet"],
      removed: [],
    });
    await expect.poll(async () => [await asked(port), await asked(inner)]).toEqual([
      { ...before[0], generation: "g2" },
      { text: "Hi", id: before[1]!.id, generation: "g2" },
    ]);
  }, 120_000);

  it.each([
    { when: "a sibling's build fails", refused: ["shop/telo.yaml", "text: Hello", "text: Hi\nfails: true"], code: "ERR_RESOURCE_INITIALIZATION_FAILED" },
    { when: "a sibling is refused by its analysis", refused: ["shop/telo.yaml", "text: Hello", "texts: Hi"], code: "ERR_MANIFEST_VALIDATION_FAILED" },
  ] as const)("changes in no kernel when $when, which says where", async ({ refused, code }) => {
    const [port, shop] = [await freePort(), await freePort()];
    const app = await running(isolation, {
      "telo.yaml": parent(two, "!ref web, !ref shop"),
      "web/telo.yaml": served(port),
      "shop/telo.yaml": served(shop),
    });
    const before = [await asked(port), await asked(shop)];
    await app.recorded();
    const error = await app.reconcile(["web/telo.yaml", "text: Hello", "text: Hi"], [...refused]).then(
      () => undefined,
      (thrown: RuntimeError) => thrown,
    );
    expect(error).toMatchObject({ code, diagnostics: [{ kind: "Acme.Runner", resource: "shop", code }] });
    const placed = error!.diagnostics![0]!.children!;
    expect(placed.length).toBeGreaterThan(0);
    // Where the greeter is written, its line counted from zero.
    for (const { origin } of placed) {
      expect([origin?.filePath?.endsWith("/shop/telo.yaml"), origin?.range?.start.line]).toEqual([true, 10]);
    }
    expect([await asked(port), await asked(shop)]).toEqual(before);
    // Whatever the valid one prepared is undone again.
    const recorded = await app.recorded();
    expect(recorded.filter((each) => each === "+Hi")).toHaveLength(recorded.filter((each) => each === "-Hi").length);

    // The next cycle starts from what runs.
    const [file, , to] = refused;
    expect(await app.reconcile([file, to, "text: Hey"])).toEqual({
      reinitialized: expect.arrayContaining(["Acme.Greeter/web/greet", "Acme.Greeter/shop/greet"]),
      removed: [],
    });
    expect([(await asked(port)).text, (await asked(shop)).text]).toEqual(["Hi", "Hey"]);
  }, 120_000);

  it("drops what it prepared when its parent's own build fails", async () => {
    const port = await freePort();
    const app = await running(isolation, {
      "telo.yaml": parent(`${runner("web")}---\nkind: Acme.Greeter\nmetadata: { name: own }\ntext: own\nlog: "{log}"\n`, "!ref web"),
      "web/telo.yaml": served(port),
    });
    const before = await asked(port);
    await app.recorded();
    await expect(
      app.reconcile(["web/telo.yaml", "text: Hello", "text: Hi"], ["telo.yaml", "text: own", "text: own\nfails: true"]),
    ).rejects.toMatchObject({ code: "ERR_RESOURCE_INITIALIZATION_FAILED" });
    expect(await asked(port)).toEqual(before);
    expect(await app.recorded()).toEqual(["+Hi", "-Hi"]);
  }, 120_000);

  it("is started anew by its holder alone when its document changes, its sibling hearing the generation", async () => {
    const [port, shop] = [await freePort(), await freePort()];
    const app = await running(isolation, {
      "telo.yaml": parent(two, "!ref web, !ref shop"),
      "web/telo.yaml": served(port),
      "shop/telo.yaml": served(shop),
    });
    const [web, sibling] = [await asked(port), await asked(shop)];
    const outcome = await app.reconcile(["web/telo.yaml", "metadata: { name: Web }", "metadata: { name: Web }\nvariables: { a: { env: A, type: string, default: x } }"]);
    expect(outcome).toEqual({ reinitialized: ["Acme.Runner/web"], removed: [] });
    await expect.poll(() => asked(port)).toEqual({ text: "Hello", id: expect.not.stringMatching(web.id), generation: "g2" });
    await expect.poll(() => asked(shop)).toEqual({ ...sibling, generation: "g2" });
  }, 120_000);

  it("is started anew by its holder alone when it cannot apply what it prepared", async () => {
    const [port, shop] = [await freePort(), await freePort()];
    const store = `---\nkind: Acme.Store\nmetadata: { name: db }\nname: first\nlog: "{log}"\n`;
    const app = await running(isolation, {
      "telo.yaml": parent(two, "!ref web, !ref shop"),
      "web/telo.yaml": served(port, store).replace("text: Hello\n", "text: Hello\nstore: !ref db\n"),
      "shop/telo.yaml": served(shop),
    });
    const [web, sibling] = [await asked(port), await asked(shop)];
    // The store acquires, so it is restarted where it stands, once nothing can be undone.
    const outcome = await app.reconcile(["web/telo.yaml", "name: first", `name: second\nfailsFirstAt: "{dir}/failed"`]);
    expect(outcome).toEqual({ reinitialized: ["Acme.Runner/web"], removed: [] });
    await expect.poll(() => asked(port)).toEqual({ text: "Hello from second", id: expect.not.stringMatching(web.id), generation: "g2" });
    await expect.poll(() => asked(shop)).toEqual({ ...sibling, generation: "g2" });
  }, 120_000);

  it("that ended runs again when a file it was made of changed, and not otherwise", async () => {
    const app = await running(isolation, {
      "telo.yaml": parent(`${runner("job")}---\nkind: Acme.Latch\nmetadata: { name: on }\nuntil: "{dir}/stop"\n`, "!ref on, !ref job"),
      "job/telo.yaml": once("first", `---\n${runner("inner").replace("./inner", "../inner")}`).replace("!ref job]", "!ref job, !ref inner]"),
      "inner/telo.yaml": once("within"),
    });
    await app.seen("exit job 0");
    await app.recorded();
    expect(await app.reconcile(["telo.yaml", "name: on }", "name: on } # still"])).toEqual({ reinitialized: [], removed: [] });
    expect(await app.recorded()).toEqual([]);
    expect((await app.reconcile(["job/telo.yaml", "text: first", "text: second"])).reinitialized).toEqual(["Acme.Runner/job"]);
    await app.seen("exit job 0");
    expect(await app.recorded()).toContain("once second");
    // A file of an application it ran is a file it was made of.
    expect((await app.reconcile(["inner/telo.yaml", "text: within", "text: deeper"])).reinitialized).toEqual(["Acme.Runner/job"]);
    await app.seen("once deeper");
  }, 120_000);

  it("that is still starting starts again when a file it was made of changed", async () => {
    const app = await running(isolation, {
      "telo.yaml": parent(runner("web", "awaitStart: false\n"), "!ref web"),
      "web/telo.yaml": `kind: Telo.Application
metadata: { name: Web }
imports: { Acme: ../acme }
targets: [!ref job, !ref latch]
---
kind: Acme.Once
metadata: { name: job }
text: first
log: "{log}"
---
kind: Acme.Latch
metadata: { name: latch }
until: "{dir}/go"
starting: true
`,
    });
    await app.seen("once first");
    await app.recorded();
    expect(await app.reconcile()).toEqual({ reinitialized: [], removed: [] });
    expect((await app.reconcile(["web/telo.yaml", "text: first", "text: second"])).reinitialized).toEqual(["Acme.Runner/web"]);
    await app.seen("once second");
    await app.touch("go");
  }, 120_000);

  it.each([
    [false, []],
    [true, ["Acme.Runner/web"]],
  ])("ending while it holds what it prepared hangs nothing, and runs again when its files changed: %s", async (changes, reran) => {
    const app = await running(isolation, {
      "telo.yaml": parent(
        `${runner("web")}---\nkind: Acme.Greeter\nmetadata: { name: own }\ntext: own\nlog: "{log}"\n---\nkind: Acme.Latch\nmetadata: { name: on }\nuntil: "{dir}/stop"\n`,
        "!ref on, !ref web",
      ),
      "web/telo.yaml": `kind: Telo.Application
metadata: { name: Web }
imports: { Acme: ../acme }
targets: [!ref latch]
---
kind: Acme.Latch
metadata: { name: latch }
until: "{dir}/end"
---
kind: Acme.Greeter
metadata: { name: greet }
text: Hello
log: "{log}"
`,
    });
    await app.recorded();
    if (changes) await app.edit(["web/telo.yaml", "text: Hello", "text: Hi"]);
    // The parent builds only once every child has prepared.
    const outcome = app.reconcile(["telo.yaml", "text: own", `text: ours\nopensAt: "{dir}/built"`]);
    await app.seen("?ours");
    await app.touch("end");
    await app.seen("exit web 0");
    await app.touch("built");
    expect([...(await outcome).reinitialized].sort()).toEqual(["Acme.Greeter/own", ...reran]);
    const recorded = await app.recorded();
    expect(recorded.filter((line) => line === "run web")).toHaveLength(reran.length);
    if (changes) expect(recorded.indexOf("-Hi")).toBeLessThan(recorded.indexOf("exit web 0"));
  }, 120_000);

  it("asked to prepare when its parent stops ends with it, undoing what it had built", async () => {
    const app = await running(isolation, { "telo.yaml": parent(runner("web"), "!ref web"), "web/telo.yaml": served(await freePort()) });
    await app.recorded();
    const outcome = app.reconcile(["web/telo.yaml", "text: Hello", `text: Hi\nopensAt: "{dir}/built"`]).catch((error: unknown) => error);
    await app.seen("?Hi");
    const stopped = app.kernel.teardown();
    await app.touch("built");
    await stopped;
    expect(await outcome).toBeInstanceOf(Error);
    const recorded = await app.recorded();
    expect(recorded.filter((line) => line === "+Hi")).toHaveLength(recorded.filter((line) => line === "-Hi").length);
    expect(recorded).toEqual(expect.arrayContaining(["-Hello", "exit web 0"]));
  }, 120_000);

  it("is reached through a kind extending the one that runs it, and through an imported library", async () => {
    const [port, shop] = [await freePort(), await freePort()];
    const app = await running(isolation, {
      "telo.yaml": `kind: Telo.Application
metadata: { name: App }
imports: { Acme: ./acme, Lib: ./lib }
targets: [!ref web, !ref Lib.shop]
---
kind: Acme.Office
metadata: { name: web }
at: ./web
log: "{log}"
isolation: {isolation}
`,
      "lib/telo.yaml": `kind: Telo.Library
metadata: { name: Library }
imports: { Acme: ../acme }
exports: { resources: [shop] }
---
${runner("shop").replace("./shop", "../shop")}`,
      "web/telo.yaml": served(port),
      "shop/telo.yaml": served(shop),
    });
    const before = [await asked(port), await asked(shop)];
    const outcome = await app.reconcile(["web/telo.yaml", "text: Hello", "text: Hi"], ["shop/telo.yaml", "text: Hello", "text: Hey"]);
    expect([...outcome.reinitialized].sort()).toEqual(["Acme.Greeter/Lib.shop/greet", "Acme.Greeter/web/greet"]);
    expect([await asked(port), await asked(shop)].map(({ text, id }) => [text, id])).toEqual([
      ["Hi", before[0]!.id],
      ["Hey", before[1]!.id],
    ]);
  }, 120_000);

  it("holds the kernel that started it to the order of the messages", async () => {
    const app = await running(isolation, {
      "telo.yaml": parent(`kind: Acme.Latch\nmetadata: { name: on }\nuntil: "{dir}/stop"\n`, "!ref on"),
      "web/telo.yaml": served(await freePort()),
    });
    const { run, port } = await app.kernel.childRuntimes.get(isolation)!.run(path.join(app.dir, "web"), undefined, {});
    await run.started;
    const violation = { code: "ERR_CONTROLLER_PROTOCOL_VIOLATION" };
    await expect(port.applyReconcile()).rejects.toMatchObject(violation);
    await port.discardReconcile();
    const preparing = port.prepareReconcile();
    await expect(port.prepareReconcile()).rejects.toMatchObject(violation);
    expect(await preparing).toEqual({});
    await expect(port.prepareReconcile()).rejects.toMatchObject(violation);
    expect(await port.applyReconcile()).toEqual({ reinitialized: [], removed: [] });
    await run.cancel();
    expect(await port.prepareReconcile()).toBeUndefined();
  }, 120_000);
});
