import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { freePort, moduleSource, WatchSession } from "./watch-session.js";

/**
 * `telo run --watch` reconciles the kernel it built instead of building another,
 * and builds another only when it must.
 */

let scratch: string;
let session: WatchSession | undefined;

beforeAll(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "telo-watch-reload-")));
});
afterEach(async () => {
  await session?.stop();
  session = undefined;
}, 20_000);
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function appDir(name: string, manifest: (dir: string) => string): string {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "telo.yaml"), manifest(dir));
  return dir;
}

const cache = () => path.join(scratch, "cache");

/** A served application whose two routes share one handler; `extra` adds a member to what it returns. */
const greeter = (dir: string, port: number, options: { text?: string; extra?: boolean; name?: string; comment?: string } = {}) => `kind: Telo.Application
metadata:
  name: ${options.name ?? "Greeter"}
imports:
  Http: ${moduleSource(dir, "http-server")}
targets:
  - !ref server
---
kind: Http.Server
metadata:
  name: server
listen: { port: ${port} }
mounts:
  - { path: /, mount: !ref api }
---
kind: Http.Api
metadata:
  name: api
routes:
  - request: { path: /hello, method: GET }
    handler: !ref greet
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
  - request: { path: /hi, method: GET }
    handler: !ref greet
    returns:
      - status: 200
        content: { application/json: { body: !cel "result" } }
---
kind: Telo.Value
metadata:
  name: greet
value: { text: ${options.text ?? "Hello"}${options.extra ? ", extra: 1" : ""} }
${options.comment ? `# ${options.comment}\n` : ""}`;

const answer = async (port: number): Promise<unknown> => (await fetch(`http://127.0.0.1:${port}/hello`)).json();

const REFUSED = "[watch] keeping the running application; waiting for changes";

describe.skipIf(process.platform === "win32")("telo run --watch reconciling", () => {
  it("reloads only the handler a text edit changes, with no kernel stopped", async () => {
    const port = await freePort();
    const dir = appDir("text", (d) => greeter(d, port));
    session = WatchSession.start(dir, cache());
    await session.until("the server to start", () => session!.events("Kernel.Started").length === 1);
    expect(await answer(port)).toEqual({ text: "Hello" });

    session.write(greeter(dir, port, { text: "Hi" }));
    await session.untilPrinted("[watch] reloaded Telo.Value/greet");
    await session.untilReconciled(1);

    expect(await answer(port)).toEqual({ text: "Hi" });
    expect(session.events("Kernel.Reconciled").map((event) => event.payload)).toEqual([
      { reinitialized: ["Telo.Value/greet"], removed: [] },
    ]);
    expect(session.events("Kernel.Starting")).toHaveLength(1);
    expect(session.events("Kernel.Stopped")).toHaveLength(0);
  }, 180_000);

  it("rebuilds the router and server beside a handler whose returned shape changed", async () => {
    const port = await freePort();
    const dir = appDir("shape", (d) => greeter(d, port));
    session = WatchSession.start(dir, cache());
    await session.until("the server to start", () => session!.events("Kernel.Started").length === 1);

    session.write(greeter(dir, port, { extra: true }));
    await session.until("the reload", () => session!.events("Kernel.Reconciled").length === 1);

    const [reloaded] = session.watchLines.filter((line) => line.startsWith("[watch] reloaded"));
    for (const name of ["Telo.Value/greet", "Http.Api/api", "Http.Server/server"]) expect(reloaded).toContain(name);
    expect(await answer(port)).toEqual({ text: "Hello", extra: 1 });
    expect(session.events("Kernel.Stopped")).toHaveLength(0);
  }, 180_000);

  it("prints nothing to reload for a comment-only save, and still emits Kernel.Reconciled", async () => {
    const port = await freePort();
    const dir = appDir("comment", (d) => greeter(d, port));
    session = WatchSession.start(dir, cache());
    await session.until("the server to start", () => session!.events("Kernel.Started").length === 1);

    session.write(greeter(dir, port, { comment: "a note" }));
    await session.untilPrinted("[watch] nothing to reload");
    await session.untilReconciled(1);

    expect(session.events("Kernel.Reconciled").map((event) => event.payload)).toEqual([{ reinitialized: [], removed: [] }]);
  }, 180_000);

  it("keeps the running application on a refused edit, with no failed run, and reloads once it is fixed", async () => {
    const port = await freePort();
    const dir = appDir("refused", (d) => greeter(d, port));
    session = WatchSession.start(dir, cache());
    await session.until("the server to start", () => session!.events("Kernel.Started").length === 1);

    session.write(greeter(dir, port).replace("value: {", "vaule: {"));
    await session.untilPrinted(REFUSED);

    expect(session.lines.some((line) => line.includes("SCHEMA_VIOLATION") && line.includes("telo.yaml:"))).toBe(true);
    expect(await answer(port)).toEqual({ text: "Hello" });
    expect(session.events("Kernel.RunFailed")).toHaveLength(0);
    expect(session.events("Kernel.Reconciled")).toHaveLength(0);
    expect(session.events("Kernel.Stopped")).toHaveLength(0);

    session.write(greeter(dir, port, { text: "Fixed" }));
    await session.untilPrinted("[watch] reloaded Telo.Value/greet");
    expect(await answer(port)).toEqual({ text: "Fixed" });
  }, 180_000);

  /** {@link greeter} answering through `handler`, with `files` of its own beside it. */
  const startServing = async (name: string, port: number, handler: { replacing: string; by: string; imports?: string }, files: Record<string, string>) => {
    const dir = appDir(name, (d) =>
      greeter(d, port)
        .replace("targets:", `${handler.imports ?? ""}targets:`)
        .replace(handler.replacing, handler.by),
    );
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
    session = WatchSession.start(dir, cache());
    await session.until("the server to start", () => session!.events("Kernel.Started").length === 1);
    return (file: string, from: string, to: string) => {
      const text = fs.readFileSync(path.join(dir, file), "utf8");
      expect(text).toContain(from);
      fs.writeFileSync(path.join(dir, file), text.replace(from, to));
    };
  };
  const valueOf = (text: string) => `kind: Telo.Value\nmetadata:\n  name: greet\nvalue: { text: ${text} }\n`;

  it("reloads only the resource edited in a local library", async () => {
    const port = await freePort();
    const edit = await startServing(
      "library",
      port,
      { replacing: "handler: !ref greet\n", by: "handler: !ref Words.greet\n", imports: "  Words: ./words\n" },
      { "words/telo.yaml": `kind: Telo.Library\nmetadata: { name: Words }\nexports: { resources: [greet] }\n---\n${valueOf("Library")}` },
    );
    expect(await answer(port)).toEqual({ text: "Library" });

    edit("words/telo.yaml", "text: Library", "text: Edited");
    await session!.untilPrinted("[watch] reloaded Telo.Value/Words.greet");

    expect(await answer(port)).toEqual({ text: "Edited" });
    expect(session!.events("Kernel.Stopped")).toHaveLength(0);
  }, 180_000);

  it("caches the manifest of a library an edit made the application import", async () => {
    const port = await freePort();
    const remote = http.createServer((_request, response) => response.end("kind: Telo.Library\nmetadata: { name: Remote }\n"));
    await new Promise<void>((resolve) => remote.listen(0, "127.0.0.1", resolve));
    try {
      const edit = await startServing(
        "cached-import",
        port,
        { replacing: "handler: !ref greet\n", by: "handler: !ref Words.greet\n", imports: "  Words: ./words\n" },
        { "words/telo.yaml": `kind: Telo.Library\nmetadata: { name: Words }\nexports: { resources: [greet] }\n---\n${valueOf("Library")}` },
      );
      const url = `http://127.0.0.1:${(remote.address() as net.AddressInfo).port}/remote.yaml`;

      edit("words/telo.yaml", "metadata: { name: Words }", `metadata: { name: Words }\nimports: { Remote: ${url} }`);
      await session!.untilPrinted(/^\[watch\] reloaded Telo\.Import\//);

      // The reload is announced before its manifests are cached.
      const cached = path.join(cache(), "manifests", "url");
      await session!.until("the manifest to be cached", () => fs.existsSync(cached) && fs.readdirSync(cached).length > 0);
    } finally {
      await new Promise((resolve) => remote.close(resolve));
    }
  }, 180_000);

  const OWN_KIND = {
    replacing: valueOf("Hello"),
    by: `kind: Telo.Definition
metadata:
  name: Greeting
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./greeting.mjs&local_path=./greeting.ts#Greeting"]
schema:
  type: object
  additionalProperties: false
  required: [text]
  properties: { text: { type: string } }
---
kind: Self.Greeting
metadata:
  name: greet
text: Hello
`,
  };
  const GREETING = { "greeting.ts": "export const Greeting = {\n  create: ({ text }: { text: string }) => ({ invoke: async () => ({ text }) }),\n};\n" };

  /** {@link OWN_KIND} whose instance's `init()` waits while the file `hold` exists, and notes at `<hold>.entered` that it did. */
  const holdingKind = (hold: string) => ({
    replacing: OWN_KIND.replacing,
    by: OWN_KIND.by.replace("properties: { text: { type: string } }", "properties: { text: { type: string }, hold: { type: string } }").replace("text: Hello\n", `text: Hello\nhold: ${hold}\n`),
  });
  const HOLDING_GREETING = {
    "greeting.ts": `import * as fs from "node:fs";
export const Greeting = {
  create: ({ text, hold }: { text: string; hold?: string }) => ({
    init: async () => {
      if (hold && fs.existsSync(hold)) fs.writeFileSync(hold + ".entered", "");
      while (hold && fs.existsSync(hold)) await new Promise((resolve) => setTimeout(resolve, 20));
    },
    invoke: async () => ({ text }),
  }),
};
`,
  };

  it("reloads the instances of a kind the application declares with its document", async () => {
    const port = await freePort();
    const edit = await startServing("own-kind", port, OWN_KIND, GREETING);

    edit("telo.yaml", "required: [text]", "required: []");
    await session!.untilPrinted("[watch] reloaded Self.Greeting/greet, Telo.Definition/Greeting");

    expect(await answer(port)).toEqual({ text: "Hello" });
    expect(session!.events("Kernel.Stopped")).toHaveLength(0);
  }, 180_000);

  it("runs the controller source an edit saved, and keeps the running one while the source does not build", async () => {
    const port = await freePort();
    const edit = await startServing("own-source", port, OWN_KIND, GREETING);

    edit("greeting.ts", "({ text }) })", "({ text: `${text}!` }) })");
    await session!.untilPrinted("[watch] reloaded Self.Greeting/greet, Telo.Definition/Greeting");
    expect(await answer(port)).toEqual({ text: "Hello!" });

    edit("greeting.ts", "${text}!` })", "${text}!` }");
    await session!.untilPrinted(REFUSED);
    expect(session!.lines.some((line) => line.includes("greeting.ts:2:"))).toBe(true);
    expect(await answer(port)).toEqual({ text: "Hello!" });

    edit("greeting.ts", "${text}!` }", "${text}?` })");
    await session!.untilPrinted("[watch] reloaded Self.Greeting/greet, Telo.Definition/Greeting", 2);
    expect(await answer(port)).toEqual({ text: "Hello?" });
    expect(session!.events("Kernel.Stopped")).toHaveLength(0);
  }, 180_000);

  it("builds another kernel when the application document changed", async () => {
    const port = await freePort();
    const dir = appDir("document", (d) => greeter(d, port));
    session = WatchSession.start(dir, cache());
    await session.until("the server to start", () => session!.events("Kernel.Started").length === 1);

    session.write(greeter(dir, port, { name: "Renamed" }));
    await session.untilPrinted("[watch] restarting: the application document changed");
    await session.until("the second kernel to start", () => session!.events("Kernel.Started").length === 2);

    expect(session.events("Kernel.Reconciled")).toHaveLength(0);
    expect(await answer(port)).toEqual({ text: "Hello" });
  }, 180_000);

  it("makes any number of saves during a cycle one further cycle, on the last content", async () => {
    const port = await freePort();
    const hold = path.join(scratch, "saves.hold");
    const edit = await startServing("saves", port, holdingKind(hold), HOLDING_GREETING);
    const save = async (from: string, to: string) => {
      const seen = session!.changes;
      edit("telo.yaml", from, to);
      await session!.until("the save to be seen", () => session!.changes > seen);
    };

    fs.writeFileSync(hold, "");
    await save("text: Hello", "text: One");
    await session!.until("the replacement's init to be held", () => fs.existsSync(`${hold}.entered`));
    await save("text: One", "text: Two");
    await save("text: Two", "text: Three");
    await save("text: Three", "text: Four");
    fs.rmSync(hold);

    await session!.until("the cycle on the first save and one on the last", () => session!.events("Kernel.Reconciled").length === 2);
    expect(await answer(port)).toEqual({ text: "Four" });

    // A further cycle the saves made would come before this one's, rebuilding nothing.
    edit("telo.yaml", "text: Four", "text: Five");
    const rebuilding = () => session!.events("Kernel.Reconciled").filter((event) => event.payload.reinitialized.length > 0);
    await session!.until("the cycle on the marker", () => rebuilding().length === 3);
    expect(session!.events("Kernel.Reconciled")).toHaveLength(3);
  }, 180_000);

  it("builds another kernel when an in-place restart failed after it had begun", async () => {
    const port = await freePort();
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, "0.0.0.0", resolve));
    const busy = (blocker.address() as net.AddressInfo).port;
    const dir = appDir("failing", (d) => greeter(d, port));
    try {
      session = WatchSession.start(dir, cache());
      await session.until("the server to start", () => session!.events("Kernel.Started").length === 1);

      session.write(greeter(dir, port).replace(`port: ${port}`, `port: ${busy}`));
      await session.untilPrinted("[watch] restarting: reconciliation failed");

      expect(session.lines.some((line) => line.includes("ERR_RECONCILE_FAILED"))).toBe(true);
      expect(session.events("Kernel.Reconciled")).toHaveLength(0);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  }, 180_000);
});

describe.skipIf(process.platform === "win32")("telo run --watch over child applications", () => {
  /** A parent running a served child, which runs nothing itself: `<root>/parent` and `<root>/child`. */
  function parentOfServer(name: string, port: number) {
    const root = path.join(scratch, name);
    const parent = path.join(root, "parent");
    const child = path.join(root, "child");
    fs.mkdirSync(parent, { recursive: true });
    fs.mkdirSync(child);
    fs.writeFileSync(
      path.join(parent, "telo.yaml"),
      `kind: Telo.Application
metadata:
  name: Parent
imports:
  App: ${moduleSource(parent, "app")}
targets:
  - !ref web
---
kind: App.Instance
metadata:
  name: web
source: ../child
`,
    );
    const childFile = path.join(child, "telo.yaml");
    fs.writeFileSync(childFile, greeter(child, port));
    return { parent, child, childFile };
  }

  it("starts a cycle for an edit to a child and names the resource it rebuilt by its path", async () => {
    const port = await freePort();
    const { parent, child, childFile } = parentOfServer("child-edit", port);
    session = WatchSession.start(parent, cache());
    await session.until("the child to serve", () => session!.lines.some((line) => line.includes("http.server.started")));

    fs.writeFileSync(childFile, greeter(child, port, { text: "Deep" }));
    await session.untilPrinted("[watch] reloaded Telo.Value/web/greet");

    expect(await answer(port)).toEqual({ text: "Deep" });
    expect(session.events("Kernel.Stopped")).toHaveLength(0);
  }, 180_000);

  it("names the child's own file and line for an edit the child refuses, and keeps both running", async () => {
    const port = await freePort();
    const { parent, child, childFile } = parentOfServer("child-refused", port);
    session = WatchSession.start(parent, cache());
    await session.until("the child to serve", () => session!.lines.some((line) => line.includes("http.server.started")));

    fs.writeFileSync(childFile, greeter(child, port).replace("value: {", "vaule: {"));
    await session.untilPrinted(REFUSED);

    expect(session.lines.some((line) => /child\/telo\.yaml:\d+:\d+ .*SCHEMA_VIOLATION/.test(line))).toBe(true);
    expect(await answer(port)).toEqual({ text: "Hello" });
    expect(session.events("Kernel.RunFailed")).toHaveLength(0);
  }, 180_000);

  it("starts a cycle for an edit to a grandchild", async () => {
    const port = await freePort();
    const root = path.join(scratch, "grandchild");
    const [parent, child, inner] = ["parent", "child", "inner"].map((name) => path.join(root, name));
    for (const dir of [parent, child, inner]) fs.mkdirSync(dir, { recursive: true });
    const runs = (dir: string, name: string, runName: string, source: string) => `kind: Telo.Application
metadata:
  name: ${name}
imports:
  App: ${moduleSource(dir, "app")}
targets:
  - !ref ${runName}
---
kind: App.Instance
metadata:
  name: ${runName}
source: ${source}
`;
    fs.writeFileSync(path.join(parent, "telo.yaml"), runs(parent, "Parent", "web", "../child"));
    fs.writeFileSync(path.join(child, "telo.yaml"), runs(child, "Child", "inner", "../inner"));
    fs.writeFileSync(path.join(inner, "telo.yaml"), greeter(inner, port));

    session = WatchSession.start(parent, cache());
    await session.until("the grandchild to serve", () => session!.lines.some((line) => line.includes("http.server.started")));

    fs.writeFileSync(path.join(inner, "telo.yaml"), greeter(inner, port, { text: "Deep" }));
    await session.untilPrinted("[watch] reloaded Telo.Value/web/inner/greet");

    expect(await answer(port)).toEqual({ text: "Deep" });
    expect(session.events("Kernel.Stopped")).toHaveLength(0);
  }, 180_000);
});

describe.skipIf(process.platform === "win32")("telo run --watch restarting", () => {
  const oneShot = (dir: string, word: string) => `kind: Telo.Application
metadata:
  name: OneShot
imports:
  Console: ${moduleSource(dir, "console")}
targets:
  - !ref main
---
kind: Telo.Sequence
metadata:
  name: main
steps:
  - name: say
    invoke:
      kind: Console.WriteLine
    inputs:
      output: ${word}
`;

  it("runs a finished one-shot application again on a save", async () => {
    const dir = appDir("finished", (d) => oneShot(d, "first-run"));
    session = WatchSession.start(dir, cache());
    await session.until("the first run to stop", () => session!.events("Kernel.Stopped").length === 1);

    session.write(oneShot(dir, "second-run"));
    await session.untilPrinted("[watch] restarting: the application had finished");
    await session.until("the second run to print", () => session!.lines.includes("second-run"));
    expect(session.events("Kernel.Reconciled")).toHaveLength(0);
  }, 180_000);

  it("builds a kernel on a save after a failed boot", async () => {
    const failing = (dir: string, step: string) => `kind: Telo.Application
metadata:
  name: FailedBoot
imports:
  Console: ${moduleSource(dir, "console")}
targets:
  - !ref main
---
kind: Telo.Sequence
metadata:
  name: main
steps:
  - name: step
    ${step}
`;
    const boom = "throw: { code: ERR_BOOM, message: the boot fails }";
    const fixed = "invoke: { kind: Console.WriteLine }\n    inputs: { output: recovered }";
    const dir = appDir("failed-boot", (d) => failing(d, boom));
    session = WatchSession.start(dir, cache());
    await session.until("the failed run", () => session!.events("Kernel.RunFailed").length === 1);

    session.write(failing(dir, fixed));
    await session.untilPrinted("[watch] restarting: the application was not running");
    await session.until("recovered to print", () => session!.lines.includes("recovered"));
  }, 180_000);

  it("builds a kernel on a save while the application is still booting", async () => {
    const slow = (dir: string, step: string) => `kind: Telo.Application
metadata:
  name: SlowBoot
imports:
  Console: ${moduleSource(dir, "console")}
  Timer: ${moduleSource(dir, "timer")}
targets:
  - !ref main
---
kind: Telo.Sequence
metadata:
  name: main
steps:
  - name: step
    ${step}
`;
    const wait = "invoke: { kind: Timer.Delay }\n    inputs: { duration: 10m }";
    const say = "invoke: { kind: Console.WriteLine }\n    inputs: { output: quick }";
    const dir = appDir("booting", (d) => slow(d, wait));
    session = WatchSession.start(dir, cache());
    await session.until("the boot to begin", () => session!.events("Kernel.Starting").length === 1);

    session.write(slow(dir, say));
    await session.untilPrinted("[watch] restarting: the application was not running");
    await session.until("quick to print", () => session!.lines.includes("quick"));
  }, 180_000);
});

describe.skipIf(process.platform === "win32")("telo run --watch and an application that ends", () => {
  /** A service holding the application until the file `until` exists, whose teardown waits while `block` does, beside an operation whose init waits while `hold` does. */
  const holding = (name: string, text = "one") => {
    const files = { until: path.join(scratch, `${name}.until`), block: path.join(scratch, `${name}.block`), hold: path.join(scratch, `${name}.hold`) };
    const dir = appDir(name, () => `kind: Telo.Application
metadata: { name: Holding }
targets:
  - !ref holder
---
kind: Telo.Definition
metadata: { name: Holder }
extends: Telo.Service
controllers: ["pkg:telo/local/js?path=./ctrl.mjs&local_path=./ctrl.ts#Holder"]
schema: { type: object, additionalProperties: false, required: [until], properties: { until: { type: string }, block: { type: string } } }
---
kind: Telo.Definition
metadata: { name: Gate }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./ctrl.mjs&local_path=./ctrl.ts#Gate"]
schema: { type: object, additionalProperties: false, required: [text], properties: { text: { type: string }, hold: { type: string } } }
---
kind: Self.Holder
metadata: { name: holder }
until: ${files.until}
block: ${files.block}
---
kind: Self.Gate
metadata: { name: gate }
text: ${text}
hold: ${files.hold}
`);
    fs.writeFileSync(
      path.join(dir, "ctrl.ts"),
      `import * as fs from "node:fs";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const Holder = {
  create: ({ until, block }: { until: string; block?: string }, ctx: any) => ({
    run: () =>
      ctx.effect("hold the application", async () => {
        const release = ctx.acquireHold("holder");
        let released = false;
        const done = () => {
          if (!released) { released = true; release(); }
        };
        const timer = setInterval(() => {
          if (fs.existsSync(until)) { clearInterval(timer); done(); }
        }, 20);
        return {
          result: undefined,
          inverse: async () => {
            clearInterval(timer);
            done();
            while (block && fs.existsSync(block)) await sleep(20);
          },
        };
      }),
  }),
};
export const Gate = {
  create: ({ hold }: { text: string; hold?: string }) => ({
    init: async () => {
      if (hold && fs.existsSync(hold)) fs.writeFileSync(hold + ".entered", "");
      while (hold && fs.existsSync(hold)) await sleep(20);
    },
    invoke: async () => ({}),
  }),
};
`,
    );
    const edit = (from: string, to: string) => {
      const file = path.join(dir, "telo.yaml");
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(from, to));
    };
    return { dir, files, edit };
  };
  const failures = () => session!.lines.filter((line) => line.includes("Cannot reconcile") || line.includes("keeping the running application"));

  it("runs the application again for a save made while it tears down", async () => {
    const { dir, files, edit } = holding("save-in-teardown");
    fs.writeFileSync(files.block, "");
    session = WatchSession.start(dir, cache());
    await session.until("the server to start", () => session!.events("Kernel.Started").length === 1);
    fs.writeFileSync(files.until, "");
    await session.until("the teardown to begin", () => session!.events("Kernel.Stopping").length === 1);

    edit("text: one", "text: two");
    await session.until("the save to be seen", () => session!.changes === 1);
    fs.rmSync(files.block);

    await session.untilPrinted("[watch] restarting: the application had finished");
    await session.until("the second kernel to start", () => session!.events("Kernel.Started").length === 2);
    expect(failures()).toEqual([]);
    const beforeRestart = session.watchLines.slice(0, session.watchLines.indexOf("[watch] restarting: the application had finished"));
    expect(beforeRestart.filter((line) => line.startsWith("[watch] finished"))).toHaveLength(1);
  }, 180_000);

  it("runs the application again when it finishes while the edit is being built", async () => {
    const { dir, files, edit } = holding("finish-in-build");
    session = WatchSession.start(dir, cache());
    await session.until("the server to start", () => session!.events("Kernel.Started").length === 1);

    fs.writeFileSync(files.hold, "");
    edit("text: one", "text: two");
    await session.until("the replacement's init to be held", () => fs.existsSync(`${files.hold}.entered`));
    fs.writeFileSync(files.until, "");
    await session.until("the teardown to wait for the edit", () => session!.events("Kernel.Stopping").length === 1);
    fs.rmSync(files.hold);

    await session.untilPrinted("[watch] restarting: the application had finished");
    await session.until("the second kernel to start", () => session!.events("Kernel.Started").length === 2);
    expect(failures()).toEqual([]);
  }, 180_000);
});

describe.skipIf(process.platform === "win32")("telo run --watch and files that do not exist yet", () => {
  const sayReady = (dir: string, imports: string) => `kind: Telo.Application
metadata:
  name: Ready
imports:
  Console: ${moduleSource(dir, "console")}
${imports}targets:
  - !ref main
---
kind: Telo.Sequence
metadata:
  name: main
steps:
  - name: say
    invoke:
      kind: Console.WriteLine
    inputs:
      output: ready
`;

  it("reports a missing entry, goes on watching, and runs once it is created", async () => {
    const dir = path.join(scratch, "missing-entry");
    fs.mkdirSync(dir);
    session = WatchSession.start(dir, cache());
    await session.until("the missing entry to be reported", () => session!.lines.some((line) => line.includes("telo.yaml")));

    session.write(sayReady(dir, ""));
    await session.until("ready to print", () => session!.lines.includes("ready"));
    expect(session.alive()).toBe(true);
  }, 180_000);

  it("watches an imported library from where its directory will be, and loads once it exists", async () => {
    const dir = appDir("late-library", (d) => sayReady(d, "  Words: ./lib\n"));
    session = WatchSession.start(dir, cache());
    await session.until("the failed import to be reported", () => session!.lines.some((line) => line.includes("IMPORT_UNRESOLVED") || line.includes("ERR_IMPORT")));

    fs.mkdirSync(path.join(dir, "lib"));
    fs.writeFileSync(path.join(dir, "lib", "telo.yaml"), "kind: Telo.Library\nmetadata: { name: Words }\n");
    await session.untilPrinted("[watch] restarting: the application was not running");
    await session.until("ready to print", () => session!.lines.includes("ready"));
    expect(session.changes).toBe(1);
  }, 180_000);
});

describe.skipIf(process.platform === "win32")("telo run --watch and files that are deleted, replaced unreadable, or created again", () => {
  /** A one-shot application printing `<file>-<n>`, whose text sits in the file the case names; `n` is the text of that file alone. */
  const printing = (dir: string, file: "entry" | "partial" | "source", n: number): Record<string, string> => {
    const main = (output: string) => `kind: Telo.Sequence
metadata: { name: main }
steps:
  - name: say
    invoke: { kind: ${file === "source" ? "Self.Say" : "Console.WriteLine"} }
    inputs: { output: ${output} }
`;
    const say = `kind: Telo.Definition
metadata: { name: Say }
extends: Telo.Operation
controllers: ["pkg:telo/local/js?path=./ctrl.mjs&local_path=./ctrl.ts#Say"]
schema: { type: object, additionalProperties: false }
inputType: { type: object, required: [output], properties: { output: { type: string } } }
`;
    const head = `kind: Telo.Application
metadata: { name: Printing }
imports:
  Console: ${moduleSource(dir, "console")}
${file === "partial" ? "include: [./part.yaml]\n" : ""}targets:
  - !ref main
`;
    const text = `${file}-${n}`;
    if (file === "entry") return { "telo.yaml": `${head}---\n${main(text)}` };
    if (file === "partial") return { "telo.yaml": head, "part.yaml": main(text) };
    return {
      "telo.yaml": `${head}---\n${say}---\n${main("unused")}`,
      "ctrl.ts": `export const Say = { create: () => ({ invoke: async () => { console.log("${text}"); return {}; } }) };\n`,
    };
  };

  it.each(["entry", "partial", "source"] as const)("runs again on the %s file created after it was deleted", async (file) => {
    const dir = path.join(scratch, `recreated-${file}`);
    fs.mkdirSync(dir);
    for (const [name, text] of Object.entries(printing(dir, file, 1))) fs.writeFileSync(path.join(dir, name), text);
    session = WatchSession.start(dir, cache());
    await session.until("the first run", () => session!.lines.includes(`${file}-1`));

    const name = { entry: "telo.yaml", partial: "part.yaml", source: "ctrl.ts" }[file];
    fs.rmSync(path.join(dir, name));
    await session.until("the deletion to be seen", () => session!.changes === 1);
    fs.writeFileSync(path.join(dir, name), printing(dir, file, 2)[name]!);

    await session.until("the run on the file created again", () => session!.lines.includes(`${file}-2`));
  }, 180_000);

  it.skipIf(process.getuid?.() === 0)("warns once of a file it cannot watch and runs once it can", async () => {
    const dir = path.join(scratch, "unwatchable");
    fs.mkdirSync(dir);
    for (const [name, text] of Object.entries(printing(dir, "partial", 1))) fs.writeFileSync(path.join(dir, name), text);
    session = WatchSession.start(dir, cache());
    await session.until("the first run", () => session!.lines.includes("partial-1"));

    // An atomic save of a file the user cannot read: the new file is the one to watch.
    const saved = path.join(dir, "part.yaml.tmp");
    fs.writeFileSync(saved, printing(dir, "partial", 2)["part.yaml"]!, { mode: 0o000 });
    fs.renameSync(saved, path.join(dir, "part.yaml"));
    await session.until("the warning", () => session!.lines.some((line) => line.startsWith("[watch] cannot watch")));

    fs.chmodSync(path.join(dir, "part.yaml"), 0o644);
    await session.until("the run once the file can be watched", () => session!.lines.includes("partial-2"));

    expect(session.lines.filter((line) => line.startsWith("[watch] cannot watch"))).toHaveLength(1);
    expect(session.alive()).toBe(true);
  }, 180_000);
});

describe.skipIf(process.platform === "win32")("telo run --watch and an edit that ends the application", () => {
  const stack = (hold: string, targets: string) => `kind: Telo.Application
metadata: { name: Ending }
targets:
  - !ref stack
---
kind: Telo.Definition
metadata: { name: Holder }
extends: Telo.Service
controllers: ["pkg:telo/local/js?path=./ctrl.mjs&local_path=./ctrl.ts#Holder"]
schema: { type: object, additionalProperties: false, required: [until], properties: { until: { type: string } } }
---
kind: Self.Holder
metadata: { name: holder }
until: ${hold}
---
kind: Telo.Sequence
metadata: { name: first }
steps:
  - name: say
    value: ready
---
kind: Telo.Target
metadata: { name: stack }
targets: [${targets}]
`;
  const HOLDER = `import * as fs from "node:fs";
export const Holder = {
  create: ({ until }: { until: string }, ctx: any) => ({
    run: () =>
      ctx.effect("hold the application", async () => {
        const release = ctx.acquireHold("holder");
        const timer = setInterval(() => {
          if (fs.existsSync(until)) { clearInterval(timer); release(); }
        }, 20);
        return { result: undefined, inverse: async () => { clearInterval(timer); release(); } };
      }),
  }),
};
`;

  it("answers an accepted edit that ends the application with the finished line, and runs it again on the next save", async () => {
    const dir = appDir("ending", () => "");
    const hold = path.join(scratch, "ending.until");
    fs.writeFileSync(path.join(dir, "ctrl.ts"), HOLDER);
    fs.writeFileSync(path.join(dir, "telo.yaml"), stack(hold, "!ref first, !ref holder"));
    session = WatchSession.start(dir, cache());
    await session.until("the application to start", () => session!.events("Kernel.Started").length === 1);

    fs.writeFileSync(path.join(dir, "telo.yaml"), stack(hold, "!ref first"));
    await session.untilPrinted(/^\[watch\] finished with exit code/);

    const reloaded = session.watchLines.filter((line) => line.startsWith("[watch] reloaded"));
    expect(reloaded).toEqual(["[watch] reloaded Self.Holder/holder, Telo.Target/stack"]);
    expect(session.watchLines.filter((line) => line.startsWith("[watch] finished"))).toHaveLength(1);
    expect(session.events("Kernel.Started")).toHaveLength(1);

    fs.writeFileSync(path.join(dir, "telo.yaml"), stack(hold, "!ref first, !ref holder"));
    await session.until("the application to run again", () => session!.events("Kernel.Started").length === 2);
  }, 180_000);
});

describe.skipIf(process.platform === "win32")("telo run --watch and a boot entry's condition", () => {
  it("builds another kernel when a resource a boot entry's condition reads changes", async () => {
    const port = await freePort();
    const app = (dir: string, lang: string) => `kind: Telo.Application
metadata: { name: Conditioned }
imports:
  Http: ${moduleSource(dir, "http-server")}
targets:
  - { ref: !ref server, when: !cel "resources.gate.lang == 'en'" }
---
kind: Telo.TextTranslations
metadata: { name: gate }
lang: ${lang}
texts: []
---
kind: Http.Server
metadata: { name: server }
listen: { port: ${port} }
mounts: []
`;
    const dir = appDir("condition", (d) => app(d, "en"));
    session = WatchSession.start(dir, cache());
    await session.until("the server to start", () => session!.events("Kernel.Started").length === 1);

    session.write(app(dir, "pl"));
    await session.untilPrinted("[watch] restarting: the application document is in the impact set");
    expect(session.events("Kernel.Reconciled")).toHaveLength(0);
  }, 180_000);
});
