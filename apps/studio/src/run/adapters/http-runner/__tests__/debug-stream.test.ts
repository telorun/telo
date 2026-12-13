// @vitest-environment node
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import type { RunnerCredentials } from "../../../runner-credentials";
import type { RunnerSession } from "../../../types";
import { connectRunnerAt } from "../factory";

let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

const credentials: RunnerCredentials = { headers: async () => ({}), at: () => ({ headers: async () => ({}) }) };

/** A control plane on loopback that is its session's front too: `debug` answers
 *  each request for app `api`'s debug stream, in order. */
async function sessionServedBy(
  debug: Array<(request: IncomingMessage, response: ServerResponse) => void>,
): Promise<RunnerSession> {
  let origin = "";
  const json = (response: ServerResponse, status: number, body: unknown, type = "application/json") => {
    response.writeHead(status, { "content-type": type });
    response.end(JSON.stringify(body));
  };
  server = createServer((request, response) => {
    if (request.url === "/.well-known/telo-deploy") {
      return json(response, 200, {
        protocol: "telo-deploy",
        address: origin,
        authorization: [{ type: "oauth", issuer: origin, clientId: "studio" }],
        runner: `${origin}/runner/v1/`,
      });
    }
    if (request.url === "/runner/v1/sessions/s1") {
      return json(response, 200, {
        sessionId: "s1",
        workspace: "w",
        status: { kind: "running", sessionUrl: origin, sessionFeatures: ["debug"] },
        agent: null,
        config: {},
        apps: [],
        createdAt: "",
        lastActiveAt: "",
        suspendedAt: null,
      });
    }
    const answer = request.url === "/v1/sessions/s1/apps/api/debug" ? debug.shift() : undefined;
    if (answer) return answer(request, response);
    json(response, 404, { code: "not_found" }, "application/problem+json");
  });
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  const session = (await connectRunnerAt(origin)).session("s1", credentials);
  await session.read();
  return session;
}

/** Sends one frame, then drops the connection. */
function frameThenDrop(id: number, timestamp: string) {
  return (_request: IncomingMessage, response: ServerResponse) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`id: ${id}\ndata: ${JSON.stringify({ kind: "event", timestamp })}\n\n`, () => response.socket?.destroy());
  };
}

function refusal(status: number, code: string, detail: string) {
  return (_request: IncomingMessage, response: ServerResponse) => {
    response.writeHead(status, { "content-type": "application/problem+json" });
    response.end(JSON.stringify({ type: "about:blank", title: "", status, code, detail }));
  };
}

describe("an app's debug stream at the session's front", () => {
  it("opens a dropped connection again from the last frame it read", async () => {
    const cursors: Array<string | undefined> = [];
    const session = await sessionServedBy([
      (request, response) => {
        cursors.push(request.headers["last-event-id"] as string | undefined);
        frameThenDrop(5, "t1")(request, response);
      },
      (request, response) => {
        cursors.push(request.headers["last-event-id"] as string | undefined);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(`id: 6\ndata: ${JSON.stringify({ kind: "event", timestamp: "t2" })}\n\n`);
      },
    ]);

    const frames: string[] = [];
    let close = () => undefined as void;
    await new Promise<void>((done, fail) => {
      close = session.debug(
        "api",
        (frame) => {
          frames.push(frame.timestamp);
          if (frames.length === 2) done();
        },
        (reason) => fail(new Error(reason)),
      );
    });
    close();

    expect(frames).toEqual(["t1", "t2"]);
    expect(cursors).toEqual([undefined, "5"]);
  });

  it("reads 404 host_unrouted as not served now, also after it served the stream, and any other refusal as an ending", async () => {
    const session = await sessionServedBy([
      frameThenDrop(1, "t1"),
      refusal(404, "host_unrouted", "Nothing is routed at this host."),
      frameThenDrop(2, "t2"),
      refusal(403, "origin_not_allowed", "This page's origin is not admitted."),
    ]);
    const closed = () =>
      new Promise<{ reason: string; notServed: boolean }>((done) => {
        session.debug("api", () => undefined, (reason, notServed) => done({ reason, notServed: notServed === true }));
      });

    expect(await closed()).toEqual({ reason: "Nothing is routed at this host.", notServed: true });
    expect(await closed()).toEqual({ reason: "This page's origin is not admitted.", notServed: false });
  });

  it("opens the stream again after 502 upstream_unreachable, its front not answering, without ending it", async () => {
    const session = await sessionServedBy([
      refusal(502, "upstream_unreachable", "The upstream of this host did not answer."),
      frameThenDrop(1, "t1"),
    ]);
    const closings: string[] = [];
    let close = () => undefined as void;
    const frame = await new Promise<string>((done) => {
      close = session.debug("api", (read) => done(read.timestamp), (reason) => closings.push(reason));
    });
    close();

    expect({ frame, closings }).toEqual({ frame: "t1", closings: [] });
  });
});
