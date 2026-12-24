import { defaultClient } from "@telorun/http-client";
import { HOST_CLOCK, readUrlText, type UrlValue } from "@telorun/sdk";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { Crawler } from "../src/crawler-controller.js";
import { fetchThrough } from "../src/site-fetch.js";

// No server a manifest can declare drops a connection, so the fetch is reached here
// directly, through a real client over a real socket.

let server: Server | undefined;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

const ignore = () => {};
const ctx = { log: { warn: ignore, info: ignore, debug: ignore, enabled: () => false }, clock: HOST_CLOCK, expandValue: (value: unknown) => value };

function url(text: string): UrlValue {
  const read = readUrlText(text);
  if (!("value" in read)) throw new Error(read.refusal);
  return read.value;
}

describe("a page whose connection is dropped", () => {
  it("fails its fetch, naming the lost connection", async () => {
    server = createServer((request) => request.socket.destroy());
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const page = `http://127.0.0.1:${(server.address() as { port: number }).port}/page`;
    const crawler = { settings: { userAgent: "AcmeBot" } } as unknown as Crawler;
    const route = { client: defaultClient(ctx as never), name: "client", key: "default", credential: undefined };

    await expect(fetchThrough("Crawl", crawler, url(page), route, undefined, true)).rejects.toMatchObject({
      code: "ERR_CRAWL_FETCH_FAILED",
      data: { url: page, code: "ERR_NETWORK_CONNECTION_LOST", reason: "connection-reset", client: "client" },
    });
  });
});
