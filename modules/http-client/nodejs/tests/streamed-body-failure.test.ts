import { createServer, type Server } from "node:http";
import { createServer as listen } from "node:net";
import { Readable } from "node:stream";
import { ERR_NETWORK_UNREACHABLE, HOST_CLOCK, InvokeError } from "@telorun/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { unprovenUnsent } from "../src/client-send.js";
import { create } from "../src/http-request-controller.js";

let server: Server | undefined;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

async function serve(): Promise<{ url: string; posts: () => number }> {
  let posts = 0;
  server = createServer((req, res) => {
    posts++;
    req.resume();
    req.on("error", () => undefined);
    req.on("end", () => res.writeHead(200).end());
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/up`, posts: () => posts };
}

/** A body that yields one chunk and then fails with `failure`. */
function failingAfterFirstChunk(failure: unknown): Readable {
  let sent = false;
  return new Readable({
    read() {
      if (sent) return;
      sent = true;
      this.push("first");
      setTimeout(() => this.destroy(failure as Error), 20);
    },
  });
}

async function post(url: string, body: Readable): Promise<{ code?: string }> {
  const ctx = { log: { warn() {}, info() {}, debug() {}, enabled: () => false }, clock: HOST_CLOCK, expandValue: (v: unknown) => v, resolveRef: () => undefined };
  const request = await create({ url, method: "POST" } as never, ctx as never);
  const err = (await request.invoke({ body }).catch((e: unknown) => e)) as { code?: string };
  if (!err.code) throw err;
  return err;
}

describe("a POST whose streamed body fails after bytes were sent", () => {
  it("is a lost connection, not the unsent code, when the source's own connection was refused", async () => {
    const { url } = await serve();
    const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    expect((await post(url, failingAfterFirstChunk(refused))).code).toBe("ERR_NETWORK_CONNECTION_LOST");
  });

  it("is a lost connection when the source raised the unsent code itself", async () => {
    const { url } = await serve();
    const source = new InvokeError(ERR_NETWORK_UNREACHABLE, "source unreachable", { url: "http://source/" });
    expect((await post(url, failingAfterFirstChunk(source))).code).toBe("ERR_NETWORK_CONNECTION_LOST");
  });
})

describe("a refused connection another request raised", () => {
  it("is read by identity, so an error from another copy of the SDK is withdrawn too", () => {
    const foreign = Object.assign(new Error("credential unreachable"), {
      code: ERR_NETWORK_UNREACHABLE,
      data: { url: "http://issuer/" },
      [Symbol.for("telo.InvokeError")]: true,
    });
    expect(foreign).not.toBeInstanceOf(InvokeError);
    expect((unprovenUnsent(foreign, "http://api/", true) as { code: string }).code).toBe(
      "ERR_NETWORK_CONNECTION_LOST",
    );
    expect(unprovenUnsent(foreign, "http://api/", false)).toBe(foreign);
  });
});

describe("a POST whose streamed body was never read", () => {
  it("keeps the unsent code when the connection is refused", async () => {
    const probe = listen();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const { port } = probe.address() as { port: number };
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const body = Readable.from(["never read"]);
    expect((await post(`http://127.0.0.1:${port}/up`, body)).code).toBe("ERR_NETWORK_UNREACHABLE");
  });
});
