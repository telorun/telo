import { describe, expect, it } from "vitest";

import { sessionRetryable, sessionUnavailableReason } from "../ui/SessionStatusChip";
import type { WorkspaceSessionState } from "../workspace-session";

function session(patch: Partial<WorkspaceSessionState>): WorkspaceSessionState {
  return { phase: "live", problem: null, status: null, ...patch } as WorkspaceSessionState;
}

describe("why a workspace's session cannot run an application", () => {
  it("is the failure to bring the session up, when the phase failed", () => {
    expect(sessionUnavailableReason(session({ phase: "failed", problem: "runner unreachable" }))).toBe("runner unreachable");
  });

  it("is the session's own failure message, when the runner reports the session failed", () => {
    expect(sessionUnavailableReason(session({ status: { kind: "failed", message: "image pull refused" } }))).toBe(
      "image pull refused",
    );
  });

  it("is null while the session can run", () => {
    expect(sessionUnavailableReason(session({ status: { kind: "running" } }))).toBeNull();
    expect(sessionUnavailableReason(session({ status: { kind: "suspended" } }))).toBeNull();
  });
});

describe("when trying the session again is offered", () => {
  it("is not offered while signed out, where Sign In is the remedy", () => {
    expect(sessionRetryable(session({ phase: "signed-out", problem: null }))).toBe(false);
  });

  it("is offered for a failed session and a failed status, not for a healthy one", () => {
    expect(sessionRetryable(session({ phase: "failed", problem: "runner unreachable" }))).toBe(true);
    expect(sessionRetryable(session({ status: { kind: "failed", message: "x" } }))).toBe(true);
    expect(sessionRetryable(session({ status: { kind: "running" } }))).toBe(false);
  });
});
