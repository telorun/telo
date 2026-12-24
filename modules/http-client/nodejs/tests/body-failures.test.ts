import { createServer, type Server } from "node:http";
import { HOST_CLOCK } from "@telorun/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { create } from "../src/http-request-controller.js";

let server: Server | undefined;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

async function serve(handler: Parameters<typeof createServer>[1]): Promise<string> {
  server = createServer(handler);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/x`;
}

async function failure(url: string, method: string, retry: Record<string, unknown>) {
  const warn = vi.fn();
  const log = { warn, info: vi.fn(), debug: vi.fn(), enabled: () => false };
  const ctx = { log, clock: HOST_CLOCK, expandValue: (value: unknown) => value, resolveRef: () => undefined };
  const request = await create({ url, method, retry } as never, ctx as never);
  const err = (await request.invoke({}).catch((e: unknown) => e)) as { code?: string; data?: any };
  if (!err.code) throw err;
  return err;
}

describe("a response body that cannot be read", () => {
  it("that is not the declared JSON is ERR_HTTP_BODY_INVALID and the request is sent once", async () => {
    let requests = 0;
    const url = await serve((_req, res) => {
      requests++;
      res.writeHead(200, { "content-type": "application/json" }).end("{oops");
    });
    const err = await failure(url, "GET", { attempts: 2, initialDelay: 1, maxDelay: 1 });
    expect(err.code).toBe("ERR_HTTP_BODY_INVALID");
    expect(err.data).toMatchObject({ url, status: 200, contentType: "application/json" });
    expect(typeof err.data.reason).toBe("string");
    expect(requests).toBe(1);
  });

  it("cut off by a dropped connection is a lost connection, retried where the request is safe to repeat", async () => {
    let requests = 0;
    const url = await serve((req, res) => {
      requests++;
      res.writeHead(200, { "content-type": "application/json", "content-length": "100" });
      res.write('{"a":');
      setTimeout(() => req.socket.destroy(), 10);
    });
    const err = await failure(url, "GET", { attempts: 1, initialDelay: 1, maxDelay: 1 });
    expect(err.code).toBe("ERR_NETWORK_CONNECTION_LOST");
    expect(err.data.reason).toBe("connection-reset");
    expect(requests).toBe(2);
  });
});
