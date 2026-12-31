import { Kernel, LocalFileSource } from "@telorun/kernel";
import { ManualClock } from "@telorun/sdk";
import net, { type AddressInfo } from "node:net";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Every JSON-RPC request is one unit of work. Over stdio it writes one
 * `mcp.server.operation` record; over HTTP it is reported on the request that carried it,
 * whose `http.server.request` record says the same, by one classification of what is a
 * refusal and what is a crash.
 */
const APP = fileURLToPath(
  new URL("../../tests/__fixtures__/request-records/app/telo.yaml", import.meta.url),
);

type Json = Record<string, any>;

const chunks = { stdout: [] as string[], stderr: [] as string[] };
const stdin = new PassThrough();
let kernel: Kernel;
let port: number;

/** A stream keeping what is written to it. */
const sink = (into: string[]) =>
  new Writable({
    write(chunk, _encoding, callback) {
      into.push(String(chunk));
      callback();
    },
  });

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

beforeAll(async () => {
  port = await freePort();
  kernel = new Kernel({
    sources: [new LocalFileSource()],
    env: { PORT: String(port) },
    stdin,
    stdout: sink(chunks.stdout),
    stderr: sink(chunks.stderr),
  });
  await kernel.load(APP);
  await kernel.boot();
  await kernel.runTargets();
}, 120_000);

afterAll(async () => {
  await kernel.teardown();
});

const lines = (from: string[]) =>
  from
    .join("")
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Json);

async function until<T>(read: () => T | undefined | false, what: string): Promise<T> {
  for (let attempt = 0; attempt < 500; attempt++) {
    const value = read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const call = (id: number, name: string) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: {} },
});

const REQUESTS = [
  call(2, "look_up_stock"),
  call(3, "crash"),
  call(4, "unmatched"),
  call(5, "matched"),
  call(6, "nope"),
  { jsonrpc: "2.0", id: 7, method: "stock/forget" },
];

/** A record as these cases read it. */
const row = ({ level, attributes, err }: Json) => [
  attributes["mcp.method.name"] ?? "-",
  attributes["gen_ai.tool.name"] ?? "-",
  level,
  attributes["telo.unit.outcome"],
  attributes["error.type"] ?? "-",
  err?.type ?? "-",
];

const records = (eventName: string) => lines(chunks.stderr).filter((each) => each.event_name === eventName);

const post = async (path: string, body: unknown) => {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify(body),
  });
  await response.text();
};

describe("an Mcp.StdioServer request", () => {
  it("writes one record each, by how it was answered", async () => {
    const send = (message: unknown) => stdin.write(`${JSON.stringify(message)}\n`);
    const answered = (id: number) =>
      until(() => lines(chunks.stdout).find((each) => each.id === id), `the answer to ${id}`);
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    });
    await answered(1);
    for (const request of REQUESTS) {
      send(request);
      await answered(request.id);
    }
    // A cancelled request is answered nothing: the ping after it says it was read.
    send(call(8, "wait"));
    send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 8 } });
    send({ jsonrpc: "2.0", id: 9, method: "ping" });
    await answered(9);

    expect(records("mcp.server.operation").map(row)).toEqual([
      ["initialize", "-", "DEBUG", "ok", "-", "-"],
      ["tools/call", "look_up_stock", "INFO", "rejected", "tool_error", "-"],
      ["tools/call", "crash", "ERROR", "failed", "TypeError", "ERR_EXECUTION_FAILED"],
      ["tools/call", "unmatched", "ERROR", "rejected", "ERR_WAREHOUSE_DOWN", "ERR_WAREHOUSE_DOWN"],
      ["tools/call", "matched", "INFO", "rejected", "ERR_UNKNOWN_SKU", "ERR_UNKNOWN_SKU"],
      ["tools/call", "-", "INFO", "rejected", "ERR_MCP_UNKNOWN_TOOL", "ERR_MCP_UNKNOWN_TOOL"],
      ["-", "-", "INFO", "rejected", "-32601", "-32601"],
      ["tools/call", "wait", "DEBUG", "cancelled", "-", "-"],
      ["ping", "-", "DEBUG", "ok", "-", "-"],
    ]);

    // Each request is a root span named by its unit's id, with the tool's dispatch beneath it.
    const unit = records("mcp.server.operation")[1]!.attributes["telo.unit.id"];
    const spans = records("telo.span");
    expect(spans.find((span) => span.span_id === unit)?.attributes).not.toHaveProperty(["telo.span.parent_span_id"]);
    expect(spans.some((span) => span.attributes["telo.span.parent_span_id"] === unit)).toBe(true);
  });
});

describe("an Mcp.StdioServer request id reused while in flight", () => {
  it("ends the earlier request's record as cancelled, and answers only the newer one", async () => {
    const send = (message: unknown) => stdin.write(`${JSON.stringify(message)}\n`);
    const answers = (id: number) => lines(chunks.stdout).filter((each) => each.id === id);
    const before = records("mcp.server.operation").length;
    const added = () => records("mcp.server.operation").slice(before);
    send(call(20, "wait"));
    send(call(20, "wait"));
    // The newer call is still running once a later one is answered: nothing the earlier
    // one did has ended it.
    send({ jsonrpc: "2.0", id: 21, method: "ping" });
    await until(() => answers(21)[0], "the answer to 21");
    expect(added().map((record) => record.attributes["telo.unit.outcome"])).toEqual(["cancelled", "ok"]);
    send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 20 } });
    await until(() => added().length === 3, "the newer call's record");
    expect(added().map(row)).toEqual([
      ["tools/call", "wait", "DEBUG", "cancelled", "-", "-"],
      ["ping", "-", "DEBUG", "ok", "-", "-"],
      ["tools/call", "wait", "DEBUG", "cancelled", "-", "-"],
    ]);
    expect(answers(20)).toEqual([]);
  });
});

describe("an Mcp.StdioServer request whose handler fails after its id was reused", () => {
  it("leaves the failure off the newer request's record", async () => {
    const send = (message: unknown) => stdin.write(`${JSON.stringify(message)}\n`);
    const before = records("mcp.server.operation").length;
    send(call(30, "abandon"));
    send(call(30, "outlast"));
    const found = await until(() => {
      const added = records("mcp.server.operation").slice(before);
      return added.length === 2 && added;
    }, "both records");
    expect(found.map(row)).toEqual([
      ["tools/call", "abandon", "DEBUG", "cancelled", "-", "-"],
      ["tools/call", "outlast", "DEBUG", "ok", "-", "-"],
    ]);
  });
});

/** An application serving nothing but stdio, whose tool `wait` answers only when cancelled. */
async function stdioOnly({ env = {}, stdout = sink([]), clock = new ManualClock(0) }: {
  env?: Record<string, string>;
  stdout?: Writable;
  clock?: ManualClock;
}) {
  const stderr: string[] = [];
  const input = new PassThrough();
  const app = new Kernel({
    sources: [new LocalFileSource()],
    env,
    stdin: input,
    stdout,
    stderr: sink(stderr),
    clock,
  });
  await app.load(fileURLToPath(new URL("../../tests/__fixtures__/stdio-only/telo.yaml", import.meta.url)));
  await app.boot();
  await app.runTargets();
  return {
    app,
    clock,
    input,
    send: (message: unknown) => input.write(`${JSON.stringify(message)}\n`),
    spans: () => lines(stderr).filter((each) => each.event_name === "telo.span").map((each) => each.msg),
    ended: () =>
      lines(stderr)
        .filter((each) => each.event_name === "mcp.server.operation")
        .map(({ level, attributes }) => [
          attributes["gen_ai.tool.name"] ?? attributes["mcp.method.name"],
          level,
          attributes["telo.unit.outcome"],
          attributes["telo.cancellation.reason"] ?? "-",
        ]),
  };
}

describe("an Mcp.StdioServer request with id 0", () => {
  it("is answered nothing once its client cancelled it", async () => {
    const stdout: string[] = [];
    const { app, input, send, ended } = await stdioOnly({ stdout: sink(stdout) });
    send(call(0, "wait"));
    send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 0 } });
    send({ jsonrpc: "2.0", id: 1, method: "ping" });
    input.end();
    await app.waitForIdle();
    await app.teardown();
    expect(lines(stdout).map((each) => each.id)).toEqual([1]);
    expect(ended()).toEqual([
      ["wait", "DEBUG", "cancelled", "mcp request cancelled"],
      ["ping", "DEBUG", "ok", "-"],
    ]);
  });
});

describe("an Mcp.StdioServer whose connection closes", () => {
  it("cuts what is unanswered a second after its input ended, and lets the application end", async () => {
    const { app, clock, input, send, ended } = await stdioOnly({});
    const armed = clock.timerCount();
    send(call(1, "wait"));
    input.end();
    await until(() => clock.timerCount() > armed, "the drain to start");
    clock.advance(999);
    expect(ended()).toEqual([]);
    clock.advance(1);
    await app.waitForIdle();
    expect(ended()).toEqual([["wait", "INFO", "cancelled", "client-disconnect"]]);
    await app.teardown();
  });

  it("cuts them at once when nobody reads its output any more", async () => {
    const stdout = new Writable({
      write: (_chunk, _encoding, callback) => callback(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })),
    });
    const { app, send, ended } = await stdioOnly({ stdout });
    send(call(1, "wait"));
    send({ jsonrpc: "2.0", id: 2, method: "ping" });
    await app.waitForIdle();
    expect(ended()).toEqual([
      ["ping", "DEBUG", "ok", "-"],
      ["wait", "INFO", "cancelled", "client-disconnect"],
    ]);
    await app.teardown();
  });

  it("closes at once when stopped while its ended input is being waited out", async () => {
    const { app, clock, input, send, ended } = await stdioOnly({});
    const armed = clock.timerCount();
    send(call(1, "wait"));
    input.end();
    await until(() => clock.timerCount() > armed, "the drain to start");
    await app.teardown();
    expect(ended()).toEqual([["wait", "INFO", "cancelled", "client-disconnect"]]);
  });

  it("lets the application end when its input closes without ending", async () => {
    const { app, input } = await stdioOnly({});
    input.destroy();
    await app.waitForIdle();
    await app.teardown();
  });

  it("ends a request still being opened as the server stops, without serving it", async () => {
    const { app, input, send, ended, spans } = await stdioOnly({ env: { TRACED: "true" } });
    let open!: () => void;
    const held = new Promise<void>((resolve) => (open = resolve));
    const opening = new Promise<void>((resolve) =>
      app.on("stdio.Requesting", () => {
        resolve();
        return held;
      }),
    );
    send(call(1, "wait"));
    await opening;
    const stopped = app.teardown();
    await until(() => input.listenerCount("data") === 0, "the connection to be closing");
    open();
    await stopped;
    expect(ended()).toEqual([["wait", "DEBUG", "cancelled", "mcp transport closed"]]);
    expect(spans().filter((name) => name.startsWith("invoke"))).toEqual([]);
  });
});

describe("an Mcp.HttpEndpoint request", () => {
  /** The records of `route` once there are `count`. */
  const served = (route: string, count: number) =>
    until(() => {
      const found = records("http.server.request").filter((each) => each.attributes["http.route"] === route);
      return found.length >= count && found;
    }, `${count} requests on ${route}`);

  it("says the same on the request's record, and names nothing for a batch", async () => {
    for (const request of REQUESTS) await post("/mcp", request);
    await post("/mcp", [call(1, "look_up_stock"), { jsonrpc: "2.0", id: 2, method: "ping" }]);

    const found = await served("/mcp", 7);
    expect(found.map((each) => each.attributes["http.response.status_code"])).toEqual(Array(7).fill(200));
    expect(found.map(row)).toEqual([
      ["tools/call", "look_up_stock", "INFO", "rejected", "tool_error", "tool_error"],
      ["tools/call", "crash", "ERROR", "failed", "TypeError", "ERR_EXECUTION_FAILED"],
      ["tools/call", "unmatched", "ERROR", "rejected", "ERR_WAREHOUSE_DOWN", "ERR_WAREHOUSE_DOWN"],
      ["tools/call", "matched", "INFO", "rejected", "ERR_UNKNOWN_SKU", "ERR_UNKNOWN_SKU"],
      ["tools/call", "-", "INFO", "rejected", "ERR_MCP_UNKNOWN_TOOL", "ERR_MCP_UNKNOWN_TOOL"],
      ["-", "-", "INFO", "rejected", "-32601", "-32601"],
      ["-", "-", "INFO", "rejected", "tool_error", "tool_error"],
    ]);
  });

  it("records what the SDK's transport refuses on its own as rejected", async () => {
    const before = (await served("/mcp", 1)).length;
    const refused = async (headers: Record<string, string>, body: unknown) => {
      const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
        body: JSON.stringify(body),
      });
      await response.text();
      return response.status;
    };
    expect(await refused({ accept: "application/json" }, call(1, "look_up_stock"))).toBe(406);
    expect(await refused({ "mcp-protocol-version": "1999-01-01" }, call(2, "look_up_stock"))).toBe(400);
    expect(await refused({}, { not: "a message" })).toBe(400);

    const found = (await served("/mcp", before + 3)).slice(before);
    expect(found.map(row)).toEqual([
      ["tools/call", "look_up_stock", "INFO", "rejected", "406", "406"],
      ["tools/call", "look_up_stock", "INFO", "rejected", "400", "400"],
      ["-", "-", "INFO", "rejected", "400", "400"],
    ]);
  });

  it("still records a crash under a mount quieted to warn", async () => {
    await post("/quiet", call(1, "look_up_stock"));
    await post("/quiet", call(2, "crash"));
    expect((await served("/quiet", 1)).map(row)).toEqual([
      ["tools/call", "crash", "ERROR", "failed", "TypeError", "ERR_EXECUTION_FAILED"],
    ]);
  });

  it("reports a tool that crashes after its client left, after the request's record", async () => {
    const waiting = () => lines(chunks.stderr).filter((each) => each.msg === "waiting to be cancelled").length;
    const before = waiting();
    const client = new AbortController();
    const response = fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify(call(1, "abandon")),
      signal: client.signal,
    }).then((answer) => answer.text());
    response.catch(() => {});
    await until(() => waiting() > before, "the tool to be waiting");
    client.abort();
    const late = await until(() => records("http.server.request.failed_after_close")[0], "the late failure");
    const id = late.attributes["telo.unit.id"];
    const [record, ...more] = records("http.server.request").filter((each) => each.attributes["telo.unit.id"] === id);
    expect(more).toEqual([]);
    expect([record!.msg, record!.level, record!.attributes["telo.unit.outcome"]]).toEqual(["Request aborted", "INFO", "cancelled"]);
    expect(records("http.server.request.failed_after_close")).toHaveLength(1);
    expect(late.attributes["error.type"]).toBe("TypeError");
  });
});
