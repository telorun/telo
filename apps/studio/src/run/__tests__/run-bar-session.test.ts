import { describe, expect, it } from "vitest";

import { runBarShowsSession } from "../ui/SessionStatusChip";
import type { WorkspaceSessionState } from "../workspace-session";

function session(kind: "starting" | "running" | "suspended"): WorkspaceSessionState {
  return { phase: "live", status: { kind }, problem: null, progress: null } as unknown as WorkspaceSessionState;
}

describe("which chip says the session's status", () => {
  it("is the run bar's while the session is not up and no run is live", () => {
    expect(runBarShowsSession(session("starting"), false)).toBe(true);
    expect(runBarShowsSession(session("suspended"), false)).toBe(true);
  });

  it("is the workspace header's for a running session, and beside a live run", () => {
    expect(runBarShowsSession(session("running"), false)).toBe(false);
    expect(runBarShowsSession(session("starting"), true)).toBe(false);
  });
});
