import { Kernel, LocalFileSource } from "@telorun/kernel";
import { promises as fs } from "node:fs";
import { Agent, get, request as httpRequest, type IncomingMessage } from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/**
 * What one request writes: its `http.server.request` record, and beside it only what
 * belongs to it. Each case boots the server through the runtime and reads the console.
 */
const MODULES = fileURLToPath(new URL("../../..", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./__fixtures__/request-records", import.meta.url));

type Json = Record<string, any>;

const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const each of undo.splice(0).reverse()) await each();
});

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

const streamRoute = (path: string, does: string, media: string, encoder: string, items = "text") => `
  - request: { path: /${path}, method: GET }
    handler: { kind: Behaving.Handler, does: ${does}, items: ${items} }
    returns: [{ status: 200, mode: stream, content: { ${media}: { encoder: { kind: ${encoder} } } } }]`;

const ndjson = (path: string, does: string) => streamRoute(path, does, "application/x-ndjson", "Ndjson.Encoder");
const sse = (path: string, does: string) => streamRoute(path, does, "text/event-stream", "Sse.Encoder", "frames");
const octet = (path: string, does: string) =>
  streamRoute(path, does, "application/octet-stream", "Octet.Encoder", "bytes");

const plain = (path: string, does: string, catches?: string) => `
  - request: { path: /${path}, method: GET }
    handler: { kind: Behaving.${catches ? "Refuser" : "Handler"}, does: ${does} }
    returns: [{ status: 200 }]${catches ? `\n    catches: ${catches}` : ""}`;

const bare = (path: string, does: string, returns: string) => `
  - request: { path: /${path}, method: GET }
    handler: { kind: Behaving.Handler, does: ${does} }
    returns: [${returns}]`;

const manifest = (dir: string, port: number) => {
  const from = (module: string) => path.relative(dir, path.join(MODULES, module));
  return `kind: Telo.Application
metadata: { name: Records }
imports:
  Behaving: ${path.relative(dir, FIXTURE)}
  Http: ${from("http-server")}
  Ndjson: ${from("ndjson-codec")}
  Octet: ${from("octet-codec")}
  Sse: ${from("sse-codec")}
  Text: ${from("plain-text-codec")}
variables: { level: { env: LEVEL, type: string, default: info } }
logging:
  level: !cel "variables.level"
  sinks: [{ kind: Telo.ConsoleSink, destination: stdout, encoding: json }]
tracing:
  sinks: [{ sink: { kind: Telo.LogTraceSink, level: info } }]
targets: [!ref server]
---
kind: Http.Server
metadata: { name: server }
listen: { address: 127.0.0.1, port: ${port} }
mounts: [{ path: /, mount: !ref api }]
---
kind: Http.Api
metadata: { name: api }
routes:${[
    ndjson("drop/ndjson", "dropStream"),
    sse("drop/sse", "dropStream"),
    octet("drop/octet", "dropStream"),
    streamRoute("unwritable", "unwritableItem", "text/plain", "Text.Encoder"),
    ndjson("error-part", "errorPart"),
    ndjson("replay/ndjson", "cancelledProducer"),
    sse("replay/sse", "cancelledProducer"),
    octet("replay/octet", "cancelledProducer"),
    ndjson("silent/ndjson", "silentStream"),
    sse("silent/sse", "silentStream"),
    octet("silent/octet", "silentStream"),
    ndjson("flood", "floodStream"),
    ndjson("source/open", "openSource"),
    ndjson("source/pending", "pendingSource"),
    plain("cancelled", "cancelledCall"),
    plain("answer", "answer"),
    bare("large", "large", "{ status: 200, content: { text/plain: { body: !cel \"result\" } } }"),
    bare("nothing", "answer", "{ status: 204 }"),
    plain("crash", "crash"),
    plain("down", "codedFailure"),
    plain("caught", "refusal", "[{ status: 422 }]"),
    plain("forbidden", "refusal", "[{ status: 403 }]"),
    plain("wait/crash", "waitThenCrash"),
    plain("wait/refuse", "waitThenRefuse", "[{ status: 422 }]"),
    plain("wait/collect", "collect"),
  ].join("")}
`;
};

async function serving(env: Record<string, string> = {}, watchGeneration?: string) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "telo-records-")));
  undo.push(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "telo.yaml");
  const port = await freePort();
  await fs.writeFile(file, manifest(dir, port));
  const chunks: string[] = [];
  const stdout = { write: (chunk: string) => void chunks.push(String(chunk)) } as never;
  const kernel = new Kernel({ sources: [new LocalFileSource()], env, stdout, watchGeneration });
  const streamFailed: unknown[] = [];
  kernel.on("*", (event) => {
    if (event.name.endsWith("Http.Api.streamFailed")) streamFailed.push(event.payload);
  });
  let stopped = false;
  /** Ends the server, after which nothing more is written. */
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await kernel.teardown();
  };
  undo.push(stop);
  await kernel.load(file);
  await kernel.boot();
  await kernel.runTargets();

  const records = () =>
    chunks
      .join("")
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Json);
  const found = (matches: (record: Json) => boolean, what: string) =>
    until(() => records().find(matches), what);
  const url = (route: string) => `http://127.0.0.1:${port}/${route}`;
  return {
    stop,
    records,
    streamFailed,
    url,
    /** The completion record of the request to `route`. */
    completion: (route: string) =>
      found(
        (record) => record.event_name === "http.server.request" && record.attributes["http.route"] === `/${route}`,
        `the record of /${route}`,
      ),
    /** Every record of a unit but its span's. */
    of: (id: string) =>
      records().filter((record) => record.attributes?.["telo.unit.id"] === id && record.event_name !== "telo.span"),
    errors: () => records().filter((record) => record.severity >= 17 && record.event_name !== "telo.span"),
    /** The whole body, or as much of it as arrived before the connection was closed. */
    read: (route: string) =>
      new Promise<string>((resolve, reject) => {
        get(url(route), (response) => {
          let body = "";
          response.setEncoding("utf-8").on("data", (chunk) => (body += chunk));
          response.on("close", () => resolve(body));
          response.on("error", () => resolve(body));
        }).on("error", reject);
      }),
    /** Asks for `route`, and leaves once the handler says it is waiting, after the first
     *  chunk of a reply that streams. */
    async leave(route: string, streams: boolean) {
      const before = records().filter((record) => record.msg === "pending").length;
      let response: IncomingMessage | undefined;
      const request = get(url(route), (answer) => {
        response = answer;
        answer.once("data", () => answer.pause());
      });
      request.on("error", () => {});
      await until(
        () => records().filter((record) => record.msg === "pending").length > before && (!streams || response),
        `/${route} to be waiting`,
      );
      request.destroy();
    },
  };
}

async function until<T>(read: () => T | undefined | false, what: string): Promise<T> {
  for (let attempt = 0; attempt < 500; attempt++) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const idOf = (record: Json): string => record.attributes["telo.unit.id"];

/** A completion record without what differs from run to run. */
function ending({ severity, msg, attributes, err }: Json) {
  const { "telo.unit.id": _id, "telo.unit.duration": _duration, "http.request.method": _method, ...rest } = attributes;
  return { severity, msg, attributes: rest, ...(err === undefined ? {} : { err: err.type }) };
}

const INFO = 9;
const ERROR = 17;

describe("a streamed reply that fails", { timeout: 120_000 }, () => {
  it("is an error though its encoder ends it cleanly, under the id of the encoder's line", async () => {
    const app = await serving();
    const [lines, events] = await Promise.all([app.read("drop/ndjson"), app.read("drop/sse")]);
    expect(lines).toContain('"type":"error"');
    expect(events).toContain("event: error");
    const ids: string[] = [];
    for (const route of ["drop/ndjson", "drop/sse"]) {
      const record = await app.completion(route);
      expect(ending(record)).toEqual({
        severity: ERROR,
        msg: "Request completed",
        attributes: {
          "http.route": `/${route}`,
          "http.response.status_code": 200,
          "error.type": "ECONNRESET",
          "telo.unit.outcome": "failed",
        },
        err: "ECONNRESET",
      });
      // The handler's line, the encoder's and the record.
      expect(app.of(idOf(record)).map((each) => each.resource.kind)).toHaveLength(3);
      expect(app.of(idOf(record)).filter((each) => each.severity === ERROR)).toHaveLength(2);
      ids.push(idOf(record));
    }
    expect(ids[0]).not.toBe(ids[1]);
    expect(app.streamFailed).toHaveLength(2);
  });

  it("is one error record of an aborted request where the encoder passes the failure on", async () => {
    const app = await serving();
    for (const [route, type] of [
      ["drop/octet", "ECONNRESET"],
      ["unwritable", "ERR_INVALID_INPUT"],
    ] as const) {
      await app.read(route);
      const record = await app.completion(route);
      expect(record).toMatchObject({
        severity: ERROR,
        msg: "Request aborted",
        attributes: { "error.type": type },
        err: { type },
      });
      expect(record.attributes["telo.cancellation.reason"]).toBeUndefined();
      expect(app.of(idOf(record)).filter((each) => each.severity === ERROR)).toHaveLength(1);
    }
  });

  it("is not one for an error delivered as a value", async () => {
    const app = await serving();
    await app.read("error-part");
    expect(await app.completion("error-part")).toMatchObject({
      severity: INFO,
      attributes: { "telo.unit.outcome": "ok" },
    });
    expect(app.errors()).toEqual([]);
  });

  it("is cancelled at info when its producer was cancelled under a live request", async () => {
    const app = await serving();
    for (const route of ["replay/ndjson", "replay/sse", "replay/octet"]) {
      await app.read(route);
      const record = await app.completion(route);
      expect(record).toMatchObject({
        severity: INFO,
        attributes: { "telo.unit.outcome": "cancelled" },
        err: { type: "ERR_INVOKE_CANCELLED" },
      });
      expect(record.attributes["telo.cancellation.reason"]).toBeUndefined();
      // The encoders that end such a stream cleanly say so.
      expect(app.of(idOf(record)).filter((each) => each.severity === ERROR)).toHaveLength(
        route === "replay/octet" ? 0 : 1,
      );
    }
  });
});

describe("a client that leaves", { timeout: 120_000 }, () => {
  it("leaves one info record of a healthy stream, pulled or idle, and no error line", async () => {
    const app = await serving();
    for (const route of ["silent/octet", "silent/ndjson", "silent/sse", "flood"]) {
      await app.leave(route, true);
      const record = await app.completion(route);
      expect(ending(record)).toEqual({
        severity: INFO,
        msg: "Request aborted",
        attributes: {
          "http.route": `/${route}`,
          "http.response.status_code": 200,
          "telo.cancellation.reason": "client-disconnect",
          "telo.unit.outcome": "cancelled",
        },
      });
    }
    await app.stop();
    expect(app.errors()).toEqual([]);
    expect(app.streamFailed).toEqual([]);
  });

  it("gets a line of its own only for a failure nothing claimed, raised after the record", async () => {
    const app = await serving();
    for (const route of ["wait/crash", "wait/refuse", "wait/collect"]) {
      await app.leave(route, false);
      await app.completion(route);
    }
    await app.stop();
    const crashed = await app.completion("wait/crash");
    expect(ending(crashed)).toEqual({
      severity: INFO,
      msg: "Request aborted",
      attributes: {
        "http.route": "/wait/crash",
        "order.id": "ord_881",
        "telo.cancellation.reason": "client-disconnect",
        "telo.unit.outcome": "cancelled",
      },
    });
    expect(app.errors()).toMatchObject([
      {
        msg: "Request failed after its response closed",
        event_name: "http.server.request.failed_after_close",
        attributes: { "error.type": "TypeError", "telo.unit.id": idOf(crashed) },
        err: { type: "ERR_EXECUTION_FAILED", cause: { type: "TypeError" } },
      },
    ]);
    const span = app.records().find((each) => each.event_name === "telo.span" && each.msg === "GET /wait/crash")!;
    expect(span.span_id).toBe(idOf(crashed));
  });
});

describe("how a response ended", { timeout: 120_000 }, () => {
  // Windows takes a single write whole, however large, so a buffered body may have gone out
  // before its client drops.
  it.skipIf(process.platform === "win32")("is cancelled when its client drops with a buffered body still going out", async () => {
    const app = await serving();
    const request = get(app.url("large"), (answer) => {
      answer.once("data", () => request.destroy());
    });
    request.on("error", () => {});
    expect(ending(await app.completion("large"))).toEqual({
      severity: INFO,
      msg: "Request aborted",
      attributes: {
        "http.route": "/large",
        "http.response.status_code": 200,
        "telo.cancellation.reason": "client-disconnect",
        "telo.unit.outcome": "cancelled",
      },
    });
  });

  it("is ok for every response that completed: streamed, HEAD, 204 and on a kept connection", async () => {
    const app = await serving();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    undo.push(() => agent.destroy());
    const ask = (route: string, method = "GET") =>
      new Promise<void>((resolve, reject) => {
        httpRequest(app.url(route), { agent, method }, (answer) => {
          answer.resume().on("end", resolve);
        })
          .on("error", reject)
          .end();
      });
    await ask("answer");
    await ask("answer", "HEAD");
    await ask("nothing");
    await ask("error-part");
    await ask("large");
    await app.stop();
    const records = app.records().filter((record) => record.event_name === "http.server.request");
    expect(records.map((record) => [record.attributes["http.route"], record.msg, record.attributes["telo.unit.outcome"]])).toEqual(
      ["/answer", "/answer", "/nothing", "/error-part", "/large"].map((route) => [route, "Request completed", "ok"]),
    );
  });

  it("is ok for a HEAD of a stream, whose source is closed, open or still at its first pull", async () => {
    const app = await serving();
    const routes = ["source/open", "source/pending", "flood"];
    for (const route of routes) {
      expect((await fetch(app.url(route), { method: "HEAD" })).status).toBe(200);
      const record = await app.completion(route);
      expect([record.msg, record.attributes["telo.unit.outcome"]]).toEqual(["Request completed", "ok"]);
    }
    // Each source names its request on the line it writes as it closes.
    for (const route of ["source/open", "source/pending"]) {
      const id = idOf(await app.completion(route));
      await until(() => app.of(id).find((record) => record.msg === "source closed"), `/${route}'s source closed`);
    }
    await app.stop();
    expect(app.errors()).toEqual([]);
  });

  it("is what was sent, once, with a second `onSend` hook on the server", async () => {
    // A watch generation adds one, which keeps a reply from being sent at once.
    const app = await serving({}, "1");
    const expected = [
      { route: "answer", status: 200, outcome: "ok" },
      { route: "caught", status: 422, outcome: "rejected" },
      { route: "cancelled", status: 499, outcome: "cancelled" },
    ];
    for (const { route, status, outcome } of expected) {
      expect((await fetch(app.url(route))).status).toBe(status);
      const record = await app.completion(route);
      expect(record.attributes).toMatchObject({ "http.response.status_code": status, "telo.unit.outcome": outcome });
    }
    await app.stop();
    expect(app.errors()).toEqual([]);
  });
});

describe("a handler's error", { timeout: 120_000 }, () => {
  it("is printed once, on the request's record", async () => {
    const app = await serving();
    const expected = [
      { route: "crash", status: 500, severity: ERROR, outcome: "failed", type: "TypeError" },
      { route: "down", status: 500, severity: ERROR, outcome: "rejected", type: "ERR_SUPPLIER_DOWN" },
      { route: "caught", status: 422, severity: INFO, outcome: "rejected", type: "ERR_ORDER_REFUSED" },
      { route: "forbidden", status: 403, severity: INFO, outcome: "rejected", type: "ERR_ORDER_REFUSED" },
    ];
    for (const { route, status, severity, outcome, type } of expected) {
      expect((await fetch(app.url(route))).status).toBe(status);
      const record = await app.completion(route);
      expect(record).toMatchObject({
        severity,
        attributes: { "http.response.status_code": status, "telo.unit.outcome": outcome, "error.type": type },
      });
      expect(record.err).toBeDefined();
      expect(app.of(idOf(record))).toHaveLength(1);
    }
    await app.stop();
    expect(app.errors()).toHaveLength(2);
  });

  it("is all a server quieted at the root writes", async () => {
    const app = await serving({ LEVEL: "warn" });
    expect((await fetch(app.url("answer"))).status).toBe(200);
    expect((await fetch(app.url("crash"))).status).toBe(500);
    await app.completion("crash");
    await app.stop();
    expect(app.records().map((record) => record.event_name)).toEqual(["http.server.request"]);
  });
});
