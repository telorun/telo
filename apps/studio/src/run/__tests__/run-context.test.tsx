import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { RunProvider, useRun, type WorkspaceBinding } from "../context";
import { FakeRunner, emptyBridge, fakeIdentity, settle } from "./fake-runner";

const APP_A = "/workspace/a/telo.yaml";
const APP_B = "/workspace/b/telo.yaml";

function wrapper({ children }: { children: ReactNode }) {
  return <RunProvider>{children}</RunProvider>;
}

/** Bind the provider to a workspace holding apps `a` and `b` on a fake runner,
 *  and bring the session up. */
async function bound(run: () => ReturnType<typeof useRun>) {
  const runner = new FakeRunner();
  const binding: WorkspaceBinding = {
    workspaceKey: "/workspace",
    entry: { mode: "manual", workspace: "device:1", controlPlane: { address: runner.address } },
    mode: "manual",
    controlPlane: runner.controlPlane(),
    termsAccepted: () => true,
    saveEntry: () => undefined,
    bridge: emptyBridge,
    prepareRun: async () => ({ env: {}, io: "tty" }),
  };
  act(() => {
    run().setDesiredApps({
      settled: true,
      versioned: false,
      apps: [
        { appPath: APP_A, spec: { name: "a", entryRelativePath: "a/telo.yaml" } },
        { appPath: APP_B, spec: { name: "b", entryRelativePath: "b/telo.yaml" } },
      ],
    });
    run().bindWorkspace(binding);
  });
  await waitFor(() => expect(runner.sessions.get("s1")).toBeDefined());
  await waitFor(() => expect(run().session?.phase).toBe("live"));
  const fake = runner.sessions.get("s1")!;
  act(() => fake.up());
  return { runner, fake };
}

async function runApp(run: () => ReturnType<typeof useRun>, appPath: string) {
  await act(async () => {
    await run().runApp(appPath, { env: {}, io: "tty" });
  });
}

describe("run state is keyed by Application", () => {
  beforeEach(() => localStorage.clear());

  it("opens only the run app's dock, and leaves the other app's closed", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    await bound(() => result.current);

    expect(result.current.dockForApp(APP_A).open).toBe(false);
    await runApp(() => result.current, APP_A);

    expect(result.current.dockForApp(APP_A).open).toBe(true);
    expect(result.current.dockForApp(APP_B).open).toBe(false);
  });

  it("queues no second start while a Run waits for the engine's analysis, and Stop ends the wait", () => {
    const { result } = renderHook(() => useRun(), { wrapper });

    let wait: ReturnType<typeof result.current.beginRunWait> = null;
    act(() => {
      wait = result.current.beginRunWait(APP_A, "analysis");
    });
    expect(result.current.runWaitFor(APP_A)).toBe("analysis");
    expect(result.current.dockHasContent(APP_A)).toBe(true);
    expect(result.current.dockForApp(APP_A).open).toBe(true);
    expect(result.current.runWaitFor(APP_B)).toBeNull();
    act(() => {
      expect(result.current.beginRunWait(APP_A, "analysis")).toBeNull();
    });

    act(() => result.current.cancelRunWait(APP_A));
    expect(wait!.signal.aborted).toBe(true);
    act(() => wait!.end());
    expect(result.current.runWaitFor(APP_A)).toBeNull();
  });

  it("keeps each app's dock height independent", () => {
    const { result } = renderHook(() => useRun(), { wrapper });

    act(() => result.current.setDockHeight(APP_A, 420));
    act(() => result.current.setDockHeight(APP_B, 200));

    expect(result.current.dockForApp(APP_A).height).toBe(420);
    expect(result.current.dockForApp(APP_B).height).toBe(200);
  });

  it("refuses to shrink a dock below its minimum", () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    act(() => result.current.setDockHeight(APP_A, 10));
    expect(result.current.dockForApp(APP_A).height).toBeGreaterThanOrEqual(160);
  });

  it("shows the app's live run without anything selecting it", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    await bound(() => result.current);

    await runApp(() => result.current, APP_A);

    await waitFor(() => expect(result.current.selectedRunForApp(APP_A)?.runId).toBe("run-1"));
    expect(result.current.selectedRunForApp(APP_A)?.status.kind).toBe("running");
    expect(result.current.selectedRunForApp(APP_B)).toBeNull();
  });

  it("holds a blocker against the app that could not start, not the window", () => {
    const { result } = renderHook(() => useRun(), { wrapper });

    act(() =>
      result.current.showBlocker(APP_A, {
        kind: "missing-config",
        entries: [{ name: "region", envVar: "REGION", secret: false }],
      }),
    );

    expect(result.current.blockerForApp(APP_A)?.kind).toBe("missing-config");
    expect(result.current.blockerForApp(APP_B)).toBeNull();
    // A blocker is what opens the dock — it answers "what happened when I
    // pressed Run" in the same place the output would have gone.
    expect(result.current.dockForApp(APP_A).open).toBe(true);

    act(() => result.current.clearBlocker(APP_A));
    expect(result.current.blockerForApp(APP_A)).toBeNull();
  });

  it("keeps a run live while another app is run", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    await bound(() => result.current);

    await runApp(() => result.current, APP_A);
    await runApp(() => result.current, APP_B);

    await waitFor(() => expect(result.current.liveRunForApp(APP_B)?.runId).toBe("run-2"));
    expect(result.current.liveRunForApp(APP_A)?.runId).toBe("run-1");
  });

  it("stamps a run this page started with the time it started", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    await bound(() => result.current);
    const before = Date.now();
    await runApp(() => result.current, APP_A);

    expect(result.current.runsForApp(APP_A)[0]?.startedAt).toBeGreaterThanOrEqual(before);
  });

  it("reads a run Stop ended as stopped", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { fake } = await bound(() => result.current);
    await runApp(() => result.current, APP_A);
    const run = result.current.liveRunForApp(APP_A)!;

    await act(async () => {
      await result.current.stopRun(run.id);
    });

    expect(fake.stopCalls).toEqual(["a"]);
    expect(result.current.runsForApp(APP_A)[0]?.status).toEqual({ kind: "stopped" });
  });
});

describe("an Application that no longer exists", () => {
  beforeEach(() => localStorage.clear());

  it("has its live run stopped and its runs dropped, leaving the other app's alone", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { fake } = await bound(() => result.current);
    await runApp(() => result.current, APP_A);
    await runApp(() => result.current, APP_B);
    await waitFor(() => expect(result.current.liveRunForApp(APP_A)?.status.kind).toBe("running"));

    await act(async () => {
      result.current.forgetApp(APP_A);
    });

    // A run left going for a deleted app is a process nothing in the editor
    // can reach.
    expect(fake.stopCalls).toEqual(["a"]);
    expect(result.current.runsForApp(APP_A)).toEqual([]);
    expect(result.current.liveRunForApp(APP_A)).toBeNull();
    expect(result.current.dockForApp(APP_A).open).toBe(false);
    expect(result.current.liveRunForApp(APP_B)?.runId).toBe("run-2");
  });

  it("ends a run whose session was suspended and resumed, and offers Run again", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { fake } = await bound(() => result.current);
    await runApp(() => result.current, APP_A);

    act(() => fake.emit({ type: "status", status: { kind: "suspended" } }));
    const ended = { kind: "ended", reason: "the session was restarted" };
    expect(result.current.runsForApp(APP_A)[0]?.status).toEqual(ended);

    // The runner's account of the same ending, as the app is ready again.
    act(() => {
      fake.emit({ type: "status", status: { kind: "starting" } });
      fake.emit({ type: "status", status: { kind: "running" } });
      fake.emit({ type: "app", app: "a", state: "ready", ended: { runId: "run-1", reason: "the session was suspended" } });
      fake.emit({ type: "app", app: "a", state: "ready" });
    });
    expect(result.current.runsForApp(APP_A)[0]?.status).toEqual(ended);
    expect(result.current.liveRunForApp(APP_A)).toBeNull();
  });

  it("ends a run of a replayed stream whose app is ready again without having said so", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { fake } = await bound(() => result.current);

    act(() => {
      fake.emit({ type: "app", app: "a", state: "running", runId: "before-the-reload" });
      fake.emit({ type: "run", app: "a", generation: 1, phase: "failed", reason: "the session was suspended" });
      fake.emit({ type: "app", app: "a", state: "ready" });
    });

    expect(result.current.runsForApp(APP_A)[0]?.status).toEqual({ kind: "ended", reason: "the session was restarted" });
  });

  it("reads a run the session's own app-set change ended as ended, not failed", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    await bound(() => result.current);
    await runApp(() => result.current, APP_A);

    await act(async () => {
      result.current.setDesiredApps({
        settled: true,
        versioned: false,
        apps: [
          { appPath: APP_A, spec: { name: "a", entryRelativePath: "a/telo.yaml" } },
          { appPath: APP_B, spec: { name: "b", entryRelativePath: "b/other.yaml" } },
        ],
      });
      await settle();
    });

    expect(result.current.runsForApp(APP_A)[0]?.status).toEqual({ kind: "ended", reason: "the session was restarted" });
  });

  it("settles a run Stop finds is not live on the runner", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { fake } = await bound(() => result.current);
    await runApp(() => result.current, APP_A);
    fake.dropRun("a");

    await act(async () => {
      await result.current.stopRun(result.current.liveRunForApp(APP_A)!.id);
    });

    expect(result.current.liveRunForApp(APP_A)).toBeNull();
    expect(result.current.runsForApp(APP_A)[0]?.status).toEqual({ kind: "ended", reason: "the session no longer runs it" });
  });
});

describe("a run live before a reload", () => {
  beforeEach(() => localStorage.clear());

  /** A session whose app `a` runs `run-1` with its debug stream served at the
   *  front, as the page before the reload left it; and the reloaded page bound
   *  to it. */
  async function reload(run: () => ReturnType<typeof useRun>) {
    const runner = new FakeRunner();
    await runner.connection.createSession(
      { workspace: "device:1", apps: [{ name: "a", entryRelativePath: "a/telo.yaml" }] },
      { credentials: fakeIdentity("ada", runner.address).credentials(runner.address) },
    );
    const fake = runner.sessions.get("s1")!;
    fake.emit({ type: "status", status: { kind: "running", sessionUrl: "https://s1.apps.test", sessionFeatures: ["workspace", "io", "debug"] } });
    fake.emit({ type: "app", app: "a", state: "ready" });
    fake.emit({ type: "app", app: "a", state: "running", runId: "run-1" });
    fake.emit({ type: "run", app: "a", generation: 1, phase: "started", trigger: "run" });
    act(() => {
      run().setDesiredApps({
        settled: true,
        versioned: false,
        apps: [{ appPath: APP_A, spec: { name: "a", entryRelativePath: "a/telo.yaml" } }],
      });
      run().bindWorkspace({
        workspaceKey: "/workspace",
        entry: { mode: "manual", workspace: "device:1", controlPlane: { address: runner.address }, sessionId: "s1" },
        mode: "manual",
        controlPlane: runner.controlPlane(),
        termsAccepted: () => true,
        saveEntry: () => undefined,
        bridge: emptyBridge,
        prepareRun: async () => ({ env: {}, io: "tty" }),
      });
    });
    return fake;
  }

  async function reloaded(run: () => ReturnType<typeof useRun>) {
    const fake = await reload(run);
    await waitFor(() => expect(run().liveRunForApp(APP_A)?.hasTerminal).toBe(true));
    return { fake };
  }

  it("is shown as the app's live run, with its output and its debug stream", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { fake } = await reloaded(() => result.current);

    const shown = result.current.selectedRunForApp(APP_A)!;
    expect(shown).toMatchObject({ runId: "run-1", status: { kind: "running" }, adopted: true });
    expect(result.current.runsForApp(APP_A)).toHaveLength(1);
    expect(fake.ioOpens).toEqual([{ app: "a", fromSeq: 0 }]);
    act(() => fake.debugStreams.get("a")!({ kind: "event", timestamp: "2026-12-06T10:15:02Z" } as never));
    expect(result.current.selectedRunForApp(APP_A)?.debugFrames).toHaveLength(1);
  });

  it("has no start time, since this page did not see it start", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    await reloaded(() => result.current);

    expect(result.current.selectedRunForApp(APP_A)?.startedAt).toBeNull();
  });

  it("is the one record Stop settles, as the runner reports it", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { fake } = await reloaded(() => result.current);

    await act(async () => {
      await result.current.stopRun(result.current.liveRunForApp(APP_A)!.id);
      await settle();
    });

    expect(fake.stopCalls).toEqual(["a"]);
    expect(result.current.liveRunForApp(APP_A)).toBeNull();
    expect(result.current.runsForApp(APP_A).map((r) => r.status)).toEqual([{ kind: "stopped" }]);
    expect(result.current.selectedRunForApp(APP_A)?.runId).toBe("run-1");
    expect(fake.runCalls).toEqual([]);
  });

  it("is shown once the app set settles, though the session's history arrived before it", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const runner = new FakeRunner();
    await runner.connection.createSession(
      { workspace: "device:1", apps: [{ name: "a", entryRelativePath: "a/telo.yaml" }] },
      { credentials: fakeIdentity("ada", runner.address).credentials(runner.address) },
    );
    const fake = runner.sessions.get("s1")!;
    fake.up();
    fake.emit({ type: "app", app: "a", state: "running", runId: "run-1" });
    act(() =>
      result.current.bindWorkspace({
        workspaceKey: "/workspace",
        entry: { mode: "manual", workspace: "device:1", controlPlane: { address: runner.address }, sessionId: "s1" },
        mode: "manual",
        controlPlane: runner.controlPlane(),
        termsAccepted: () => true,
        saveEntry: () => undefined,
        bridge: emptyBridge,
        prepareRun: async () => ({ env: {}, io: "tty" }),
      }),
    );
    await waitFor(() => expect(result.current.session?.slots.get("a")).toEqual({ state: "running", runId: "run-1" }));

    act(() =>
      result.current.setDesiredApps({
        settled: true,
        versioned: false,
        apps: [{ appPath: APP_A, spec: { name: "a", entryRelativePath: "a/telo.yaml" } }],
      }),
    );

    expect(result.current.runsForApp(APP_A).map((r) => `${r.runId} ${r.status.kind} ${r.adopted}`)).toEqual(["run-1 running true"]);
  });

  it("is what a Run pressed before the session came up shows, starting nothing", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const fake = await reload(() => result.current);
    expect(result.current.session?.phase).toBe("connecting");

    await runApp(() => result.current, APP_A);

    expect(fake.runCalls).toEqual([]);
    expect(result.current.runsForApp(APP_A)).toHaveLength(1);
    expect(result.current.selectedRunForApp(APP_A)).toMatchObject({ runId: "run-1", status: { kind: "running" } });
  });
});

describe("a Run pressed while the session comes up", () => {
  beforeEach(() => localStorage.clear());

  it("is never taken for a run the session's replayed history names", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const runner = new FakeRunner();
    await runner.connection.createSession(
      { workspace: "device:1", apps: [{ name: "a", entryRelativePath: "a/telo.yaml" }] },
      { credentials: fakeIdentity("ada", runner.address).credentials(runner.address) },
    );
    const fake = runner.sessions.get("s1")!;
    fake.emit({ type: "status", status: { kind: "running" } });
    fake.emit({ type: "app", app: "a", state: "ready" });
    fake.emit({ type: "app", app: "a", state: "running", runId: "run-0" });
    fake.emit({ type: "app", app: "a", state: "ready", ended: { runId: "run-0", code: 0 } });
    act(() => {
      result.current.setDesiredApps({
        settled: true,
        versioned: false,
        apps: [{ appPath: APP_A, spec: { name: "a", entryRelativePath: "a/telo.yaml" } }],
      });
      result.current.bindWorkspace({
        workspaceKey: "/workspace",
        entry: { mode: "manual", workspace: "device:1", controlPlane: { address: runner.address }, sessionId: "s1" },
        mode: "manual",
        controlPlane: runner.controlPlane(),
        termsAccepted: () => true,
        saveEntry: () => undefined,
        bridge: emptyBridge,
        prepareRun: async () => ({ env: {}, io: "tty" }),
      });
    });

    await runApp(() => result.current, APP_A);

    await waitFor(() => expect(result.current.selectedRunForApp(APP_A)?.status.kind).toBe("running"));
    expect(result.current.selectedRunForApp(APP_A)?.runId).toBe("run-1");
    expect(result.current.runsForApp(APP_A).map((r) => `${r.runId} ${r.status.kind}`).sort()).toEqual([
      "run-0 exited",
      "run-1 running",
    ]);
  });
});

describe("a Run of an app not in the app set yet", () => {
  beforeEach(() => localStorage.clear());

  it("waits while its telo version resolves, starting once it joins the set, and only once", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { fake } = await bound(() => result.current);
    // `a`'s version is still being resolved, so the set leaves it out for now.
    act(() =>
      result.current.setDesiredApps({
        settled: false,
        versioned: false,
        apps: [{ appPath: APP_B, spec: { name: "b", entryRelativePath: "b/telo.yaml" } }],
      }),
    );
    expect(result.current.appNameOf(APP_A)).toBeNull();

    let wait: ReturnType<typeof result.current.beginRunWait> = null;
    act(() => {
      wait = result.current.beginRunWait(APP_A, "app-set");
    });
    expect(result.current.runWaitFor(APP_A)).toBe("app-set");
    act(() => {
      expect(result.current.beginRunWait(APP_A, "app-set")).toBeNull();
    });
    const joined = result.current.untilInAppSet(APP_A, wait!.signal);

    act(() =>
      result.current.setDesiredApps({
        settled: true,
        versioned: false,
        apps: [
          { appPath: APP_A, spec: { name: "a", entryRelativePath: "a/telo.yaml" } },
          { appPath: APP_B, spec: { name: "b", entryRelativePath: "b/telo.yaml" } },
        ],
      }),
    );
    expect(await joined).toBe(true);
    expect(result.current.appNameOf(APP_A)).toBe("a");
    act(() => wait!.end());
    await runApp(() => result.current, APP_A);

    expect(fake.runCalls.map((call) => call.app)).toEqual(["a"]);
    expect(result.current.runWaitFor(APP_A)).toBeNull();
  });
});

describe("the workspace's control plane", () => {
  beforeEach(() => localStorage.clear());

  function binding(runner: FakeRunner, workspaceKey: string, controlPlane = runner.controlPlane()): WorkspaceBinding {
    return {
      workspaceKey,
      entry: { mode: "manual", workspace: `device:${workspaceKey}`, controlPlane: { address: runner.address } },
      mode: "manual",
      controlPlane,
      termsAccepted: () => true,
      saveEntry: () => undefined,
      bridge: emptyBridge,
      prepareRun: async () => ({ env: {}, io: "tty" }),
    };
  }

  function desire(run: () => ReturnType<typeof useRun>) {
    run().setDesiredApps({
      settled: true,
      versioned: false,
      apps: [{ appPath: APP_A, spec: { name: "a", entryRelativePath: "a/telo.yaml" } }],
    });
  }

  it("suspends the session on the one the workspace leaves when it switches to another", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { runner, fake } = await bound(() => result.current);
    await settle();
    expect(fake.status.kind).toBe("running");

    const other = new FakeRunner("https://cp.other.test", "o");
    act(() => result.current.bindWorkspace(binding(other, "/workspace")));
    await waitFor(() => expect(other.sessions.get("o1")).toBeDefined());

    expect(fake.status.kind).toBe("suspended");
    expect(runner.creates).toHaveLength(1);
    expect(result.current.session?.controlPlaneKey).toBe("https://cp.other.test");
  });

  it("keeps the session bound after suspending it ahead of a sign-out, so Try again resumes it", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { runner, fake } = await bound(() => result.current);
    await settle();

    await act(async () => {
      await result.current.suspendSessionOn(runner.controlPlane().key);
    });
    expect(fake.status.kind).toBe("suspended");
    expect(result.current.session?.controlPlaneKey).toBe(runner.address);

    act(() => result.current.retrySession());
    await waitFor(() => expect(fake.status.kind).not.toBe("suspended"));
  });

  it("creates each workspace's sessions only on the control plane that workspace is bound to", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const cloud = new FakeRunner("https://cp.cloud.test", "c");
    const acme = new FakeRunner("https://cp.acme.test", "a");
    act(() => {
      desire(() => result.current);
      result.current.bindWorkspace(binding(cloud, "/one"));
    });
    await waitFor(() => expect(cloud.sessions.size).toBe(1));

    act(() => result.current.bindWorkspace(binding(acme, "/two")));
    await waitFor(() => expect(acme.sessions.size).toBe(1));

    expect(cloud.creates.map((c) => c.workspace)).toEqual(["device:/one"]);
    expect(acme.creates.map((c) => c.workspace)).toEqual(["device:/two"]);
    expect(cloud.connects).toBe(1);
    expect(acme.connects).toBe(1);
  });
});


describe("the workspace's session as the editor lets go of it", () => {
  beforeEach(() => localStorage.clear());

  it("is not suspended when the binding goes away for a while, as when the editor remounts, nor when the provider unmounts", async () => {
    const { result, unmount } = renderHook(() => useRun(), { wrapper });
    const { runner, fake } = await bound(() => result.current);
    await settle();

    act(() => result.current.bindWorkspace(null));
    act(() =>
      result.current.bindWorkspace({
        workspaceKey: "/workspace",
        entry: { mode: "manual", workspace: "device:1", controlPlane: { address: runner.address }, sessionId: "s1" },
        mode: "manual",
        controlPlane: runner.controlPlane(),
        termsAccepted: () => true,
        saveEntry: () => undefined,
        bridge: emptyBridge,
        prepareRun: async () => ({ env: {}, io: "tty" }),
      }),
    );
    await waitFor(() => expect(result.current.session?.status?.kind).toBe("running"));
    unmount();
    await settle();

    expect(fake.status.kind).toBe("running");
    expect(runner.creates).toHaveLength(1);
  });

  it("is suspended when the workspace closes", async () => {
    const { result } = renderHook(() => useRun(), { wrapper });
    const { fake } = await bound(() => result.current);
    await settle();

    await act(async () => {
      await result.current.closeSession();
    });

    expect(fake.status.kind).toBe("suspended");
    expect(result.current.session).toBeNull();
  });
});

describe("a cleared run history", () => {
  beforeEach(() => localStorage.clear());

  function bindTo(run: () => ReturnType<typeof useRun>, runner: FakeRunner) {
    act(() => {
      run().setDesiredApps({
        settled: true,
        versioned: false,
        apps: [{ appPath: APP_A, spec: { name: "a", entryRelativePath: "a/telo.yaml" } }],
      });
      run().bindWorkspace({
        workspaceKey: "/workspace",
        entry: { mode: "manual", workspace: "device:1", controlPlane: { address: runner.address }, sessionId: "s1" },
        mode: "manual",
        controlPlane: runner.controlPlane(),
        termsAccepted: () => true,
        saveEntry: () => undefined,
        bridge: emptyBridge,
        prepareRun: async () => ({ env: {}, io: "tty" }),
      });
    });
  }

  it("stays cleared after a reload, though the session's history replays its runs", async () => {
    const runner = new FakeRunner();
    await runner.connection.createSession(
      { workspace: "device:1", apps: [{ name: "a", entryRelativePath: "a/telo.yaml" }] },
      { credentials: fakeIdentity("ada", runner.address).credentials(runner.address) },
    );
    const fake = runner.sessions.get("s1")!;
    fake.up();
    fake.emit({ type: "app", app: "a", state: "running", runId: "run-0" });
    fake.emit({ type: "app", app: "a", state: "ready", ended: { runId: "run-0", code: 0 } });

    const before = renderHook(() => useRun(), { wrapper });
    bindTo(() => before.result.current, runner);
    await waitFor(() => expect(before.result.current.runsForApp(APP_A).map((r) => r.runId)).toEqual(["run-0"]));
    act(() => before.result.current.clearRunsForApp(APP_A));
    expect(before.result.current.runsForApp(APP_A)).toEqual([]);
    before.unmount();

    const after = renderHook(() => useRun(), { wrapper });
    bindTo(() => after.result.current, runner);
    await waitFor(() => expect(after.result.current.session?.status?.kind).toBe("running"));
    // A run the history names after the cleared one: the replay has passed it.
    act(() => fake.emit({ type: "app", app: "a", state: "running", runId: "run-1" }));
    await waitFor(() => expect(after.result.current.runsForApp(APP_A).map((r) => r.runId)).toEqual(["run-1"]));
  });
});

describe("a run the user stopped", () => {
  beforeEach(() => localStorage.clear());

  it("reads stopped after a reload, though the replay says only that a signal ended it", async () => {
    const before = renderHook(() => useRun(), { wrapper });
    const { runner } = await bound(() => before.result.current);
    await runApp(() => before.result.current, APP_A);
    await act(async () => {
      await before.result.current.stopRun(before.result.current.liveRunForApp(APP_A)!.id);
    });
    expect(before.result.current.runsForApp(APP_A)[0]?.status).toEqual({ kind: "stopped" });
    before.unmount();

    const after = renderHook(() => useRun(), { wrapper });
    act(() => {
      after.result.current.setDesiredApps({
        settled: true,
        versioned: false,
        apps: [{ appPath: APP_A, spec: { name: "a", entryRelativePath: "a/telo.yaml" } }],
      });
      after.result.current.bindWorkspace({
        workspaceKey: "/workspace",
        entry: { mode: "manual", workspace: "device:1", controlPlane: { address: runner.address }, sessionId: "s1" },
        mode: "manual",
        controlPlane: runner.controlPlane(),
        termsAccepted: () => true,
        saveEntry: () => undefined,
        bridge: emptyBridge,
        prepareRun: async () => ({ env: {}, io: "tty" }),
      });
    });

    await waitFor(() => expect(after.result.current.runsForApp(APP_A).map((r) => r.status)).toEqual([{ kind: "stopped" }]));
    expect(after.result.current.runsForApp(APP_A)[0]).toMatchObject({ runId: "run-1", adopted: true, startedAt: null });
  });
});
