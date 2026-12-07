import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { overTransport, TRANSPORTS } from "../../../../control-plane/__tests__/fake-shell";

import type { RunnerCredentials } from "../../../runner-credentials";
import {
  RunnerRefusal,
  SessionFrontUnavailableError,
  SessionGoneError,
  TeloVersionRefusedError,
  TermsRequiredError,
} from "../../../types";
import { connectRunnerAt, splitChangeSet } from "../factory";
import { forgetResolvedRunnerAddresses, rememberRunnerAddress } from "../runner-address";

const BASE = "http://runner.test";

/** The runner protocol at BASE, as a discovery would have placed it. */
function connect() {
  rememberRunnerAddress(BASE, { base: BASE, audience: BASE });
  return connectRunnerAt(BASE);
}

/** Credentials sending one bearer. */
function bearer(token: string): RunnerCredentials {
  return { headers: async () => ({ authorization: `Bearer ${token}` }) };
}

function answer(status: number, body: unknown = {}, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

function problem(status: number, code: string, detail: string, extensions: Record<string, unknown> = {}): Response {
  return answer(
    status,
    { type: "about:blank", title: "", status, code, detail, ...extensions },
    { "content-type": "application/problem+json" },
  );
}

function stub(...answers: Response[]) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const a of answers) fetchMock.mockResolvedValueOnce(a);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function call(fetchMock: ReturnType<typeof stub>, index: number) {
  const [url, init] = fetchMock.mock.calls[index]!;
  return {
    url: String(url),
    method: init?.method,
    headers: init?.headers as Record<string, string>,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  forgetResolvedRunnerAddresses();
});

// Every request and socket of the adapter, over the direct transport and over
// the desktop shell's byte transport for a pinned control plane.
describe.each(TRANSPORTS)("over the %s transport", (transport) => {
  let undo: () => void = () => undefined;
  beforeEach(() => {
    undo = overTransport(transport);
  });
  afterEach(() => undo());

  describe("creating a session", () => {
    it("sends the workspace, its apps and the agent with no config, for the account the credentials name", async () => {
      const fetchMock = stub(answer(201, { sessionId: "s1", streamUrl: "/v1/sessions/s1/events" }));
      const connection = await connect();
      const created = await connection.createSession(
        { workspace: "w", agent: "authoring-agent", apps: [{ name: "api", entryRelativePath: "api/telo.yaml", telo: "0.122.0" }] },
        { acceptedTermsVersion: "v2", credentials: bearer("at") },
      );
      expect(created).toEqual({ kind: "created", sessionId: "s1" });
      expect(call(fetchMock, 0)).toEqual({
        url: `${BASE}/v1/sessions`,
        method: "POST",
        headers: { authorization: "Bearer at", "content-type": "application/json", "x-telo-accepted-terms": "v2" },
        body: {
          workspace: "w",
          apps: [{ name: "api", entryRelativePath: "api/telo.yaml", telo: "0.122.0" }],
          config: {},
          agent: "authoring-agent",
        },
      });
    });

    it("answers an existing session's id, and reads every refusal as a Problem by its code", async () => {
      const connection = await connect();
      const request = { workspace: "w", apps: [] };
      const options = { credentials: bearer("at") };
      stub(problem(409, "session_exists", "exists", { sessionId: "s9" }));
      expect(await connection.createSession(request, options)).toEqual({ kind: "exists", sessionId: "s9" });

      stub(problem(428, "terms_required", "accept", { terms: { version: "v3", title: "T", body: "B" } }));
      await expect(connection.createSession(request, options)).rejects.toBeInstanceOf(TermsRequiredError);

      stub(problem(400, "telo_version_unavailable", "m", { app: "api", version: "9.9.9", reason: "no such release" }));
      const refusal = await connection.createSession(request, options).catch((err: unknown) => err);
      expect(refusal).toBeInstanceOf(TeloVersionRefusedError);
      expect(refusal).toMatchObject({ app: "api", version: "9.9.9", reason: "no such release" });

      stub(
        problem(400, "validation_failed", "The request is malformed.", {
          errors: [{ pointer: "/body/apps/0/ports/0/env", code: "required", message: "is required" }],
        }),
      );
      const invalid = await connection.createSession(request, options).catch((err: unknown) => err);
      expect(invalid).toBeInstanceOf(RunnerRefusal);
      expect(invalid).toMatchObject({ code: "validation_failed", message: "The request is malformed. /body/apps/0/ports/0/env: is required" });

      stub(problem(409, "session_target_missing", "No target takes sessions: local (max 0)."));
      await expect(connection.createSession(request, options)).rejects.toMatchObject({
        code: "session_target_missing",
        message: "No target takes sessions: local (max 0).",
      });
    });

    it("says when to try an overloaded runner again", async () => {
      stub(
        new Response(JSON.stringify({ type: "about:blank", title: "", status: 503, code: "overloaded", detail: "eu-1 runs 4 of 4 sessions." }), {
          status: 503,
          headers: { "retry-after": "60" },
        }),
      );
      const session = (await connect()).session("s1", bearer("sek"));
      await expect(session.resume()).rejects.toMatchObject({
        code: "overloaded",
        message: "eu-1 runs 4 of 4 sessions. Try again in 60 s.",
      });
    });
  });

  describe("a session's routes", () => {
    it("carry the session's credentials on every request, and a 404 is the session gone", async () => {
      const fetchMock = stub(answer(202, { apps: ["api"] }), answer(202, { runId: "r1" }), problem(404, "not_found", "no session"));
      const session = (await connect()).session("s1", bearer("sek"));

      await session.setApps([{ name: "api", entryRelativePath: "api/telo.yaml" }]);
      expect(await session.runApp("api", { env: { A: "1" }, io: "streams" })).toBe("r1");
      await expect(session.suspend()).rejects.toBeInstanceOf(SessionGoneError);

      expect([0, 1, 2].map((i) => [call(fetchMock, i).method, call(fetchMock, i).url, call(fetchMock, i).headers.authorization])).toEqual([
        ["PUT", `${BASE}/v1/sessions/s1/apps`, "Bearer sek"],
        ["POST", `${BASE}/v1/sessions/s1/apps/api/run`, "Bearer sek"],
        ["POST", `${BASE}/v1/sessions/s1/suspend`, "Bearer sek"],
      ]);
      expect(call(fetchMock, 1).body).toEqual({ env: { A: "1" }, io: "streams" });
    });

    it("open the byte channel with a ticket the credentials minted, never the secret", async () => {
      const fetchMock = stub(answer(201, { ticket: "tk-1", expiresAt: "2026-10-24T00:00:30Z" }));
      const opened: string[] = [];
      class FakeSocket extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        binaryType = "";
        constructor(url: string) {
          super();
          opened.push(url);
        }
        close() {}
        send() {}
      }
      vi.stubGlobal("WebSocket", FakeSocket);
      const session = (await connect()).session("s1", bearer("sek"));

      session.io("api", 7).open({ onData() {}, onClose() {} });
      await vi.waitFor(() => expect(opened).toHaveLength(1));

      expect(call(fetchMock, 0)).toMatchObject({ method: "POST", url: `${BASE}/v1/sessions/s1/io-tickets`, body: { app: "api" } });
      expect(opened[0]).toBe("ws://runner.test/v1/sessions/s1/io?ticket=tk-1&lastSeq=7");
      expect(opened[0]).not.toContain("sek");
    });

    it("go to the session's front for the workspace, the byte channel and debug, with credentials for its origin", async () => {
      const asked: string[] = [];
      const credentials: RunnerCredentials = {
        headers: async () => ({ authorization: "DPoP runner" }),
        at: (origin) => {
          asked.push(origin);
          return { headers: async () => ({ authorization: `DPoP ${origin}` }) };
        },
      };
      const running = {
        sessionId: "s1",
        workspace: "w",
        status: { kind: "running", sessionUrl: "https://s1.apps.test", sessionFeatures: ["workspace", "io"] },
        agent: null,
        config: {},
        apps: [],
        createdAt: "",
        lastActiveAt: "",
        suspendedAt: null,
      };
      const fetchMock = stub(answer(200, running), answer(200, { files: [] }), answer(200, { written: 1, deleted: 0 }));
      const session = (await connect()).session("s1", credentials);

      await session.read();
      await session.workspaceTree();
      await session.applyWorkspace({ write: [{ path: "a.yaml", content: "x" }] });

      expect([0, 1, 2].map((i) => [call(fetchMock, i).url, call(fetchMock, i).headers.authorization])).toEqual([
        [`${BASE}/v1/sessions/s1`, "DPoP runner"],
        ["https://s1.apps.test/v1/sessions/s1/workspace", "DPoP https://s1.apps.test"],
        ["https://s1.apps.test/v1/sessions/s1/workspace", "DPoP https://s1.apps.test"],
      ]);
      expect(asked).toEqual(["https://s1.apps.test", "https://s1.apps.test"]);

      // `debug` is not among the front's features: the stream is not opened there.
      const closed: string[] = [];
      session.debug("api", () => undefined, (reason) => closed.push(reason));
      expect(closed).toEqual([new SessionFrontUnavailableError("debug").message]);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });

  describe("a control plane", () => {
    it("is dialled by its address, its runner protocol found by discovery, its address the audience", async () => {
      const discovery = {
        protocol: "telo-deploy",
        address: "https://telo.apps.test",
        name: "Acme",
        generations: [],
        runner: "https://telo.apps.test/runner/v1/",
        features: ["sessions"],
        versionTypes: [],
        authorization: [
          { type: "oauth", issuer: "https://telo.apps.test", clientId: "studio", resource: "https://telo.apps.test", scopes: [] },
        ],
      };
      const fetchMock = stub(
        answer(200, discovery, { "content-type": "application/json" }),
        answer(201, { sessionId: "s1", streamUrl: "", createdAt: "" }),
      );
      const connection = await connectRunnerAt("https://telo.apps.test");
      expect(connection).toMatchObject({ baseUrl: "https://telo.apps.test/runner", audience: "https://telo.apps.test" });
      await connection.createSession({ workspace: "w", apps: [] }, { credentials: bearer("at") });
      expect(call(fetchMock, 0).url).toBe("https://telo.apps.test/.well-known/telo-deploy");
      expect(call(fetchMock, 1).url).toBe("https://telo.apps.test/runner/v1/sessions");
    });
  });
});

describe("splitChangeSet", () => {
  it("keeps every request under the bound, writes in order and the deletes last", () => {
    const write = [1, 2, 3].map((n) => ({ path: `f${n}`, content: "x".repeat(40) }));
    const parts = splitChangeSet({ write, delete: ["gone"] }, 120);
    expect(parts).toEqual([{ write: [write[0]] }, { write: [write[1]] }, { write: [write[2]], delete: ["gone"] }]);
    for (const part of parts) expect(new TextEncoder().encode(JSON.stringify(part)).length).toBeLessThanOrEqual(120);
    expect(splitChangeSet({ write, delete: ["gone"] }, 10_000)).toEqual([{ write, delete: ["gone"] }]);
  });

  it("refuses a file that fits no request, naming it", () => {
    expect(() => splitChangeSet({ write: [{ path: "big.bin", content: "x".repeat(200) }] }, 120)).toThrow(/'big.bin'/);
  });
});
