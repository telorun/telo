import { HOST_CLOCK } from "@telorun/sdk";
import { createServer, type IncomingHttpHeaders, type RequestListener, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { create as createClient, defaultClient } from "../src/http-client-controller.js";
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
      { baseUrl: server.url, credential: { invoke: async () => ({ headers: { authorization: "Bearer client" } }) } } as never,
      ctx as never,
    );

    const response = await client.send({ url: server.url, responseType: "text" }, {
      credential: async () => ({ headers: { authorization: "Bearer site" } }),
    });

    expect(response.status).toBe(200);
    expect(server.served.map((headers) => headers.authorization)).toEqual(["Bearer site"]);
  });
});

describe("a send's own credential", () => {
  const credential = async () => ({ headers: { authorization: "Bearer site" } });

  it("is refused through a client that names no origin", async () => {
    const server = await origin((request, response) => response.writeHead(200).end("ok"));

    await expect(defaultClient(ctx as never).send({ url: server.url }, { credential })).rejects.toMatchObject({
      code: "ERR_HTTP_CREDENTIAL_ORIGINS_MISSING",
    });

    expect(server.served).toEqual([]);
  });

  it("goes to the client's origins only", async () => {
    const own = await origin((request, response) => response.writeHead(200).end("ok"));
    const other = await origin((request, response) => response.writeHead(200).end("ok"));
    const client = await createClient({ baseUrl: own.url } as never, ctx as never);

    for (const { url } of [own, other]) await client.send({ url, responseType: "text" }, { credential });

    expect([own, other].map(({ served }) => served[0].authorization)).toEqual(["Bearer site", undefined]);
  });
});

describe("a credential withheld from another origin", () => {
  /** The records written while one request through a credentialed client is answered `status` elsewhere. */
  async function recorded(status: number) {
    const own = await origin((request, response) => response.writeHead(200).end());
    const other = await origin((request, response) => response.writeHead(status).end());
    const records: { level: string; message: string }[] = [];
    const record = (level: string) => (message: string) => void records.push({ level, message });
    const log = { warn: record("warn"), info: record("info"), debug: record("debug"), enabled: () => false };
    const credential = refreshingCredential();
    const client = await createClient({ baseUrl: own.url, credential, headers: { "x-api-key": "k" } } as never, { ...ctx, log } as never);
    await client.send({ url: other.url, responseType: "text" });
    return { records, asked: credential.asked, sends: other.served.length, origin: new URL(other.url).origin };
  }

  it.each([
    [401, "info"],
    [403, "info"],
    [404, "debug"],
  ])("answered %s is recorded at %s, and never asked for again", async (status, level) => {
    const { records, asked, sends, origin: elsewhere } = await recorded(status);

    expect(records).toEqual([
      {
        level,
        message:
          `The client did not send its credential or headers (x-api-key) to ${elsewhere}: ` +
          "it is neither the origin of its 'baseUrl' nor one of its 'credentialOrigins'.",
      },
    ]);
    expect(asked).toEqual([]);
    expect(sends).toBe(1);
  });
});

describe("Http.Request answered 401", () => {
  it("asks its client's credential once more with forceRefresh and resends once", async () => {
    const server = await origin(freshOnly);
    const credential = refreshingCredential();
    const client = await createClient({ baseUrl: server.url, credential } as never, ctx as never);
    const request = await createRequest({ client } as never, ctx as never);

    const response = await request.invoke({ url: server.url, responseType: "text" });

    expect(response.status).toBe(200);
    expect(credential.asked).toEqual([false, true]);
    expect(server.served.map((headers) => headers.authorization)).toEqual(["Bearer stale", "Bearer fresh"]);
  });
});

describe("Http.Request answered 503 over a client with a retry policy", () => {
  /** How many requests one call sends, `own` being what the request writes. */
  async function sent(own: object, clientRetry: object): Promise<number> {
    const server = await origin((request, response) => response.writeHead(503).end());
    const client = await createClient({ retry: { initialDelay: 1, jitter: "none", ...clientRetry } } as never, ctx as never);
    const request = await createRequest({ client, ...own } as never, ctx as never);

    const response = await request.invoke({ url: server.url });

    expect(response.status).toBe(503);
    return server.served.length;
  }

  it.each([
    ["`retries: 0` turns the client's off", { retries: 0 }, 2, 1],
    ["`retries` sets the count over the client's", { retries: 3 }, 1, 4],
    ["`retry.attempts` wins over `retries`", { retry: { attempts: 0 }, retries: 3 }, 2, 1],
    ["`retry.attempts` wins over `retries: 0`", { retry: { attempts: 3, initialDelay: 1 }, retries: 0 }, 2, 4],
    ["`retries` fills a `retry` with no `attempts`", { retry: { initialDelay: 1 }, retries: 2 }, 0, 3],
    ["a `retry` with no `attempts` makes no re-attempt", { retry: { initialDelay: 1 } }, 2, 1],
    ["neither leaves the client's", {}, 2, 3],
  ])("%s", async (_, own, attempts, requests) => {
    expect(await sent(own, { attempts })).toBe(requests);
  });

  it("keeps the rest of the client's policy under `retries`", async () => {
    expect(await sent({ retries: 3 }, { attempts: 1, nonRetryable: ["ERR_HTTP_STATUS"] })).toBe(1);
  });
});
