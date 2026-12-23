import { singleLanguageTranslations } from "./single-language-translations.js";
import {
  NOOP_LOGGER,
  createCancellationSource,
  ManualClock,
  type CancellationSource,
  type ClaimedListener,
  type HandedConnection,
  type InvokeContext,
} from "@telorun/sdk";
import type { FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import net, { type AddressInfo, type Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { fastifyReplySink } from "../src/fastify-reply-sink.js";
import { create as createServer } from "../src/http-server-controller.js";
import { create as createStatic } from "../src/http-static-controller.js";

const TAG = (generation: string) =>
  `<script src="/_telo/live-reload/client.js" data-generation="${generation}" async></script>`;
const STATIC_ROOT = fileURLToPath(new URL("../../tests/__fixtures__/static-site", import.meta.url));
const PAGE = "<html><body>page</body></html>";

const DOCUMENT = { "sec-fetch-dest": "document" };
const generationListeners = new Set<(generation: string) => void>();
const inverses: Array<() => unknown> = [];
afterEach(async () => {
  for (const inverse of inverses.splice(0).reverse()) await inverse();
});

/** A handler held mid-request: `entered` says it is running, `release` lets it answer. */
function hold() {
  let release!: () => void;
  let entered!: () => void;
  return {
    entered: new Promise<void>((resolve) => (entered = resolve)),
    released: new Promise<void>((resolve) => (release = resolve)),
    enter: () => entered(),
    release: () => release(),
  };
}
let held = hold();

/** Routes standing where the application could answer: the reserved paths, pages of each shape, data. */
const application = {
  register(scope: FastifyInstance) {
    scope.get("/_telo/live-reload/events", (_request, reply) => reply.send("the application's own events"));
    scope.get("/_telo/live-reload/client.js", (_request, reply) => reply.send("the application's own script"));
    scope.get("/page", (_request, reply) => reply.type("text/html; charset=utf-8").send(PAGE));
    scope.get("/etag", (_request, reply) =>
      reply.type("text/html").header("ETag", '"v1"').header("Last-Modified", "Mon, 01 Jan 2024 00:00:00 GMT").send(PAGE),
    );
    scope.get("/stream", (_request, reply) => reply.type("text/html").send(Readable.from([PAGE.slice(0, 5), PAGE.slice(5)])));
    scope.get("/encoded", (_request, reply) => reply.type("text/html").header("Content-Encoding", "identity").send(PAGE));
    scope.get("/partial", (_request, reply) => reply.code(206).type("text/html").send(PAGE));
    scope.get("/sink-304", async (_request, reply) => {
      const sink = fastifyReplySink(reply);
      sink.setStatus(304);
      sink.setHeader("content-type", "text/html");
      await sink.stream(Readable.from([PAGE]));
    });
    scope.get("/slow", async (_request, reply) => {
      held.enter();
      await held.released;
      return reply.type("text/html").send(PAGE);
    });
    scope.get("/slow-stream", async (_request, reply) => {
      held.enter();
      await held.released;
      return reply.type("text/html").send(Readable.from([PAGE.slice(0, 5), PAGE.slice(5)]));
    });
    scope.get("/json", (_request, reply) => reply.send({ page: true }));
  },
};

function handed(socket: Socket): HandedConnection {
  return {
    peer: `${socket.remoteAddress}:${socket.remotePort}`,
    inbound: socket,
    write: (chunk) => new Promise<void>((resolve, reject) => socket.write(chunk, (error) => (error ? reject(error) : resolve()))),
    close: async (error) => {
      if (error) socket.destroy();
      else await new Promise<void>((resolve) => socket.end(resolve));
    },
  };
}

/** A loopback socket the test keeps bound and supplies through `claimListener`,
 *  so no other process can take its port between choosing and serving it. */
async function heldSocket() {
  let accept: ((connection: HandedConnection) => void) | undefined;
  const waiting: Socket[] = [];
  const held = net.createServer((socket) => (accept ? accept(handed(socket)) : waiting.push(socket)));
  await new Promise<void>((resolve) => held.listen(0, "127.0.0.1", resolve));
  inverses.push(() => new Promise<void>((resolve) => held.close(() => resolve())));
  const { port } = held.address() as AddressInfo;
  const claimListener = async (claimed: number, accepting: (connection: HandedConnection) => void): Promise<ClaimedListener | null> => {
    if (claimed !== port) return null;
    accept = accepting;
    for (const socket of waiting.splice(0)) accepting(handed(socket));
    return { address: "127.0.0.1", suppliedBy: "host", release: async () => void (accept = undefined) };
  };
  return { port, claimListener };
}

async function start(watchGeneration: string | undefined, moveBeforeRun?: string): Promise<string> {
  const chain = (steps: Array<() => Promise<any>>): any => ({
    effect: (_reason: string, body: () => Promise<any>) => chain([...steps, body]),
    perform: async () => {
      for (const step of steps) {
        const outcome = await step();
        if (outcome.inverse) inverses.push(outcome.inverse);
      }
    },
  });
  const held = await heldSocket();
  const port = held.port;
  const ctx = {
    watchGeneration,
    translations: singleLanguageTranslations,
    resolveTimeZone: () => "UTC",
    log: NOOP_LOGGER,
    onWatchGenerationChanged: (listener: (generation: string) => void) => {
      generationListeners.add(listener);
      return () => generationListeners.delete(listener);
    },
    effect: (_reason: string, body: () => Promise<any>) => chain([body]),
    acquireHold: () => () => {},
    claimListener: held.claimListener,
    emitEvent: async () => {},
    setStatus: async () => {},
    readPlainEncoded: (value: unknown) => value,
    createCancellationSource: () => createCancellationSource(new ManualClock(0)),
    rootContext: (opts?: { cancellation?: CancellationSource }) => opts!.cancellation!.context,
    openSpan: async (base: InvokeContext) => ({ context: base, settle: async () => {} }),
  } as never;
  const site = await createStatic({ kind: "Http.Static", metadata: { name: "site" }, root: STATIC_ROOT } as never, ctx);
  const server = await createServer(
    {
      kind: "Http.Server",
      metadata: { name: "web", module: "test" },
      listen: { address: "127.0.0.1", port },
      mounts: [
        { path: "/site", mount: site },
        { path: "/", mount: application },
      ],
    } as never,
    ctx,
  );
  await (server!.init!(ctx) as any).perform();
  // A cycle that completed between building the server and running it.
  if (moveBeforeRun !== undefined) (ctx as { watchGeneration?: string }).watchGeneration = moveBeforeRun;
  await (server!.run!(ctx) as any).perform();
  return `http://127.0.0.1:${port}`;
}

describe("page live reload under a watch generation", () => {
  it("answers the event stream before any mount: a hello naming the generation, uncacheable, ended when the server stops", async () => {
    const origin = await start("g1");
    const response = await fetch(`${origin}/_telo/live-reload/events`);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('event: hello\ndata: {"generation":"g1"}\n\n');
    for (const inverse of inverses.splice(0).reverse()) await inverse();
    expect(await reader.read()).toMatchObject({ done: true });
  }, 10_000);

  it("a generation change writes a hello on the open stream and tags later pages with it, until the server stops", async () => {
    const origin = await start("g1");
    const reader = (await fetch(`${origin}/_telo/live-reload/events`)).body!.getReader();
    await reader.read();
    for (const listener of generationListeners) listener("g2");
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('event: hello\ndata: {"generation":"g2"}\n\n');
    expect(await (await fetch(`${origin}/page`, { headers: DOCUMENT })).text()).toBe(PAGE + TAG("g2"));
    for (const inverse of inverses.splice(0).reverse()) await inverse();
    expect(generationListeners.size).toBe(0);
  }, 10_000);

  it("announces the generation a cycle moved to between building the server and subscribing", async () => {
    const origin = await start("g1", "g2");
    const reader = (await fetch(`${origin}/_telo/live-reload/events`)).body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('event: hello\ndata: {"generation":"g2"}\n\n');
    expect(await (await fetch(`${origin}/page`, { headers: DOCUMENT })).text()).toBe(PAGE + TAG("g2"));
  }, 10_000);

  it.each(["/slow", "/slow-stream"])("%s: a page rendered across a generation change carries the generation its request met", async (path) => {
    held = hold();
    const origin = await start("g1");
    const pending = fetch(`${origin}${path}`, { headers: DOCUMENT });
    await held.entered;
    for (const listener of generationListeners) listener("generation-two");
    held.release();
    const response = await pending;
    const body = await response.text();
    expect(body).toBe(PAGE + TAG("g1"));
    if (path === "/slow") expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(body)));
    expect(await (await fetch(`${origin}/page`, { headers: DOCUMENT })).text()).toBe(PAGE + TAG("generation-two"));
  }, 10_000);

  it("serves the client script uncacheable, ahead of an application route at the same path", async () => {
    const origin = await start("g1");
    const response = await fetch(`${origin}/_telo/live-reload/client.js`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toContain("javascript");
    const script = await response.text();
    expect(script).toContain("telo:live-reload");
    expect(script).not.toContain("application's own");
  });

  it.each([
    ["a document navigation", { "sec-fetch-dest": "document" }, true],
    ["an iframe", { "sec-fetch-dest": "iframe" }, true],
    ["a fetch() of HTML", { "sec-fetch-dest": "empty", accept: "text/html" }, false],
    ["no Sec-Fetch-Dest, Accept naming HTML", { accept: "text/html,application/xhtml+xml" }, true],
    ["no Sec-Fetch-Dest, Accept of anything", { accept: "*/*" }, false],
    ["no hint at all", {}, false],
  ])("%s: tag appended is %s", async (_name, headers, injected) => {
    const origin = await start("g1");
    const response = await fetch(`${origin}/page`, { headers });
    const body = await response.text();
    expect(body).toBe(injected ? PAGE + TAG("g1") : PAGE);
    expect(response.headers.get("cache-control") === "no-store").toBe(injected);
    expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(body)));
  });

  it("leaves a response that is not HTML, or is encoded, byte-identical", async () => {
    const origin = await start("g1");
    expect(await (await fetch(`${origin}/json`, { headers: DOCUMENT })).text()).toBe('{"page":true}');
    expect(await (await fetch(`${origin}/encoded`, { headers: DOCUMENT })).text()).toBe(PAGE);
  });

  it("tags neither a partial response nor a streamed 304", async () => {
    const origin = await start("g1");
    expect(await (await fetch(`${origin}/partial`, { headers: DOCUMENT })).text()).toBe(PAGE);
    const notModified = await fetch(`${origin}/sink-304`, { headers: DOCUMENT });
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe("");
  });

  it("a cancelled telo:live-reload event adopts the generation, so the same hello later does not dispatch again", async () => {
    const origin = await start("g1");
    const script = await (await fetch(`${origin}/_telo/live-reload/client.js`)).text();
    const dispatched: string[] = [];
    const hello: Array<(event: { data: string }) => void> = [];
    class FakeSource {
      constructor() {}
      addEventListener(_name: string, listener: (event: { data: string }) => void) {
        hello.push(listener);
      }
      close() {}
    }
    const location = { reload: () => dispatched.push("reload") };
    const window = {
      dispatchEvent: (event: { detail: { generation: string } }) => {
        dispatched.push(event.detail.generation);
        return false;
      },
    };
    new Function("document", "window", "location", "EventSource", "CustomEvent", "setTimeout", "Date", script)(
      { currentScript: { getAttribute: () => "g1" } },
      window,
      location,
      FakeSource,
      class {
        detail: unknown;
        constructor(_type: string, init: { detail: unknown }) {
          this.detail = init.detail;
        }
      },
      () => {},
      Date,
    );
    const say = (generation: string) => hello[0]({ data: JSON.stringify({ generation }) });
    say("g1");
    say("g2");
    say("g2");
    expect(dispatched).toEqual(["g2"]);
  });

  it("drops validators from an injected response, and appends the tag to a streamed and a file body", async () => {
    const origin = await start("g1");
    const tagged = await fetch(`${origin}/etag`, { headers: DOCUMENT });
    expect(tagged.headers.get("etag")).toBeNull();
    expect(tagged.headers.get("last-modified")).toBeNull();
    expect(await tagged.text()).toBe(PAGE + TAG("g1"));

    expect(await (await fetch(`${origin}/stream`, { headers: DOCUMENT })).text()).toBe(PAGE + TAG("g1"));

    const plain = await fetch(`${origin}/site/`);
    expect(plain.headers.get("etag")).not.toBeNull();
    const file = await fetch(`${origin}/site/`, { headers: DOCUMENT });
    const body = await file.text();
    expect(body.endsWith(TAG("g1"))).toBe(true);
    expect(file.headers.get("etag")).toBeNull();
    expect(file.headers.get("cache-control")).toBe("no-store");
    expect(file.headers.get("content-length")).toBe(String(Buffer.byteLength(body)));
  });
});

describe("outside a watch generation", () => {
  it("leaves both paths to the application and every page untagged", async () => {
    const origin = await start(undefined);
    expect(await (await fetch(`${origin}/_telo/live-reload/events`)).text()).toBe("the application's own events");
    expect(await (await fetch(`${origin}/_telo/live-reload/client.js`)).text()).toBe("the application's own script");
    expect(await (await fetch(`${origin}/page`, { headers: DOCUMENT })).text()).toBe(PAGE);
    expect(await (await fetch(`${origin}/stream`, { headers: DOCUMENT })).text()).toBe(PAGE);
  });
});
