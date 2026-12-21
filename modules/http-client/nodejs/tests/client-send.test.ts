import { HOST_CLOCK } from "@telorun/sdk";
import { createServer, type IncomingHttpHeaders, type RequestListener, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { create as createClient } from "../src/http-client-controller.js";
import { create as createRequest } from "../src/http-request-controller.js";

const servers: Server[] = [];
afterEach(() => Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))));

/** An origin recording the headers of every request it served. */
async function origin(answer: RequestListener) {
  const served: IncomingHttpHeaders[] = [];
  const server = createServer((request, response) => {
    served.push(request.headers);
    answer(request, response);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/x`, served };
}

const ignore = () => {};
const ctx = {
  log: { warn: ignore, info: ignore, debug: ignore, enabled: () => false },
  clock: HOST_CLOCK,
  expandValue: (value: unknown) => value,
  resolveRef: (ref: unknown) => ref,
};

/** A credential handing out a fresh token only when asked to re-acquire, recording each ask. */
function refreshingCredential() {
  const asked: boolean[] = [];
  return {
    asked,
    invoke: async ({ forceRefresh }: { forceRefresh: boolean }) => {
      asked.push(forceRefresh);
      return { headers: { authorization: forceRefresh ? "Bearer fresh" : "Bearer stale" } };
    },
  };
}

const freshOnly: RequestListener = (request, response) => {
  if (request.headers.authorization === "Bearer fresh") response.writeHead(200, { "content-type": "text/plain" }).end("ok");
  else response.writeHead(401).end();
};

describe("a client's send", () => {
  it("sends a per-call credential instead of the client's own", async () => {
    const server = await origin((request, response) => response.writeHead(200).end("ok"));
    const client = await createClient(
      { credential: { invoke: async () => ({ headers: { authorization: "Bearer client" } }) } } as never,
      ctx as never,
    );

    const response = await client.send({ url: server.url, responseType: "text" }, {
      credential: async () => ({ headers: { authorization: "Bearer site" } }),
    });

    expect(response.status).toBe(200);
    expect(server.served.map((headers) => headers.authorization)).toEqual(["Bearer site"]);
  });
});

describe("Http.Request answered 401", () => {
  it("asks its client's credential once more with forceRefresh and resends once", async () => {
    const server = await origin(freshOnly);
    const credential = refreshingCredential();
    const client = await createClient({ credential } as never, ctx as never);
    const request = await createRequest({ client } as never, ctx as never);

    const response = await request.invoke({ url: server.url, responseType: "text" });

    expect(response.status).toBe(200);
    expect(credential.asked).toEqual([false, true]);
    expect(server.served.map((headers) => headers.authorization)).toEqual(["Bearer stale", "Bearer fresh"]);
  });
});
