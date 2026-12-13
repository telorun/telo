// @vitest-environment node
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { openFetchEventStream } from "./fetch-event-stream";

let server: Server | undefined;
afterEach(() => server?.close());

describe("openFetchEventStream", () => {
  it("hands a refusal's body to the caller unread, as the server sent it", async () => {
    server = createServer((_request, response) => {
      response.writeHead(404, { "content-type": "application/problem+json" });
      response.end(JSON.stringify({ code: "unknown_app", detail: "the session runs no app named 'todos'" }));
    });
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

    const body = await new Promise<unknown>((resolve, reject) => {
      openFetchEventStream({
        connect: (signal) => fetch(url, { signal }),
        onFrame: () => false,
        onRefused: async (res) => resolve(await res.json().catch((cause: unknown) => `unreadable: ${String(cause)}`)),
        onFailure: (failure) => reject(new Error(failure.kind)),
      });
    });

    expect(body).toEqual({ code: "unknown_app", detail: "the session runs no app named 'todos'" });
  });
});
