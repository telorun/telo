import { describe, expect, it, vi } from "vitest";

import type { WorkspaceBridge } from "../../agent/types";
import type { SessionControlPlane } from "../session-control-plane";
import { WorkspaceSession } from "../workspace-session";
import type { BoundSessionEntry } from "../workspace-session-entry";
import { RunnerRefusal, type RunEvent } from "../types";
import { FakeRunner, app, emptyBridge, settle } from "./fake-runner";

function open(
  runner: FakeRunner,
  mode: "agent" | "manual",
  entry: BoundSessionEntry = { mode, workspace: "device:1", controlPlane: { address: runner.address } },
  controlPlane: SessionControlPlane = runner.controlPlane(),
  bridge: WorkspaceBridge = emptyBridge,
) {
  const saved: BoundSessionEntry[] = [];
  const reruns: string[] = [];
  const lost: string[] = [];
  const events: RunEvent[] = [];
  const failed: string[] = [];
  const session = new WorkspaceSession({
    workspaceKey: "/ws",
    entry,
    controlPlane,
    mode,
    termsAccepted: () => true,
    saveEntry: (next) => saved.push(next),
    bridge,
    listener: { changed() {}, event: (e) => events.push(e), runLost: (_app, runId) => lost.push(runId), rerun: (name) => reruns.push(name), syncFailed: (reason) => failed.push(reason) },
  });
  return { session, saved, reruns, lost, events, failed };
}

describe("a workspace's session", () => {
  it("is created once its app set settles, with the agent in Agent mode, for the signed-in account, and its id is kept", async () => {
    const runner = new FakeRunner();
    const { session, saved } = open(runner, "agent");
    void session.open();
    await settle();
    expect(runner.creates).toEqual([]);

    session.setDesired([app("api", [3000])], true, false);
    await settle();

    expect(runner.creates).toEqual([{ workspace: "device:1", apps: [app("api", [3000])], agent: "authoring-agent" }]);
    expect(saved.at(-1)).toEqual({ mode: "agent", workspace: "device:1", controlPlane: { address: "https://cp.test" }, sessionId: "s1" });
    expect(runner.owners.get("s1")).toBe("ada");
    expect(session.state.phase).toBe("live");
  });

  it("holds an app-set change while an agent turn runs, and applies it when the turn ends", async () => {
    const runner = new FakeRunner();
    const { session } = open(runner, "agent");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.up();
    await settle();

    session.setTurnActive(true);
    session.setDesired([app("api"), app("worker")], true, false);
    await settle();
    expect(fake.setAppsCalls).toEqual([]);
    expect(session.state.appSet.pending).toBe("turn");

    session.setTurnActive(false);
    await settle();
    expect(fake.setAppsCalls).toEqual([[app("api"), app("worker")]]);
  });

  it("applies an app-set change at once in Manual mode, where no agent runs a turn", async () => {
    const runner = new FakeRunner();
    const { session } = open(runner, "manual");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    expect(runner.creates[0]?.agent).toBeUndefined();
    fake.up();
    await settle();

    session.setTurnActive(true);
    session.setDesired([app("api"), app("worker")], true, false);
    await settle();
    expect(fake.setAppsCalls).toEqual([[app("api"), app("worker")]]);
  });

  it("runs an app the session does not hold yet once the set is applied and its container is ready", async () => {
    const runner = new FakeRunner();
    const { session } = open(runner, "agent");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.up();
    await settle();
    session.setTurnActive(true);
    session.setDesired([app("api"), app("worker")], true, false);

    const started = vi.fn();
    void session.run("worker", { env: { A: "1" }, io: "tty" }).then(started);
    await settle();
    expect(session.state.waiting.get("worker")).toBe("turn");
    expect(fake.runCalls).toEqual([]);

    session.setTurnActive(false);
    await settle();
    expect(fake.runCalls).toEqual([]);
    fake.emit({ type: "app", app: "worker", state: "ready" });
    await settle();
    expect(fake.runCalls).toEqual([{ app: "worker", request: { env: { A: "1" }, io: "tty" } }]);
    expect(started).toHaveBeenCalledWith("run-1");
  });

  it("asks for a run again for each app that was running when the pod was recreated", async () => {
    const runner = new FakeRunner();
    const { session, reruns } = open(runner, "manual");
    session.setDesired([app("api"), app("job")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.up();
    await settle();
    await session.run("api", { env: {}, io: "tty" });

    session.setDesired([app("api"), app("job"), app("worker")], true, false);
    await settle();
    expect(reruns).toEqual([]);
    // The new pod comes up: each app reports ready with no run ending.
    for (const name of ["api", "job", "worker"]) fake.emit({ type: "app", app: name, state: "ready" });
    await settle();
    expect(reruns).toEqual(["api"]);
  });

  /** A session whose app `api` runs `run-1`, left by a page that was then
   *  reloaded: the stored entry the next page opens it with. */
  async function runningBeforeReload(runner: FakeRunner) {
    const first = open(runner, "manual");
    first.session.setDesired([app("api")], true, false);
    await first.session.open();
    runner.sessions.get("s1")!.up();
    await settle();
    await first.session.run("api", { env: {}, io: "tty" });
    first.session.dispose();
    return { stored: first.saved.at(-1)!, fake: runner.sessions.get("s1")! };
  }

  it("starts nothing again after a set change the runner kept a run through, whatever its replayed history says", async () => {
    const runner = new FakeRunner();
    const { stored, fake } = await runningBeforeReload(runner);
    // A runner that keeps an unchanged app's run, reporting no ending.
    fake.setApps = async (apps) => {
      fake.setAppsCalls.push(apps);
      fake.apps = apps;
    };

    const reloaded = open(runner, "manual", stored);
    reloaded.session.setDesired([app("api", [8080])], true, false);
    await reloaded.session.open();
    await settle();

    expect(fake.setAppsCalls).toEqual([[app("api", [8080])]]);
    expect(reloaded.reruns).toEqual([]);
    expect(fake.runCalls).toHaveLength(1);
  });

  it("settles a Run of an app running a run live before the reload as that run", async () => {
    const runner = new FakeRunner();
    const { stored, fake } = await runningBeforeReload(runner);

    const reloaded = open(runner, "manual", stored);
    reloaded.session.setDesired([app("api")], true, false);
    await reloaded.session.open();
    await settle();

    expect(await reloaded.session.run("api", { env: {}, io: "tty" })).toBe("run-1");
    expect(reloaded.session.wasJoined("run-1")).toBe(true);
    expect(fake.runCalls).toHaveLength(1);
  });

  it("starts a Run pressed after Stop once the stopped run's slot is ready, not as the stopped run", async () => {
    const runner = new FakeRunner();
    const { session } = open(runner, "manual");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.up();
    await settle();
    await session.run("api", { env: {}, io: "tty" });
    // The runner answers the Stop before it reports the run's ending.
    fake.stopApp = async (name) => {
      fake.stopCalls.push(name);
      return "run-1";
    };
    await session.stop("api");

    const started = session.run("api", { env: {}, io: "tty" });
    await settle();
    expect(session.state.waiting.get("api")).toBe("app");
    fake.emit({ type: "app", app: "api", state: "ready", ended: { runId: "run-1", signal: "SIGTERM" } });
    expect(await started).toBe("run-2");
  });

  it("is created again when the stored one is gone, and resumed when it was suspended", async () => {
    const runner = new FakeRunner();
    const first = open(runner, "manual");
    first.session.setDesired([app("api")], true, false);
    await first.session.open();
    const stored = first.saved.at(-1)!;
    runner.sessions.get("s1")!.status = { kind: "suspended" };

    const again = open(runner, "manual", stored);
    again.session.setDesired([app("api")], true, false);
    await again.session.open();
    expect(runner.creates).toHaveLength(1);
    expect(runner.sessions.get("s1")!.status.kind).toBe("starting");

    runner.drop("s1");
    const third = open(runner, "manual", stored);
    third.session.setDesired([app("api")], true, false);
    await third.session.open();
    expect(runner.creates).toHaveLength(2);
    expect(third.saved.at(-1)?.sessionId).toBe("s2");
  });

  it("finds, resumes and follows its stored session before the app set settles, and starts a waiting Run once it has", async () => {
    const runner = new FakeRunner();
    const first = open(runner, "manual");
    first.session.setDesired([app("api")], true, false);
    await first.session.open();
    const fake = runner.sessions.get("s1")!;
    fake.status = { kind: "suspended" };

    const reloaded = open(runner, "manual", first.saved.at(-1)!);
    const started = reloaded.session.run("api", { env: {}, io: "tty" });
    await reloaded.session.open();
    expect(reloaded.session.state).toMatchObject({ phase: "live", sessionId: "s1" });
    expect(fake.resumes).toBe(1);
    fake.up();
    await settle();
    expect(reloaded.events).toContainEqual({ type: "status", status: { kind: "running" } });
    expect(reloaded.session.state.waiting.get("api")).toBe("app-set");

    reloaded.session.setDesired([app("api")], true, false);
    expect(await started).toBe("run-1");
    expect(runner.creates).toHaveLength(1);
  });

  it("contacts nothing while no one is signed in to its control plane, and says so", async () => {
    const runner = new FakeRunner();
    const { session } = open(runner, "manual", undefined, runner.controlPlane(null, "Acme"));
    session.setDesired([app("api")], true, false);
    await session.open();
    expect(runner.connects).toBe(0);
    expect(session.state).toMatchObject({ phase: "signed-out", problem: "Sign in to Acme to run this workspace." });
  });

  it("offers to start anew when the session's target no longer takes sessions, deleting the stranded one", async () => {
    const runner = new FakeRunner();
    const first = open(runner, "manual");
    first.session.setDesired([app("api")], true, false);
    await first.session.open();
    const stranded = runner.sessions.get("s1")!;
    stranded.status = { kind: "suspended" };
    stranded.resumeRefusal = new RunnerRefusal(409, "session_target_unavailable", "eu-1 no longer takes sessions.");

    const again = open(runner, "manual", first.saved.at(-1)!);
    again.session.setDesired([app("api")], true, false);
    await again.session.open();
    expect(again.session.state).toMatchObject({ phase: "failed", problem: "eu-1 no longer takes sessions.", targetUnavailable: true });

    await again.session.startAnew();
    expect(stranded.deleted).toBe(true);
    expect(runner.creates).toHaveLength(2);
    expect(again.session.state).toMatchObject({ phase: "live", sessionId: "s2", targetUnavailable: false });
  });

  it("reads each applied app's debug stream while the front serves it, and closes it when the session stops running", async () => {
    const runner = new FakeRunner();
    const { session, events } = open(runner, "manual");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.emit({ type: "status", status: { kind: "running", sessionUrl: "https://s1.apps.test", sessionFeatures: ["workspace"] } });
    await settle();
    expect(fake.debugStreams.size).toBe(0);

    fake.emit({
      type: "status",
      status: { kind: "running", sessionUrl: "https://s1.apps.test", sessionFeatures: ["workspace", "io", "debug"] },
    });
    await settle();
    expect(fake.debugStreams.size).toBe(0);
    fake.emit({ type: "status", status: { kind: "suspended" } });
    fake.emit({
      type: "status",
      status: { kind: "running", sessionUrl: "https://s1.apps.test", sessionFeatures: ["workspace", "io", "debug"] },
    });
    await settle();
    expect(fake.debugStreams.size).toBe(0);
    fake.emit({ type: "app", app: "api", state: "ready" });
    await settle();
    const frame = { kind: "event", timestamp: "2026-12-06T10:15:02Z" } as never;
    fake.debugStreams.get("api")!(frame);
    expect(events.at(-1)).toEqual({ type: "debug", app: "api", frame });

    fake.emit({ type: "status", status: { kind: "suspended" } });
    await settle();
    expect(fake.debugStreams.size).toBe(0);
  });

  it("keeps the debug streams closed while the session's origin is not routed, and opens them once it is", async () => {
    const runner = new FakeRunner();
    const { session } = open(runner, "manual");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.emit({ type: "app", app: "api", state: "ready" });
    fake.emit({
      type: "status",
      status: { kind: "running", sessionUrl: "https://s1.apps.test", sessionFeatures: ["workspace", "io", "debug"] },
    });
    await settle();
    expect(fake.debugStreams.has("api")).toBe(true);

    fake.emit({ type: "route", host: "s1.apps.test", state: "pending", reason: "The session router is not started yet." });
    await settle();
    expect(fake.debugStreams.has("api")).toBe(false);

    fake.emit({ type: "route", host: "s1.apps.test", state: "programmed" });
    await settle();
    expect(fake.debugStreams.has("api")).toBe(true);
  });

  it("opens a debug stream the front does not serve now again at the next event, saying nothing, and reports any other ending in words", async () => {
    const runner = new FakeRunner();
    const { session, failed } = open(runner, "manual");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.emit({ type: "app", app: "api", state: "ready" });
    fake.emit({
      type: "status",
      status: { kind: "running", sessionUrl: "https://s1.apps.test", sessionFeatures: ["workspace", "io", "debug"] },
    });
    await settle();
    fake.debugStreams.get("api")!({ kind: "event", timestamp: "2026-12-06T10:15:02Z" } as never);

    // Served, then answered `404 host_unrouted`: not an ending.
    const first = fake.debugClosers.get("api")!;
    first("Nothing is routed at this host.", true);
    await settle();
    expect(failed).toEqual([]);
    expect(fake.debugClosers.get("api")).toBe(first);

    fake.emit({ type: "route", host: "s1.apps.test", state: "programmed" });
    await settle();
    expect(fake.debugClosers.get("api")).not.toBe(first);

    fake.debugClosers.get("api")!("The debug stream of 'api' failed: boom.");
    await settle();
    expect(failed).toEqual(["The debug stream of 'api' ended: The debug stream of 'api' failed: boom."]);
  });

  it("leaves a suspended session suspended on open when resume is manual, and wakes it for a Run", async () => {
    const runner = new FakeRunner();
    const first = open(runner, "manual");
    first.session.setDesired([app("api")], true, false);
    await first.session.open();
    const stored = first.saved.at(-1)!;
    runner.sessions.get("s1")!.status = { kind: "suspended" };

    const again = open(runner, "manual", { ...stored, resume: "manual" });
    again.session.setDesired([app("api")], true, false);
    await again.session.open();

    expect(again.session.state.phase).toBe("live");
    expect(again.session.state.status?.kind).toBe("suspended");
    expect(runner.sessions.get("s1")!.status.kind).toBe("suspended");

    void again.session.run("api", { env: {}, io: "tty" } as never);
    await settle();
    expect(runner.sessions.get("s1")!.status.kind).toBe("starting");
  });

  it("sends one resume for a reload's open and a Run waiting on it, whatever the replayed history says", async () => {
    const runner = new FakeRunner();
    const first = open(runner, "manual");
    first.session.setDesired([app("api")], true, false);
    await first.session.open();
    const fake = runner.sessions.get("s1")!;
    fake.up();
    await settle();
    await first.session.suspend();

    const reloaded = open(runner, "manual", first.saved.at(-1)!);
    reloaded.session.setDesired([app("api")], true, false);
    const started = reloaded.session.run("api", { env: {}, io: "tty" });
    await reloaded.session.open();
    await settle();
    expect(fake.resumes).toBe(1);
    expect(reloaded.session.state.waiting.get("api")).toBe("session");

    fake.up();
    expect(await started).toBe("run-1");
    expect(fake.resumes).toBe(1);
  });

  it.each(["starting", "running"] as const)(
    "keeps a Run waiting when its resume is answered not_suspended because the session is %s, and starts it",
    async (state) => {
      const runner = new FakeRunner();
      const first = open(runner, "manual");
      first.session.setDesired([app("api")], true, false);
      await first.session.open();
      const fake = runner.sessions.get("s1")!;
      fake.status = { kind: "suspended" };
      first.session.dispose();

      const again = open(runner, "manual", { ...first.saved.at(-1)!, resume: "manual" });
      again.session.setDesired([app("api")], true, false);
      await again.session.open();
      fake.resumedElsewhere = state;
      const started = again.session.run("api", { env: {}, io: "tty" });
      await settle();
      expect(fake.resumes).toBe(1);

      if (state === "starting") {
        expect(again.session.state.waiting.get("api")).toBe("session");
        fake.up();
      }
      expect(await started).toBe("run-1");
      expect(fake.resumes).toBe(1);
    },
  );

  it("does not read the workspace on a replayed running status while the runner reports the session starting", async () => {
    const runner = new FakeRunner();
    let snapshots = 0;
    const counting: WorkspaceBridge = {
      ...emptyBridge,
      snapshot: async () => {
        snapshots += 1;
        return emptyBridge.snapshot();
      },
    };
    const { session } = open(runner, "manual", undefined, undefined, counting);
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    for (const listener of [...(fake as unknown as { listeners: Set<(e: unknown) => void> }).listeners]) listener({ type: "status", status: { kind: "running" } });
    await settle();
    expect(snapshots).toBe(0);
    expect(session.state.status?.kind).toBe("starting");

    fake.up();
    await settle();
    expect(snapshots).toBe(1);
  });

  it("tries a failed push once, not in a loop, and tries again only on a write or a retry", async () => {
    const runner = new FakeRunner();
    let snapshots = 0;
    const failing: WorkspaceBridge = {
      ...emptyBridge,
      snapshot: async () => {
        snapshots += 1;
        throw new Error("disk gone");
      },
    };
    const { session } = open(runner, "manual", undefined, undefined, failing);
    session.setDesired([app("api")], true, false);
    await session.open();
    runner.sessions.get("s1")!.up();
    await settle();

    expect(snapshots).toBe(1);
    expect(session.state.syncProblem).toContain("disk gone");

    await settle();
    expect(snapshots).toBe(1);

    session.sync();
    await settle();
    expect(snapshots).toBe(2);
    expect(session.state.syncProblem).toContain("disk gone");
  });

  it("suspends a session still starting when it is let go, so it does not stay up on the runner", async () => {
    const runner = new FakeRunner();
    const { session } = open(runner, "manual");
    session.setDesired([app("api")], true, false);
    await session.open();
    expect(runner.sessions.get("s1")!.status.kind).toBe("starting");

    await session.suspend();
    expect(runner.sessions.get("s1")!.status.kind).toBe("suspended");
  });

  it("is refused, saying why, where the sign-in may not be sent to the address it is reached on", async () => {
    const runner = new FakeRunner();
    runner.capabilities = {
      ...runner.capabilities,
      identity: { resource: "https://other.test", authorization_servers: ["https://cp.test"], dpop_bound_access_tokens_required: true, dpop_signing_alg_values_supported: ["ES256"] },
    };
    const { session } = open(runner, "manual");
    session.setDesired([app("api")], true, false);
    await session.open();
    expect(session.state.phase).toBe("failed");
    expect(session.state.problem).toContain("(https://other.test) does not match the address Studio connects to (https://cp.test)");
    expect(runner.creates).toEqual([]);
  });

  it("reads the capabilities once connected, since the local stack says nothing before it is up", async () => {
    const runner = new FakeRunner();
    let up = false;
    const capabilities = runner.connection.capabilities;
    runner.connection.capabilities = async () => (up ? capabilities() : null);
    const reached = runner.controlPlane();
    const { session } = open(runner, "agent", undefined, {
      ...reached,
      connect: async () => {
        up = true;
        return reached.connect!();
      },
    });
    session.setDesired([app("api")], true, false);
    await session.open();

    expect(session.state.capabilities).toEqual(runner.capabilities);
    expect(session.state.agentOffered).toBe(true);
    expect(runner.creates[0]?.agent).toBe("authoring-agent");
  });

  it("is created only with a set that names telo versions exactly when the runner takes them", async () => {
    const runner = new FakeRunner();
    runner.capabilities = { ...runner.capabilities, features: { ...runner.capabilities.features, teloVersions: true } };
    const { session } = open(runner, "manual");
    session.setDesired([app("api")], true, false);
    void session.open();
    await settle();
    expect(runner.creates).toEqual([]);

    const versioned = { ...app("api"), telo: "0.123.0" };
    session.setDesired([versioned], true, true);
    await settle();
    expect(runner.creates.map((c) => c.apps)).toEqual([[versioned]]);
  });

  it("sends a change the runner answered session_busy again only after a delay", async () => {
    vi.useFakeTimers();
    try {
      const runner = new FakeRunner();
      const { session } = open(runner, "manual");
      session.setDesired([app("api")], true, false);
      await session.open();
      const fake = runner.sessions.get("s1")!;
      fake.up();
      await vi.advanceTimersByTimeAsync(0);
      const setApps = fake.setApps.bind(fake);
      let busy = true;
      fake.setApps = async (apps) => {
        fake.setAppsCalls.push(apps);
        if (busy) throw new RunnerRefusal(409, "session_busy", "the session is busy");
        await setApps(apps);
      };

      session.setDesired([app("api"), app("worker")], true, false);
      await vi.advanceTimersByTimeAsync(100);
      expect(fake.setAppsCalls).toHaveLength(1);

      busy = false;
      await vi.advanceTimersByTimeAsync(250);
      expect(fake.setAppsCalls).toHaveLength(3);
      expect(session.state.applied).toEqual(new Set(["api", "worker"]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes an app's plain ready as the end of what a set change replaced there", async () => {
    const runner = new FakeRunner();
    const { session, lost } = open(runner, "manual");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.up();
    await settle();
    const runId = await session.run("api", { env: {}, io: "tty" });
    // A runner that reports the new slot and no ending.
    fake.setApps = async (apps) => {
      fake.apps = apps;
    };
    session.setDesired([app("api"), app("worker")], true, false);
    await settle();
    fake.emit({ type: "app", app: "api", state: "ready" });
    fake.emit({ type: "app", app: "api", state: "ready", ended: { runId, signal: "SIGTERM" } });
    expect(lost).toEqual([]);
  });

  it("syncs again by itself when the runner answered session_busy while its workload was replaced", async () => {
    vi.useFakeTimers();
    try {
      const runner = new FakeRunner();
      const { session } = open(runner, "manual");
      session.setDesired([app("api")], true, false);
      await session.open();
      const fake = runner.sessions.get("s1")!;
      let reads = 0;
      fake.workspaceTree = async () => {
        if (++reads === 1) throw new RunnerRefusal(409, "session_busy", "the workload is being replaced");
        return [];
      };
      fake.up();
      await vi.advanceTimersByTimeAsync(100);
      expect([reads, session.state.syncProblem]).toEqual([1, null]);

      const started = vi.fn();
      void session.run("api", { env: {}, io: "tty" }).then(started);
      await vi.advanceTimersByTimeAsync(250);
      expect(reads).toBe(2);
      expect(started).toHaveBeenCalledWith("run-1");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a session whose status carries no agentStatus by its agent address, as an older server sends it", async () => {
    const runner = new FakeRunner();
    const { session } = open(runner, "agent");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.up();
    await settle();
    expect(session.state.agentView).toMatchObject({ state: "starting", notice: null });

    fake.emit({ type: "status", status: { kind: "running", agent: { host: "h", port: 1, protocol: "tcp" } } });
    await settle();
    expect(session.state.agentView).toMatchObject({ state: "available" });
  });

  it("reports an unavailable agent while the session keeps running, and Retry starts it fresh under its current name", async () => {
    const runner = new FakeRunner();
    const { session } = open(runner, "agent");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.up();
    fake.emit({
      type: "status",
      status: {
        kind: "running",
        agentStatus: { state: "unavailable", restarts: 2, code: "agent_exited", reason: "it exited." },
      },
    });
    await settle();

    expect(session.state.agentView).toEqual({
      state: "unavailable",
      restarts: 2,
      notice: "The agent stopped: it exited. It is started again automatically. Your apps keep running without it.",
      retryable: true,
    });
    expect(session.state.status?.kind).toBe("running");

    await session.retryAgent();
    expect(fake.agent).toBe("authoring-agent");
    expect(session.state.agentView).toBeNull();
  });

  it("says why a running session in Agent mode has no agent when its change was refused", async () => {
    const runner = new FakeRunner();
    const { session } = open(runner, "manual");
    session.setDesired([app("api")], true, false);
    await session.open();
    const fake = runner.sessions.get("s1")!;
    fake.setAgent = async () => {
      throw new RunnerRefusal(409, "agent_busy", "the session is changing");
    };
    fake.up();
    await settle();

    session.setMode("agent");
    await settle();
    expect(session.state.agentUnavailable).toBe("The session's agent could not be changed: the session is changing");
  });
});
