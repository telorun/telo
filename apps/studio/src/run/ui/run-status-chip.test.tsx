import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";

import type { RunEvent } from "../types";
import { RunProvider, useRun } from "../context";
import { FakeRunner, emptyBridge, fakeIdentity } from "../__tests__/fake-runner";
import { RunStatusChip } from "./RunStatusChip";

const APP = "/workspace/a/telo.yaml";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

/** The record a page reloaded onto a session adopts from its history: run
 *  `run-1` of app `a`, its generation ending as `outcome`, its process exiting 0. */
async function replayed(outcome: RunEvent) {
  const runner = new FakeRunner();
  await runner.connection.createSession(
    { workspace: "device:1", apps: [{ name: "a", entryRelativePath: "a/telo.yaml" }] },
    { credentials: fakeIdentity("ada", runner.address).credentials(runner.address) },
  );
  const fake = runner.sessions.get("s1")!;
  fake.emit({ type: "status", status: { kind: "running" } });
  fake.emit({ type: "app", app: "a", state: "ready" });
  fake.emit({ type: "app", app: "a", state: "running", runId: "run-1" });
  fake.emit({ type: "run", app: "a", generation: 1, phase: "started", trigger: "run" });
  fake.emit(outcome);
  fake.emit({ type: "app", app: "a", state: "ready", ended: { runId: "run-1", code: 0 } });

  const { result } = renderHook(() => useRun(), {
    wrapper: ({ children }: { children: ReactNode }) => <RunProvider>{children}</RunProvider>,
  });
  act(() => {
    result.current.setDesiredApps({
      settled: true,
      versioned: false,
      apps: [{ appPath: APP, spec: { name: "a", entryRelativePath: "a/telo.yaml" } }],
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
  await waitFor(() => expect(result.current.selectedRunForApp(APP)?.status.kind).toBe("exited"));
  const record = result.current.selectedRunForApp(APP)!;
  expect(record.adopted).toBe(true);
  return record;
}

it("says a run whose generation failed failed, though its process exited 0", async () => {
  render(<RunStatusChip run={await replayed({ type: "run", app: "a", generation: 1, phase: "failed", reason: "ERR_PORT_IN_USE" })} />);
  expect(screen.getByText("Failed").getAttribute("data-tooltip")).toBe("ERR_PORT_IN_USE");
});

it("says a run whose generation exited 0 exited 0", async () => {
  render(<RunStatusChip run={await replayed({ type: "run", app: "a", generation: 1, phase: "completed", code: 0 })} />);
  expect(screen.getByText("Exited 0")).toBeTruthy();
});
