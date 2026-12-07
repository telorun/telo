import { beforeEach, describe, expect, it } from "vitest";

import { LOCAL_PREFIXES } from "../../storage-keys";
import {
  forgetSessionsOn,
  loadWorkspaceSessionEntry,
  saveWorkspaceSessionEntry,
  withControlPlane,
  withMode,
} from "../workspace-session-entry";

const ACME = "https://cp.acme.test";

beforeEach(() => localStorage.clear());

function store(raw: unknown): void {
  localStorage.setItem(`${LOCAL_PREFIXES.session}/ws`, typeof raw === "string" ? raw : JSON.stringify(raw));
}

describe("a workspace's session entry", () => {
  it("is kept per workspace under telo-studio:session:v2:<workspaceKey>", () => {
    saveWorkspaceSessionEntry("/ws", { mode: "manual", workspace: "device:x", controlPlane: { address: ACME }, sessionId: "s1" });
    expect(localStorage.getItem("telo-studio:session:v2:/ws")).not.toBeNull();
    expect(loadWorkspaceSessionEntry("/ws", false)).toEqual({
      mode: "manual",
      workspace: "device:x",
      controlPlane: { address: ACME },
      sessionId: "s1",
    });
    expect(loadWorkspaceSessionEntry("/other", false)).toBeNull();
  });

  it("refuses Edit only with a control plane, a session without one, This computer on the web, and an address not written the one way", () => {
    const refused = [
      "{",
      null,
      { mode: "device", workspace: "w", controlPlane: { address: ACME } },
      { mode: "agent", workspace: "w" },
      { mode: "manual", workspace: "w", sessionId: "s1" },
      { mode: "agent", workspace: "w", controlPlane: { address: `${ACME}/` } },
      { mode: "agent", workspace: "w", controlPlane: { address: ACME, local: true } },
      { mode: "agent", workspace: "w", controlPlane: { address: ACME }, owner: undefined, sessionId: 3 },
    ];
    for (const raw of refused) {
      store(raw === null ? "null" : raw);
      expect(loadWorkspaceSessionEntry("/ws", true)).toBeNull();
    }
    store({ mode: "agent", workspace: "w", controlPlane: { local: true } });
    expect(loadWorkspaceSessionEntry("/ws", false)).toBeNull();
    expect(loadWorkspaceSessionEntry("/ws", true)).toEqual({ mode: "agent", workspace: "w", controlPlane: { local: true } });
  });

  it("forgets, on a sign-out, the session of every workspace bound to that control plane and no other", () => {
    saveWorkspaceSessionEntry("/a", { mode: "agent", workspace: "a", controlPlane: { address: ACME }, sessionId: "s1" });
    saveWorkspaceSessionEntry("/b", { mode: "agent", workspace: "b", controlPlane: { local: true }, sessionId: "s2" });
    forgetSessionsOn({ address: ACME }, true);
    expect(loadWorkspaceSessionEntry("/a", true)).toEqual({ mode: "agent", workspace: "a", controlPlane: { address: ACME } });
    expect(loadWorkspaceSessionEntry("/b", true)).toMatchObject({ sessionId: "s2" });
  });

  it("drops the session id when it moves to another control plane, and the binding in Edit only", () => {
    const entry = { mode: "manual" as const, workspace: "w", controlPlane: { address: ACME }, sessionId: "s1", resume: "manual" as const };
    expect(withControlPlane(entry, { local: true })).toEqual({ mode: "manual", workspace: "w", controlPlane: { local: true }, resume: "manual" });
    expect(withControlPlane(entry, { address: ACME })).toBe(entry);
    expect(withMode(entry, "device", null)).toEqual({ mode: "device", workspace: "w" });
    expect(withMode({ mode: "device", workspace: "w" }, "agent", { local: true })).toEqual({
      mode: "agent",
      workspace: "w",
      controlPlane: { local: true },
    });
  });
});
