import { createServer } from "node:net";
import { HOST_CLOCK } from "@telorun/sdk";
import { describe, expect, it, vi } from "vitest";
import { create } from "../src/http-request-controller.js";

/** A port nothing listens on: bound, read, released. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function attemptsMade(retry: Record<string, unknown>): Promise<{ warns: number; code: unknown }> {
  const url = `http://127.0.0.1:${await closedPort()}/x`;
  const warn = vi.fn();
  const log = { warn, info: vi.fn(), debug: vi.fn(), enabled: () => false };
  const ctx = { log, clock: HOST_CLOCK, expandValue: (value: unknown) => value, resolveRef: () => undefined };
  const request = await create({ url, retry } as never, ctx as never);
  const err = await request.invoke({}).catch((e: unknown) => e);
  if (!(err as { code?: unknown }).code) throw err;
  return { warns: warn.mock.calls.length, code: (err as { code?: unknown }).code };
}

describe("a refused connection under a retry policy", () => {
  it("is re-attempted, so two attempts of retry make three requests", async () => {
    const { warns, code } = await attemptsMade({ attempts: 2, initialDelay: 1, maxDelay: 1 });
    expect(code).toBe("ERR_NETWORK_UNREACHABLE");
    expect(warns).toBe(2);
  });

  it("is made once when its code is nonRetryable", async () => {
    const { warns, code } = await attemptsMade({
      attempts: 2,
      initialDelay: 1,
      nonRetryable: ["ERR_NETWORK_UNREACHABLE"],
    });
    expect(code).toBe("ERR_NETWORK_UNREACHABLE");
    expect(warns).toBe(0);
  });
});
