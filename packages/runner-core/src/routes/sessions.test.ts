import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { deriveChildSeed, encodeSecretSeed } from "@telorun/secret-seed";

import { WorkloadUnreachable } from "../backend.js";
import { AGENT_NAME, loadAgentFromEnv } from "../config.js";
import type { RunEvent } from "../contract.js";
import { openInspectSocket } from "../debug/inspect-socket.js";
import { resumeSecretHash } from "../session/session-credentials.js";
import { ROUTING_WAIT_MS } from "../session/session-lifecycle.js";
import { SessionRefusal } from "../session/session-refusal.js";
import {
  bootTestServer,
  FakeWorkloadBackend,
  settled,
  temporaryStore,
  testConfig,
} from "../test-support/fake-workload-backend.js";

type Booted = Awaited<ReturnType<typeof bootTestServer>>;

const APPS = [
  {
    name: "web",
    entryRelativePath: "web/telo.yaml",
    ports: [{ port: 3000, protocol: "http", transport: "tcp", exposure: "network" }],
  },
];
const AGENT = loadAgentFromEnv({
  AGENT_IMAGE: "acme/agent:1",
  AGENT_ENV: JSON.stringify({ KEY: "operator" }),
  AGENT_PORT: "8080",
  AGENT_TOKEN_ENV: "AGENT_TOKEN",
});

let booted: Booted | undefined;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.useRealTimers();
  await booted?.server.app.close();
  await booted?.store.dispose();
  booted = undefined;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function boot(deps: Parameters<typeof bootTestServer>[0] = {}): Promise<Booted> {
  booted = await bootTestServer(deps);
  return booted;
}

async function create(b: Booted, body: Record<string, unknown> = {}) {
  const res = await b.server.app.inject({
    method: "POST",
    url: "/v1/sessions",
    payload: { workspace: "ws-1", apps: APPS, ...body },
  });
  expect(res.statusCode).toBe(201);
  const { sessionId, resumeSecret } = res.json() as { sessionId: string; resumeSecret: string };
  await expect.poll(() => b.server.registry.get(sessionId)?.status.kind).toBe("running");
  return { id: sessionId, secret: resumeSecret, auth: { authorization: `Bearer ${resumeSecret}` } };
}

function call(
  b: Booted,
  session: { id: string; auth: Record<string, string> },
  method: "GET" | "POST" | "PUT" | "DELETE",
  suffix: string,
  payload?: Record<string, unknown>,
) {
  return b.server.app.inject({
    method,
    url: `/v1/sessions/${session.id}${suffix}`,
    headers: session.auth,
    ...(payload !== undefined ? { payload } : {}),
  });
}

function events(b: Booted, sessionId: string): RunEvent[] {
  return b.server.registry.get(sessionId)!.buffer.replay(0).entries.map((e) => e.event);
}

describe("creating a session", () => {
  it("creates an empty workspace session, answers its resume secret once and stores only its hash", async () => {
    const b = await boot();
    const s = await create(b);

    const record = await b.store.store.get(s.id);
    expect(record).toMatchObject({
      workspace: "ws-1",
      owner: { kind: "secret", secretHash: resumeSecretHash(s.secret) },
      apps: [
        {
          name: "web",
          entryRelativePath: "web/telo.yaml",
          ports: [{ port: 3000, protocol: "http", transport: "tcp", exposure: "network" }],
        },
      ],
      status: "running",
    });
    expect(JSON.stringify(record)).not.toContain(s.secret);
    // The workload is created with no env: env arrives with each Run.
    expect(Object.keys(b.backend.created[0]!).sort()).toEqual(["apps", "config", "sessionId", "tokens"]);
    const doc = (await call(b, s, "GET", "")).json();
    expect(doc).toMatchObject({ sessionId: s.id, workspace: "ws-1", apps: [{ name: "web", state: "ready" }] });
    expect(doc).not.toHaveProperty("resumeSecret");
  });

  it("answers a second create for the same owner and workspace with the existing id", async () => {
    const b = await boot({
      resolveCaller: async () => ({
        caller: { kind: "owner", owner: { kind: "identity", iss: "https://id.example", sub: "u1" } },
      }),
    });
    const first = await b.server.app.inject({ method: "POST", url: "/v1/sessions", payload: { workspace: "w", apps: [] } });
    const second = await b.server.app.inject({ method: "POST", url: "/v1/sessions", payload: { workspace: "w", apps: [] } });

    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ error: "session_exists", sessionId: first.json().sessionId });
    expect(first.json()).not.toHaveProperty("resumeSecret");
  });

  it("refuses a resume secret presented on create", async () => {
    const b = await boot();
    const res = await b.server.app.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: { authorization: "Bearer someone-elses" },
      payload: { workspace: "w", apps: [] },
    });
    expect([res.statusCode, res.json().error]).toEqual([400, "resume_secret_on_create"]);
  });

  it("bounds running sessions, counting no suspended one", async () => {
    const b = await boot({ config: testConfig({ maxSessions: 1 }) });
    const s = await create(b);
    const refused = await b.server.app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: { workspace: "ws-2", apps: [] },
    });
    expect([refused.statusCode, refused.json().error]).toEqual([429, "too_many_sessions"]);

    await call(b, s, "POST", "/suspend");
    await create(b, { workspace: "ws-2" });
  });
});

describe("credentials", () => {
  it("takes the resume secret on every route: none is 401, another owner's session is the same 404 as none", async () => {
    const b = await boot();
    const s = await create(b);
    const other = await create(b, { workspace: "ws-2" });

    const missing = await b.server.app.inject({ method: "GET", url: `/v1/sessions/${s.id}` });
    const foreign = await call(b, { id: s.id, auth: other.auth }, "GET", "");
    const unknown = await call(b, { id: "nosuchsession", auth: other.auth }, "GET", "");

    expect([missing.statusCode, missing.json().error]).toEqual([401, "session_auth_required"]);
    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toEqual({ ...unknown.json(), message: `no session '${s.id}'` });
  });
});

describe("an application's host values", () => {
  const root = new Uint8Array(32).fill(7);
  const seedOf = (b: Booted, sessionId: string, app: string) =>
    b.backend.workloadOf(sessionId).runs.find((r) => r.app === app)!.run.env.TELO_HOST_SECRET_SEED;

  it("gives each application its own state directory and a seed derived from the root, over what the client sent", async () => {
    const b = await boot({ rootSecretSeed: root });
    const s = await create(b, {
      apps: [
        { name: "web", entryRelativePath: "web/telo.yaml", ports: [] },
        { name: "worker", entryRelativePath: "worker/telo.yaml", ports: [] },
      ],
    });
    const forged = { TELO_HOST_STATE_DIR: "/etc", TELO_HOST_SECRET_SEED: "x" };
    for (const app of ["web", "worker"]) {
      await call(b, s, "POST", `/apps/${app}/run`, { env: forged, io: "streams" });
    }

    const label = (app: string) => `telo/secret-seed/${s.id}/${app}`;
    const expected = (app: string) => encodeSecretSeed(deriveChildSeed(root, label(app)));
    expect(seedOf(b, s.id, "web")).toBe(expected("web"));
    expect(seedOf(b, s.id, "worker")).toBe(expected("worker"));
    expect(expected("web")).not.toBe(expected("worker"));
    const stateDirs = b.backend.workloadOf(s.id).runs.map((r) => r.run.env.TELO_HOST_STATE_DIR);
    expect(stateDirs).toEqual(["/var/lib/telo-apps/web", "/var/lib/telo-apps/worker"]);
  });

  it("delivers no seed without a root, and drops one the client sent", async () => {
    const b = await boot();
    const s = await create(b);
    await call(b, s, "POST", "/apps/web/run", { env: { TELO_HOST_SECRET_SEED: "x" }, io: "streams" });

    expect(seedOf(b, s.id, "web")).toBeUndefined();
  });
});

describe("running an app", () => {
  it("starts the app in its slot with the runner's argv and the run's env, and refuses a second Run while one is live", async () => {
    const b = await boot();
    const s = await create(b);

    const run = await call(b, s, "POST", "/apps/web/run", {
      env: { NAME: "x", TELO_CACHE_DIR: "/elsewhere" },
      io: "streams",
    });
    expect(run.statusCode).toBe(202);
    const { runId } = run.json();
    const asked = b.backend.workloadOf(s.id).runs[0]!;
    expect(asked).toEqual({
      app: "web",
      run: {
        runId,
        argv: ["telo", "run", "--watch", "--no-input", "--inspect", "127.0.0.1:9230", "--no-open", "web/telo.yaml"],
        env: { NAME: "x", TELO_HOST_STATE_DIR: "/var/lib/telo-apps/web" },
        cwd: ".",
        io: "streams",
      },
    });

    const again = await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" });
    expect([again.statusCode, again.json().error]).toEqual([409, "run_active"]);
    expect(events(b, s.id)).toContainEqual({ type: "app", app: "web", state: "running", runId });
  });

  it("stops the live run, after which the app is ready again; with none live it is a no-op", async () => {
    const b = await boot();
    const s = await create(b);
    const { runId } = (await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" })).json();

    const stop = await call(b, s, "POST", "/apps/web/stop");
    const idle = await call(b, s, "POST", "/apps/web/stop");

    expect([stop.statusCode, stop.json()]).toEqual([202, { runId }]);
    expect(idle.json()).toEqual({ runId: null });
    expect(b.backend.workloadOf(s.id).stops).toEqual([{ app: "web", runId, graceMs: 10_000 }]);
    expect(events(b, s.id)).toContainEqual({
      type: "app",
      app: "web",
      state: "ready",
      ended: { runId, signal: "SIGTERM" },
    });
  });

  it("refuses an io mode the runner does not serve", async () => {
    const b = await boot({
      capabilities: { displayName: "t", description: "", config: { schema: {} }, features: { io: ["streams"], ports: true } },
    });
    const s = await create(b);
    const res = await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" });
    expect([res.statusCode, res.json().error]).toEqual([400, "io_unsupported"]);
  });

  it("relays each run's debug stream from a fresh last-event-id, attributing the first generation to Run", async () => {
    const seen: IncomingHttpHeaders[] = [];
    const inspect = await sseServer((headers) => seen.push(headers));
    const backend = new FakeWorkloadBackend();
    backend.addresses = () => ({
      inspect: { listen: "127.0.0.1:9230", connect: (signal) => openInspectSocket("127.0.0.1", inspect.port, signal) },
      host: "127.0.0.1",
    });
    const b = await boot({ backend });
    const s = await create(b);

    for (let i = 0; i < 2; i++) {
      await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" });
      await expect.poll(() => runStarts(b, s.id).length).toBe(i + 1);
      await call(b, s, "POST", "/apps/web/stop");
    }

    expect(runStarts(b, s.id)).toEqual([
      expect.objectContaining({ generation: 1, trigger: "run" }),
      expect.objectContaining({ generation: 2, trigger: "run" }),
    ]);
    // Each process gets its own relay, which asks from the beginning.
    expect(seen.map((h) => h["last-event-id"])).toEqual([undefined, undefined]);
  });

  it("publishes an openUrl event for a relayed Kernel.OpenUrlRequested frame, once per generation", async () => {
    const urls = ["http://localhost:3000/docs/", "http://localhost:3000/docs/", "javascript:alert(1)"];
    const { b, s } = await bootEmitting(urls.map(asksFor));

    await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" });
    await expect.poll(() => events(b, s.id).filter((e) => e.type === "openUrl")).toEqual([
      { type: "openUrl", app: "web", generation: 1, url: "http://localhost:3000/docs/", reach: "port", port: 3000 },
    ]);
  });

  it("classifies a request after the routing announced before it, in arrival order, with the generation it arrived in", async () => {
    const { b, s, workload } = await bootEmitting([
      announces([3000, 4000]),
      asksFor("http://localhost:4000/"),
      asksFor("https://4000-s1.run.test/a?b#c"),
      asksFor("https://shop.example/"),
      { event: "Kernel.Stopped", payload: { exitCode: 0 } },
      { event: "Kernel.Starting", payload: {} },
    ]);
    const publish = gate();
    workload.onDeclaredPorts = async (app) => {
      await publish.opened;
      workload.served.set("https://4000-s1.run.test", 4000);
      workload.callbacks.onEndpoints(app, { added: [{ host: "", port: 4000, protocol: "tcp" }] });
    };

    await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" });
    await expect.poll(() => workload.declaredPorts).toEqual([{ app: "web", ports: [3000, 4000] }]);
    await expect.poll(() => debugUrls(b, s.id)).toHaveLength(3);
    await expect.poll(() => runStarts(b, s.id)).toHaveLength(2);
    expect(openUrls(b, s.id)).toEqual([]);

    publish.open();
    const of = { type: "openUrl", app: "web", generation: 1 };
    await expect.poll(() => openUrls(b, s.id)).toEqual([
      { ...of, url: "http://localhost:4000/", reach: "port", port: 4000 },
      { ...of, url: "https://4000-s1.run.test/a?b#c", reach: "public", port: 4000 },
      { ...of, url: "https://shop.example/", reach: "external" },
    ]);
  });

  it("judges a request by what is served when the routing before it failed", async () => {
    const { b, s, workload } = await bootEmitting([
      announces([3000, 4000]),
      asksFor("https://4000-s1.run.test/"),
      asksFor("http://localhost:3000/"),
    ]);
    workload.onDeclaredPorts = async () => {
      throw new Error("the API server is gone");
    };

    await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" });
    await expect.poll(() => openUrls(b, s.id).map((e) => e.reach)).toEqual(["external", "port"]);
  });

  it("drops a request whose run ended while it waited", async () => {
    const { b, s, workload } = await bootEmitting([announces([3000]), asksFor("http://localhost:3000/")]);
    const publish = gate();
    workload.onDeclaredPorts = () => publish.opened;

    await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" });
    await expect.poll(() => debugUrls(b, s.id)).toHaveLength(1);
    await call(b, s, "POST", "/apps/web/stop");
    publish.open();
    await settled();
    expect(openUrls(b, s.id)).toEqual([]);
  });

  describe("behind a port change that does not settle", () => {
    /** A run emitting `frames`, on a clock the test moves, whose every port change hangs. */
    async function runStuck(frames: KernelEvent[]) {
      const log = new PassThrough();
      const { b, s, workload, emit } = await bootEmitting(frames, {
        config: testConfig({ logLevel: "warn" }),
        logStream: log,
      });
      workload.onDeclaredPorts = () => new Promise(() => {});
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" });
      const asked = frames.filter((f) => f.event === "Kernel.OpenUrlRequested").length;
      await expect.poll(() => debugUrls(b, s.id)).toHaveLength(asked);
      let logged = "";
      const warnings = () => {
        logged += log.read()?.toString() ?? "";
        return logged
          .split("\n")
          .filter((line) => line.includes("has not settled"))
          .map((line) => JSON.parse(line) as { sessionId: string; app: string })
          .map(({ sessionId, app }) => ({ sessionId, app }));
      };
      return { b, s, emit, warnings };
    }

    it("publishes the requests at the bound by what is served then, in order, and a later one at once", async () => {
      const { b, s, emit, warnings } = await runStuck([
        announces([3000, 4000]),
        asksFor("https://shop.example/"),
        asksFor("http://localhost:3000/"),
      ]);
      vi.advanceTimersByTime(ROUTING_WAIT_MS - 1);
      await settled();
      expect(openUrls(b, s.id)).toEqual([]);

      vi.advanceTimersByTime(1);
      const of = { type: "openUrl", app: "web", generation: 1 };
      const held = [
        { ...of, url: "https://shop.example/", reach: "external" },
        { ...of, url: "http://localhost:3000/", reach: "port", port: 3000 },
      ];
      await expect.poll(() => openUrls(b, s.id)).toEqual(held);
      expect(warnings()).toEqual([{ sessionId: s.id, app: "web" }]);

      emit(asksFor("https://late.example/"));
      await expect.poll(() => openUrls(b, s.id)).toEqual([
        ...held,
        { ...of, url: "https://late.example/", reach: "external" },
      ]);
      expect(warnings()).toHaveLength(1);
    });

    it("holds a request behind two changes announced together no longer than one bound", async () => {
      const { b, s, warnings } = await runStuck([
        announces([3000, 4000]),
        announces([3000, 5000]),
        asksFor("https://shop.example/"),
      ]);
      vi.advanceTimersByTime(ROUTING_WAIT_MS);
      await expect.poll(() => openUrls(b, s.id)).toHaveLength(1);
      expect(warnings()).toHaveLength(2);
    });

    it("publishes nothing for a run that ended while it waited", async () => {
      const { b, s } = await runStuck([announces([3000, 4000]), asksFor("https://shop.example/")]);
      await call(b, s, "POST", "/apps/web/stop");
      vi.advanceTimersByTime(ROUTING_WAIT_MS);
      await settled();
      expect(openUrls(b, s.id)).toEqual([]);
    });
  });

  it("reports reachability of an app's ports only while it runs", async () => {
    const b = await boot();
    const s = await create(b);
    const reachability = () => events(b, s.id).filter((e) => e.type === "reachability");
    expect(reachability()).toEqual([]);

    await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" });
    await expect.poll(() => reachability()).toEqual([
      { type: "reachability", app: "web", port: 3000, state: "checking" },
    ]);
    await call(b, s, "POST", "/apps/web/stop");
    const after = reachability().length;
    await new Promise((r) => setTimeout(r, 50));
    expect(reachability()).toHaveLength(after);
  });
});

describe("the session lifecycle", () => {
  it("suspends by deleting the workload and keeping the record, and resumes under the same id with apps ready", async () => {
    const b = await boot();
    const s = await create(b);
    const first = b.backend.workloadOf(s.id);

    expect((await call(b, s, "POST", "/suspend")).statusCode).toBe(202);
    expect(first.suspended).toBe(true);
    expect(await b.store.store.get(s.id)).toMatchObject({ status: "suspended", suspendedAt: expect.any(Date) });

    expect((await call(b, s, "POST", "/resume")).statusCode).toBe(202);
    await expect.poll(() => b.server.registry.get(s.id)?.status.kind).toBe("running");
    expect(b.backend.created).toHaveLength(2);
    expect(await b.store.store.get(s.id)).toMatchObject({ status: "running", suspendedAt: null });
    expect((await call(b, s, "GET", "")).json().apps).toMatchObject([{ name: "web", state: "ready" }]);
  });

  it("reports a run lost with its workload as ended, with the reason, once the app is ready again", async () => {
    const b = await boot();
    const s = await create(b);
    const { runId } = (await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" })).json();

    await call(b, s, "POST", "/suspend");
    await call(b, s, "POST", "/resume");
    await expect.poll(async () => (await call(b, s, "GET", "")).json().apps[0].state).toBe("ready");

    expect(events(b, s.id).filter((e) => e.type === "app")).toEqual([
      { type: "app", app: "web", state: "ready" },
      { type: "app", app: "web", state: "running", runId },
      { type: "app", app: "web", state: "ready", ended: { runId, reason: "the session was suspended" } },
      { type: "app", app: "web", state: "ready" },
    ]);
    expect((await call(b, s, "POST", "/apps/web/stop")).json()).toEqual({ runId: null });
    expect((await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" })).statusCode).toBe(202);
  });

  it("reports the ending the backend saw rather than one of its own", async () => {
    const b = await boot();
    const s = await create(b);
    const workload = b.backend.workloadOf(s.id);
    const { runId } = (await call(b, s, "POST", "/apps/web/run", { env: {}, io: "tty" })).json();
    workload.onSetApps = () => workload.end("web", { runId, signal: "SIGTERM" });

    await call(b, s, "PUT", "/apps", { apps: APPS });

    const ended = events(b, s.id).flatMap((e) => (e.type === "app" && e.state === "ready" && e.ended ? [e.ended] : []));
    expect(ended).toEqual([{ runId, signal: "SIGTERM" }]);
  });

  it("answers the workspace routes with the retryable session_busy while the workload is removed or replaced", async () => {
    const b = await boot({ agent: AGENT });
    const s = await create(b);
    const workload = b.backend.workloadOf(s.id);
    let finish: () => void = () => undefined;
    const held = () => new Promise<void>((resolve) => (finish = resolve));
    const gone = async () => {
      throw new WorkloadUnreachable("the session's containers are being replaced");
    };
    Object.assign(workload.workspace, { tree: gone, readFile: gone, apply: gone });
    const answers = async () => {
      const all = await Promise.all([
        call(b, s, "GET", "/workspace"),
        call(b, s, "GET", "/workspace/file?path=a.txt"),
        call(b, s, "POST", "/workspace", { delete: ["a.txt"] }),
      ]);
      return all.map((res) => [res.statusCode, res.json().error]);
    };
    const busy = [
      [409, "session_busy"],
      [409, "session_busy"],
      [409, "session_busy"],
    ];

    const setAgent = workload.setAgent.bind(workload);
    workload.setAgent = async (...args) => {
      await held();
      await setAgent(...args);
    };
    const changing = call(b, s, "PUT", "/agent", { name: AGENT_NAME });
    await expect.poll(() => b.server.registry.get(s.id)?.busy).toBe("agent");
    expect(await answers()).toEqual(busy);

    // What the workspace itself answered is no replacement, whatever is going on.
    const answered = {
      tree: async () => {
        throw new Error("workspace GET /workspace failed: 500 disk full");
      },
      readFile: async () => {
        throw new SessionRefusal(404, "not_found", "no such file");
      },
      apply: gone,
    };
    Object.assign(workload.workspace, answered);
    expect((await call(b, s, "GET", "/workspace")).statusCode).toBe(500);
    expect((await call(b, s, "GET", "/workspace/file?path=a.txt")).statusCode).toBe(404);

    // A write that never reached the workload costs no reload: past the limit of
    // them, the first one that does is still taken.
    for (let i = 0; i < 40; i++) {
      const res = await call(b, s, "POST", "/workspace", { delete: ["a.txt"] });
      expect([res.statusCode, res.json().error]).toEqual([409, "session_busy"]);
    }
    finish();
    await changing;
    Object.assign(workload.workspace, { apply: async () => ({ written: 0, deleted: 1 }) });
    expect((await call(b, s, "POST", "/workspace", { delete: ["a.txt"] })).statusCode).toBe(200);
    Object.assign(workload.workspace, { tree: gone, readFile: gone, apply: gone });

    // With nothing in progress, a failing workspace is an error of its own.
    expect((await call(b, s, "GET", "/workspace")).statusCode).toBe(500);

    workload.suspend = held;
    const suspending = call(b, s, "POST", "/suspend");
    await expect.poll(() => b.server.registry.get(s.id)?.busy).toBe("suspending");
    expect(await answers()).toEqual(busy);
    finish();
    await suspending;
  });

  it("suspends a session idle for the idle window, and not one a client is attached to", async () => {
    let now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now });
    const b = await boot({ config: testConfig({ sessions: { ...testConfig().sessions, idleMs: 1000 } }) });
    const idle = await create(b);
    const watched = await create(b, { workspace: "ws-2" });
    b.server.registry.addSubscriber(watched.id);
    for (const id of [idle.id, watched.id]) b.server.registry.get(id)!.idleSince = now;

    vi.setSystemTime((now += 1000));
    await b.server.lifecycle.tick();

    expect(b.server.registry.get(idle.id)!.status.kind).toBe("suspended");
    expect(b.server.registry.get(watched.id)!.status.kind).toBe("running");
  });

  it("suspends a session past its running limit even with a client attached", async () => {
    let now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now });
    const b = await boot({ config: testConfig({ sessions: { ...testConfig().sessions, maxRunningSeconds: 60 } }) });
    const s = await create(b);
    b.server.registry.addSubscriber(s.id);
    b.server.registry.get(s.id)!.runningSince = now;

    vi.setSystemTime((now += 59_000));
    await b.server.lifecycle.tick();
    expect(b.server.registry.get(s.id)!.status.kind).toBe("running");
    vi.setSystemTime((now += 1_000));
    await b.server.lifecycle.tick();
    expect(b.server.registry.get(s.id)!.status.kind).toBe("suspended");
  });

  it("purges a session suspended past retention, with its storage", async () => {
    let now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now });
    const b = await boot({ config: testConfig({ sessions: { ...testConfig().sessions, retentionMs: 5000 } }) });
    const s = await create(b);
    await call(b, s, "POST", "/suspend");

    vi.setSystemTime((now += 4999));
    await b.server.lifecycle.tick();
    expect(b.server.registry.has(s.id)).toBe(true);
    vi.setSystemTime((now += 1));
    await b.server.lifecycle.tick();

    expect(b.server.registry.has(s.id)).toBe(false);
    expect(await b.store.store.get(s.id)).toBeUndefined();
    expect(b.backend.destroyed).toEqual([s.id]);
  });

  it("deletes the workload, the storage and the record", async () => {
    const b = await boot();
    const s = await create(b);
    const res = await call(b, s, "DELETE", "");

    expect(res.statusCode).toBe(204);
    expect(b.backend.workloadOf.bind(b.backend, s.id)).toThrow();
    expect(b.backend.destroyed).toEqual([s.id]);
    expect(await b.store.store.get(s.id)).toBeUndefined();
    expect((await call(b, s, "GET", "")).statusCode).toBe(404);
  });

  it("records a workload failure, keeps the storage, and resumes from it", async () => {
    const b = await boot();
    const s = await create(b);
    const workload = b.backend.workloadOf(s.id);
    workload.callbacks.onStatus({ kind: "failed", message: "container app-web ended" });

    await expect.poll(async () => (await b.store.store.get(s.id))?.status).toBe("failed");
    expect(workload.suspended).toBe(true);
    expect(b.backend.destroyed).toEqual([]);
    expect((await call(b, s, "POST", "/resume")).statusCode).toBe(202);
    await expect.poll(() => b.server.registry.get(s.id)?.status.kind).toBe("running");
  });
});

describe("a store that refuses writes", () => {
  /** A store whose next `failures` record updates throw. */
  async function flakyStore() {
    const handle = await temporaryStore();
    const real = handle.store;
    const control = { failures: 0 };
    const flaky = Object.create(real) as typeof real;
    flaky.update = async (id, changes) => {
      if (control.failures > 0) {
        control.failures -= 1;
        throw new Error("disk I/O error");
      }
      return real.update(id, changes);
    };
    handle.store = flaky;
    booted = await bootTestServer({ storeRetryDelaysMs: [1, 1] }, handle);
    return { b: booted, control };
  }

  it("retries a failed record write", async () => {
    const { b, control } = await flakyStore();
    const s = await create(b);
    control.failures = 2;
    expect((await call(b, s, "POST", "/suspend")).statusCode).toBe(202);
    expect(await b.store.store.get(s.id)).toMatchObject({ status: "suspended" });
  });

  it("fails a session whose reported status cannot be written, with the store's error on its stream, and resumes it", async () => {
    const { b, control } = await flakyStore();
    control.failures = Infinity;
    const res = await b.server.app.inject({ method: "POST", url: "/v1/sessions", payload: { workspace: "ws-1", apps: APPS } });
    const s = { id: res.json().sessionId as string, auth: { authorization: `Bearer ${res.json().resumeSecret}` } };
    await expect.poll(() => b.server.registry.get(s.id)?.status).toEqual({
      kind: "failed",
      message: "the session record could not be written to the session store: disk I/O error",
    });
    expect(b.backend.workloads[0]!.suspended).toBe(true);
    await expect.poll(() => b.server.registry.get(s.id)?.busy).toBeNull();

    control.failures = 0;
    expect((await call(b, s, "POST", "/resume")).statusCode).toBe(202);
    await expect.poll(() => b.server.registry.get(s.id)?.status.kind).toBe("running");
  });

  it("leaves a session whose resume cannot be written failed and not busy", async () => {
    const { b, control } = await flakyStore();
    const s = await create(b);
    await call(b, s, "POST", "/suspend");
    control.failures = Infinity;

    const refused = await call(b, s, "POST", "/resume");
    expect([refused.statusCode, refused.json().error]).toEqual([500, "session_store_failed"]);
    const entry = b.server.registry.get(s.id)!;
    expect([entry.busy, entry.status.kind]).toEqual([null, "failed"]);

    control.failures = 0;
    expect((await call(b, s, "POST", "/resume")).statusCode).toBe(202);
    await expect.poll(() => b.server.registry.get(s.id)?.status.kind).toBe("running");
  });

  it("fails a session whose suspend cannot be written once its workload is gone", async () => {
    const { b, control } = await flakyStore();
    const s = await create(b);
    const workload = b.backend.workloadOf(s.id);
    control.failures = Infinity;

    const refused = await call(b, s, "POST", "/suspend");
    expect([refused.statusCode, refused.json().error]).toEqual([500, "session_store_failed"]);
    const entry = b.server.registry.get(s.id)!;
    expect([workload.suspended, entry.workload, entry.busy, entry.status.kind]).toEqual([true, null, null, "failed"]);

    control.failures = 0;
    expect((await call(b, s, "POST", "/resume")).statusCode).toBe(202);
    await expect.poll(() => b.server.registry.get(s.id)?.status.kind).toBe("running");
  });
});

describe("the app set and the agent", () => {
  it("writes a new app set to the store before the workload is recreated with it", async () => {
    const b = await boot();
    const s = await create(b);
    const workload = b.backend.workloadOf(s.id);
    let storedFirst: string[] | undefined;
    workload.onSetApps = () => {
      void b.store.store.get(s.id).then((r) => (storedFirst = r?.apps.map((a) => a.name)));
    };

    const res = await call(b, s, "PUT", "/apps", {
      apps: [{ name: "worker", entryRelativePath: "worker.yaml" }],
    });

    expect(res.statusCode).toBe(202);
    await expect.poll(() => storedFirst).toEqual(["worker"]);
    expect(workload.apps.map((a) => a.name)).toEqual(["worker"]);
    expect([...b.server.registry.get(s.id)!.apps.keys()]).toEqual(["worker"]);
  });

  it("judges telo versions when the app set is replaced", async () => {
    const backend = new FakeWorkloadBackend();
    Object.assign(backend, { supplyTelo: async () => undefined });
    const b = await boot({
      backend,
      capabilities: {
        displayName: "t",
        description: "",
        config: { schema: {} },
        features: { io: ["tty"], ports: true, teloVersions: true },
      },
    });
    const s = await create(b);
    const res = await call(b, s, "PUT", "/apps", {
      apps: [{ name: "web", entryRelativePath: "telo.yaml", telo: "0.120.0" }],
    });
    expect([res.statusCode, res.json().error]).toEqual([400, "telo_version_unavailable"]);
  });

  it("refuses an app declaring a port the backend reserves, on create and on replace", async () => {
    const backend = new FakeWorkloadBackend();
    Object.assign(backend, {
      reservedPorts: (apps: Array<{ name: string }>) =>
        apps.map((a, i) => ({ app: a.name, port: 9330 + i, protocol: "tcp", purpose: "the session supervisor" })),
    });
    const b = await boot({ backend });
    const refused = await b.server.app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: {
        workspace: "ws-1",
        apps: [...APPS, { name: "worker", entryRelativePath: "w.yaml", ports: [{ port: 9330, protocol: "tcp" }] }],
      },
    });
    expect([refused.statusCode, refused.json()]).toEqual([
      400,
      {
        error: "port_conflict",
        message:
          "app 'worker' declares tcp port 9330, which this runner reserves for the session supervisor of app 'web'",
      },
    ]);

    const s = await create(b);
    const replaced = await call(b, s, "PUT", "/apps", {
      apps: [{ name: "web", entryRelativePath: "telo.yaml", ports: [{ port: 9330, protocol: "tcp" }] }],
    });
    expect([replaced.statusCode, replaced.json().error]).toEqual([400, "port_conflict"]);
    expect(b.backend.workloadOf(s.id).apps.map((a) => a.ports)).toEqual([APPS[0]!.ports]);
  });

  it("reads a mapping without transport or exposure with the old meaning, and keeps a local port local", async () => {
    const b = await boot({});
    const s = await create(b, {
      workspace: "ws-legacy",
      apps: [
        {
          name: "web",
          entryRelativePath: "telo.yaml",
          ports: [
            { port: 3000, protocol: "tcp" },
            { port: 9090, protocol: "http", transport: "tcp", exposure: "local" },
          ],
        },
      ],
    });
    expect(b.backend.workloadOf(s.id).apps[0]!.ports).toEqual([
      { port: 3000, protocol: "http", transport: "tcp", exposure: "network" },
      { port: 9090, protocol: "http", transport: "tcp", exposure: "local" },
    ]);
  });

  it("refuses an app set larger than the backend's slots, on create and on replace", async () => {
    const backend = new FakeWorkloadBackend();
    Object.assign(backend, { maxApps: 1 });
    const b = await boot({ backend });
    const refused = await b.server.app.inject({
      method: "POST",
      url: "/v1/sessions",
      payload: { workspace: "ws-1", apps: [...APPS, { name: "worker", entryRelativePath: "w.yaml" }] },
    });
    expect([refused.statusCode, refused.json().error]).toEqual([400, "too_many_apps"]);

    const s = await create(b);
    const replaced = await call(b, s, "PUT", "/apps", {
      apps: [APPS[0]!, { name: "worker", entryRelativePath: "w.yaml" }],
    });
    expect([replaced.statusCode, replaced.json().error]).toEqual([400, "too_many_apps"]);
  });

  it("recreates the workload with the agent and a token minted for it, and removes it on null", async () => {
    const b = await boot({ agent: AGENT });
    const s = await create(b);
    const workload = b.backend.workloadOf(s.id);

    const set = await call(b, s, "PUT", "/agent", { name: AGENT_NAME });
    expect([set.statusCode, set.json()]).toEqual([202, { agent: AGENT_NAME }]);
    const token = workload.tokens.agent!;
    expect(workload.agent?.env).toEqual({ KEY: "operator", AGENT_TOKEN: token });
    await expect.poll(() => b.server.registry.get(s.id)!.status).toMatchObject({ agent: { token } });
    expect((await b.store.store.get(s.id))?.agent).toBe(AGENT_NAME);

    await call(b, s, "PUT", "/agent", { name: null });
    expect(workload.agent).toBeUndefined();
    expect((await b.store.store.get(s.id))?.agent).toBeNull();
  });
});

describe("boot", () => {
  it("adopts a running session's workload and its live run, suspends one whose workload is gone, and sweeps sparing known sessions", async () => {
    const store = await temporaryStore();
    const first = await bootTestServer({}, store);
    const kept = await create(first);
    const lost = await create(first, { workspace: "ws-2" });
    const parked = await create(first, { workspace: "ws-3" });
    await call(first, parked, "POST", "/suspend");
    await first.server.app.close();

    const backend = new FakeWorkloadBackend();
    backend.adoptable.set(kept.id, { tokens: {}, live: { web: "run-1" } });
    booted = await bootTestServer({ backend }, store);

    const registry = booted.server.registry;
    expect(registry.get(kept.id)!.status.kind).toBe("running");
    expect(registry.get(kept.id)!.apps.get("web")).toMatchObject({ state: "running", run: { runId: "run-1" } });
    expect(registry.get(lost.id)!.status.kind).toBe("suspended");
    expect(await store.store.get(lost.id)).toMatchObject({ status: "suspended" });
    expect(backend.reaped).toEqual([
      { known: new Set([kept.id, lost.id, parked.id]), live: new Set([kept.id]) },
    ]);
    // The adopted run is stoppable.
    await call(booted, kept, "POST", "/apps/web/stop");
    expect(backend.workloadOf(kept.id).stops).toMatchObject([{ app: "web", runId: "run-1" }]);
  });

  it("suspends every running session over a backend that cannot adopt", async () => {
    const store = await temporaryStore();
    const first = await bootTestServer({}, store);
    const s = await create(first);
    await first.server.app.close();

    const backend = new FakeWorkloadBackend();
    backend.adopt = undefined;
    booted = await bootTestServer({ backend }, store);
    expect(booted.server.registry.get(s.id)!.status.kind).toBe("suspended");
  });

  it("detaches every workload on close and stops nothing", async () => {
    const b = await boot();
    const s = await create(b);
    const workload = b.backend.workloadOf(s.id);
    await b.server.app.close();
    expect([workload.detached, workload.suspended]).toEqual([true, false]);
    expect((await b.store.store.get(s.id))?.status).toBe("running");
  });
});

describe("the byte channel", () => {
  it("takes only a single-use ticket bound to the session and the app", async () => {
    const b = await boot();
    const s = await create(b);
    await b.server.app.listen({ port: 0, host: "127.0.0.1" });
    const base = `ws://127.0.0.1:${(b.server.app.server.address() as AddressInfo).port}/v1/sessions/${s.id}/io`;

    const unknown = await call(b, s, "POST", "/io-tickets", { app: "nope" });
    expect(unknown.statusCode).toBe(404);
    const minted = await call(b, s, "POST", "/io-tickets", { app: "web" });
    expect(minted.statusCode).toBe(201);
    const { ticket } = minted.json();

    expect(await closeCode(base)).toBe(4401);
    const first = await firstMessage(`${base}?ticket=${ticket}`);
    expect(JSON.parse(first)).toMatchObject({ type: "seq", app: "web" });
    expect(await closeCode(`${base}?ticket=${ticket}`)).toBe(4403);
  });
});

function runStarts(b: Booted, sessionId: string) {
  return events(b, sessionId).filter((e) => e.type === "run" && e.phase === "started");
}

/** A session whose app, once run, emits these kernel events after `Kernel.Starting`,
 *  and more through `emit`. */
async function bootEmitting(frames: KernelEvent[], deps: Parameters<typeof bootTestServer>[0] = {}) {
  const inspect = await sseServer(() => undefined, frames);
  const backend = new FakeWorkloadBackend();
  backend.addresses = () => ({
    inspect: { listen: "127.0.0.1:9230", connect: (signal) => openInspectSocket("127.0.0.1", inspect.port, signal) },
    host: "127.0.0.1",
  });
  const b = await boot({ ...deps, backend });
  const s = await create(b);
  return { b, s, workload: backend.workloadOf(s.id), emit: inspect.emit };
}

interface KernelEvent {
  event: string;
  payload: unknown;
}

function asksFor(url: string): KernelEvent {
  return { event: "Kernel.OpenUrlRequested", payload: { url } };
}

function announces(ports: number[]): KernelEvent {
  return { event: "Kernel.PortsResolved", payload: { ports: ports.map((port) => ({ port, protocol: "tcp" })) } };
}

function openUrls(b: Booted, sessionId: string) {
  return events(b, sessionId).filter((e) => e.type === "openUrl");
}

/** The open requests relayed as debug frames, so already accepted. */
function debugUrls(b: Booted, sessionId: string) {
  return events(b, sessionId).filter(
    (e) => e.type === "debug" && (e.frame as { event?: string }).event === "Kernel.OpenUrlRequested",
  );
}

/** A promise the test opens. */
function gate(): { opened: Promise<void>; open(): void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/** An inspect endpoint that answers each connection with one `Kernel.Starting`. */
async function sseServer(
  onConnect: (headers: IncomingHttpHeaders) => void,
  frames: KernelEvent[] = [],
): Promise<{ port: number; emit: (frame: KernelEvent) => void }> {
  let emit: (frame: KernelEvent) => void = () => {
    throw new Error("nothing is connected to the inspect endpoint");
  };
  const server: Server = createServer((req, res) => {
    onConnect(req.headers);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      `id: 7\nevent: debug\ndata: ${JSON.stringify({
        kind: "event",
        timestamp: "2026-01-01T00:00:00.000Z",
        event: "Kernel.Starting",
        payload: {},
      })}\n\n`,
    );
    let id = 8;
    emit = (frame) => {
      res.write(
        `id: ${id++}\nevent: debug\ndata: ${JSON.stringify({
          kind: "event",
          timestamp: "2026-01-01T00:00:00.000Z",
          ...frame,
        })}\n\n`,
      );
    };
    frames.forEach((frame) => emit(frame));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { port: (server.address() as AddressInfo).port, emit: (frame) => emit(frame) };
}

function closeCode(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.on("close", (code) => resolve(code));
    socket.on("error", reject);
  });
}

function firstMessage(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.on("message", (data) => {
      resolve(data.toString());
      socket.close();
    });
    socket.on("close", (code) => reject(new Error(`closed ${code}`)));
    socket.on("error", reject);
  });
}
