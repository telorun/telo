import { InvokeError, ManualClock, openAttempt, type LogAttributesInput, type LogOptions } from "@telorun/sdk";
import { createServer, type RequestListener, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { create as createClient } from "../src/http-client-controller.js";
import { create as createRequest } from "../src/http-request-controller.js";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function listen(server: Server, port = 0): Promise<number> {
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  cleanups.push(() => close(server));
  return (server.address() as { port: number }).port;
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

/** An origin counting the requests that reached it. */
async function origin(answer: RequestListener) {
  const seen: { count: number } = { count: 0 };
  const listener: RequestListener = (request, response) => {
    seen.count++;
    answer(request, response);
  };
  const server = createServer(listener);
  const port = await listen(server);
  return { port, url: `http://127.0.0.1:${port}/x`, seen, server };
}

/** A port nothing listens on: bound, read, released. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await close(server);
  return port;
}

const drop: RequestListener = (request) => request.socket.destroy();
const unavailable: RequestListener = (_request, response) => void response.writeHead(503).end();
const redirectTo =
  (location: string, status = 307): RequestListener =>
  (_request, response) =>
    void response.writeHead(status, { location }).end();

type Warning = { message: string; attributes: LogAttributesInput; eventName?: string };

/** A context whose time stands still until a test moves it, keeping what was logged at `warn`. */
function context() {
  const clock = new ManualClock(0);
  const warned: Warning[] = [];
  const waiting = new Map<string, () => void>();
  const ignore = () => {};
  const warn = (message: string, attributes: LogAttributesInput, options?: LogOptions) => {
    warned.push({ message, attributes, eventName: options?.eventName });
    waiting.get(message)?.();
  };
  const ctx = {
    log: { warn, info: ignore, debug: ignore, enabled: () => false },
    clock,
    expandValue: (value: unknown) => value,
    resolveRef: (ref: unknown) => ref,
  };
  return { ctx, clock, warned, logged: (message: string) => new Promise<void>((resolve) => waiting.set(message, resolve)) };
}

type Form = "the request's" | "its client's";
const FORMS: Form[] = ["the request's", "its client's"];
const RETRY = { attempts: 2, initialDelay: 1000, jitter: "none" } as const;

/** Sends `request` with a retry budget of two written where `form` says, a wait passing at once. */
async function send(form: Form | "none", request: object, host = context(), own: object = {}) {
  const client = await createClient({ metadata: { name: "api" }, ...(form === "its client's" ? { retry: RETRY } : {}) } as never, host.ctx as never);
  const resource = await createRequest(
    { metadata: { name: "submit" }, client, ...(form === "the request's" ? { retry: RETRY } : {}), ...own } as never,
    host.ctx as never,
  );
  return resource.invoke(request).then(
    (response) => ({ status: response.status, code: undefined }),
    (err: { code: string; data: unknown }) => ({ status: undefined, code: err.code, data: err.data }),
  );
}

/** Lets every wait of a retried call pass as soon as it begins. */
function hurried(host = context()) {
  const { warn } = host.ctx.log;
  host.ctx.log.warn = (message, attributes, options) => {
    warn(message, attributes, options);
    if (message.endsWith("retrying")) setImmediate(() => host.clock.advance(RETRY.initialDelay * 2));
  };
  return host;
}

describe.each(FORMS)("%s retry", (form) => {
  it("sends an unkeyed POST answered 503 once", async () => {
    const { url, seen } = await origin(unavailable);
    expect(await send(form, { url, method: "POST" }, hurried())).toMatchObject({ status: 503 });
    expect(seen.count).toBe(1);
  });

  it("sends an unkeyed POST whose connection is dropped once", async () => {
    const { url, seen } = await origin(drop);
    expect(await send(form, { url, method: "POST" }, hurried())).toMatchObject({ code: "ERR_NETWORK_CONNECTION_LOST" });
    expect(seen.count).toBe(1);
  });

  it("re-attempts an unkeyed POST to a closed port, and sends it once the port opens", async () => {
    const port = await closedPort();
    const host = context();
    const waits = host.logged("Request failed; retrying");
    const sent = send(form, { url: `http://127.0.0.1:${port}/x`, method: "POST" }, host);
    await waits;
    let count = 0;
    await listen(createServer((_request, response) => (count++, void response.writeHead(204).end())), port);
    host.clock.advance(RETRY.initialDelay);
    expect(await sent).toMatchObject({ status: 204 });
    expect(count).toBe(1);
  });

  it.each<[string, object]>([
    ["a GET", { method: "GET" }],
    ["a keyed POST", { method: "POST", idempotencyKey: "order-77" }],
    ["an idempotent POST", { method: "POST", idempotent: true }],
  ])("re-attempts %s after a 503 and a dropped connection alike", async (_, request) => {
    const answers = [unavailable, drop, unavailable];
    const { url, seen } = await origin((req, res) => answers[seen.count - 1](req, res));
    expect(await send(form, { url, ...request }, hurried())).toMatchObject({ status: 503 });
    expect(seen.count).toBe(3);
  });
});

describe("a request that is not safe to repeat", () => {
  it("whose timeout passed is not sent again", async () => {
    const host = context();
    const { url, seen } = await origin(() => host.clock.advance(10_000));
    expect(await send("the request's", { url, method: "POST" }, host)).toMatchObject({ code: "ERR_NETWORK_TIMEOUT" });
    expect(seen.count).toBe(1);
  });

  it("refused after a redirect was answered is a lost connection, not an unsent request", async () => {
    const { url, seen } = await origin(redirectTo(`http://127.0.0.1:${await closedPort()}/`));
    expect(await send("the request's", { url, method: "POST" }, hurried())).toMatchObject({
      code: "ERR_NETWORK_CONNECTION_LOST",
      data: { reason: "connection-refused" },
    });
    expect(seen.count).toBe(1);
  });

  it("refused when a 401 sends it again is a lost connection too", async () => {
    const { url, server } = await origin((_request, response) => void response.writeHead(401, { connection: "close" }).end());
    const credential = async ({ forceRefresh }: { forceRefresh: boolean }) => {
      if (forceRefresh) await close(server);
      return {};
    };
    const { ctx } = context();
    const client = await createClient({ baseUrl: url, credential: { invoke: credential } } as never, ctx as never);
    await expect(client.send({ url, method: "POST" })).rejects.toMatchObject({ code: "ERR_NETWORK_CONNECTION_LOST" });
  });

  it("ignores `retryOn`, and says so", async () => {
    const host = hurried();
    const { url, seen } = await origin(unavailable);
    await send("the request's", { url, method: "POST" }, host, { retryOn: [503] });
    expect(seen.count).toBe(1);
    expect(host.warned.some(({ message }) => message.startsWith("'retryOn' is ignored"))).toBe(true);
  });

  it("says that budget was left, naming the request, and nothing with none left", async () => {
    const { url } = await origin(unavailable);
    const host = hurried();
    await send("the request's", { url, method: "POST" }, host);
    expect(host.warned).toEqual([
      {
        message:
          "Http.Request failed with ERR_HTTP_STATUS and is not repeated (2 re-attempts left): " +
          "HttpClient.Request 'submit' failed with ERR_HTTP_STATUS, which does not say that repeating it is safe.",
        eventName: "telo.retry.withheld",
        attributes: expect.objectContaining({
          "error.type": "ERR_HTTP_STATUS",
          "telo.resource.kind": "HttpClient.Request",
          "telo.resource.name": "submit",
          "telo.retry.attempt": 1,
          "telo.retry.attempts": 2,
        }),
      },
    ]);

    const unbudgeted = hurried();
    await send("none", { url, method: "POST" }, unbudgeted);
    expect(unbudgeted.warned).toEqual([]);
  });
});

describe("a GET redirected to a dead host", () => {
  it("stays an unreachable peer", async () => {
    const { url } = await origin(redirectTo(`http://127.0.0.1:${await closedPort()}/`));
    expect(await send("none", { url })).toMatchObject({ code: "ERR_NETWORK_UNREACHABLE" });
  });
});

describe("a module's send under a retry around it", () => {
  it("leaves the caller's attempt to what the calling kind declares", async () => {
    const { url } = await origin(unavailable);
    const { ctx } = context();
    const client = await createClient({} as never, ctx as never);
    const attempt = openAttempt();
    await client.send({ url, method: "POST" }, {}, attempt.context);
    expect(attempt.repeatable).toBe(true);
  });
});

describe("a credential whose token request is refused", () => {
  /** A credential whose token request goes to a closed port: refused on every call, or only on a forced refresh. */
  async function refusingCredential(ctx: unknown, refreshOnly: boolean) {
    const token = await createRequest({ metadata: { name: "token" }, client: await createClient({} as never, ctx as never) } as never, ctx as never);
    const url = `http://127.0.0.1:${await closedPort()}/token`;
    return {
      invoke: async ({ forceRefresh }: { forceRefresh: boolean }) => {
        if (forceRefresh || !refreshOnly) await token.invoke({ url, method: "POST" });
        return {};
      },
    };
  }

  it("is a lost connection, with the refusal as cause, once a 401 sent the POST again", async () => {
    const { url, seen } = await origin((_request, response) => void response.writeHead(401).end());
    const { ctx } = context();
    const client = await createClient({ baseUrl: url, credential: await refusingCredential(ctx, true) } as never, ctx as never);
    const failure = await client.send({ url, method: "POST" }).catch((err: unknown) => err);
    expect(failure).toMatchObject({
      code: "ERR_NETWORK_CONNECTION_LOST",
      data: { reason: "connection-refused" },
      cause: { code: "ERR_NETWORK_UNREACHABLE" },
    });
    expect(seen.count).toBe(1);
  });

  it("keeps its code when nothing of the call was sent", async () => {
    const { url, seen } = await origin(unavailable);
    const { ctx } = context();
    const client = await createClient({ baseUrl: url, credential: await refusingCredential(ctx, false) } as never, ctx as never);
    const failure = await client.send({ url, method: "POST" }).catch((err: unknown) => err);
    expect(failure).toMatchObject({ code: "ERR_NETWORK_UNREACHABLE" });
    expect(seen.count).toBe(0);
  });

  it("passes any other credential failure after a send unchanged", async () => {
    const { url, seen } = await origin((_request, response) => void response.writeHead(401).end());
    const { ctx } = context();
    const credential = {
      invoke: async ({ forceRefresh }: { forceRefresh: boolean }) => {
        if (forceRefresh) throw new InvokeError("ERR_TOKEN_REJECTED", "The token endpoint rejected the refresh.", {});
        return {};
      },
    };
    const client = await createClient({ baseUrl: url, credential } as never, ctx as never);
    const failure = await client.send({ url, method: "POST" }).catch((err: unknown) => err);
    expect(failure).toMatchObject({ code: "ERR_TOKEN_REJECTED" });
    expect(seen.count).toBe(1);
  });
});
