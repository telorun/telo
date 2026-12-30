import { defaultClient } from "@telorun/http-client";
import { HOST_CLOCK, readUrlText, type UrlValue } from "@telorun/sdk";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { KvStore } from "@telorun/kv-store";
import { CrawlState } from "../src/crawl-state.js";
import type { Crawler } from "../src/crawler-controller.js";
import { takesCredential } from "../src/client-origins.js";
import { fetchThrough, RobotsReader } from "../src/site-fetch.js";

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

    await expect(fetchThrough("Crawl", crawler, url(page), route, undefined, "text/html")).rejects.toMatchObject({
      code: "ERR_CRAWL_FETCH_FAILED",
      data: { url: page, code: "ERR_NETWORK_CONNECTION_LOST", reason: "connection-reset", client: "client" },
    });
  });
});

// A site is refused before it runs where its client says it names no origin. A client of
// an older `http-client` says nothing, which no manifest can import beside this one.
describe("a credential the client refuses to send", () => {
  const sender = defaultClient(ctx as never);
  const client = { send: sender.send.bind(sender) };
  const route = { client, name: "vendor", key: "client:vendor", credential: async () => ({ headers: { authorization: "Bearer site" } }) };
  const settings = { userAgent: "AcmeBot" };
  const refused = (requested: string) => ({
    code: "ERR_CRAWL_FETCH_FAILED",
    data: { url: requested, code: "ERR_HTTP_CREDENTIAL_ORIGINS_MISSING", reason: "credential", client: "vendor" },
  });

  it("is taken as far as the send", () => {
    expect(takesCredential(client)).toBe(true);
  });

  it("fails the page, saying the client names no origin", async () => {
    await expect(
      fetchThrough("Crawl", { settings } as unknown as Crawler, url("http://127.0.0.1:9/page"), route, undefined, "text/html"),
    ).rejects.toMatchObject(refused("http://127.0.0.1:9/page"));
  });

  it("fails the robots.txt, which is not read as unreachable", async () => {
    const state = new CrawlState({ get: async () => null } as unknown as KvStore, "crawl/tests", HOST_CLOCK);
    const reader = new RobotsReader("Crawl", { settings, state } as unknown as Crawler, { now: () => new Date() } as never);
    await expect(reader.rules(url("http://127.0.0.1:9/page"), route, true)).rejects.toMatchObject(refused("http://127.0.0.1:9/robots.txt"));
  });
});
