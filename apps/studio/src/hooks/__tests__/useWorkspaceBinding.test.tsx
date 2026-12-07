import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LOCAL_PREFIXES } from "../../storage-keys";
import { saveWorkspaceSessionEntry } from "../../run/workspace-session-entry";
import type { WorkspaceBindingDefaults } from "../useWorkspaceBinding";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

import { useWorkspaceBinding } from "../useWorkspaceBinding";

const PAGE = "https://cp.page.test";
const DESKTOP: WorkspaceBindingDefaults = { ready: true, desktop: true, defaultBinding: { local: true }, pageAddress: null };
const WEB: WorkspaceBindingDefaults = { ready: true, desktop: false, defaultBinding: { address: PAGE }, pageAddress: PAGE };

describe("the open workspace's binding", () => {
  beforeEach(() => localStorage.clear());

  it("is never the previous workspace's while a switch is committed", async () => {
    saveWorkspaceSessionEntry("/a", { mode: "agent", workspace: "device:a", controlPlane: { local: true } });
    saveWorkspaceSessionEntry("/b", { mode: "device", workspace: "device:b" });
    const seen: Array<[string, unknown]> = [];
    const { rerender } = renderHook(
      ({ root }) => {
        const { entry } = useWorkspaceBinding(root, DESKTOP);
        seen.push([root, entry?.mode]);
        return entry;
      },
      { initialProps: { root: "/a" } },
    );
    await waitFor(() => expect(seen.at(-1)).toEqual(["/a", "agent"]));
    seen.length = 0;
    rerender({ root: "/b" });
    await waitFor(() => expect(seen.at(-1)).toEqual(["/b", "device"]));
    expect(seen.map(([, mode]) => mode)).not.toContain("agent");
  });

  it("is, with no question asked, Agent on This computer on the desktop and on the page's server on the web, else Edit only", async () => {
    const one = renderHook(() => useWorkspaceBinding("/one", DESKTOP));
    await waitFor(() => expect(one.result.current.entry).toMatchObject({ mode: "agent", controlPlane: { local: true } }));
    const two = renderHook(() => useWorkspaceBinding("/two", WEB));
    await waitFor(() => expect(two.result.current.entry).toMatchObject({ mode: "agent", controlPlane: { address: PAGE } }));
    const none = { ...WEB, defaultBinding: null, pageAddress: null };
    const three = renderHook(() => useWorkspaceBinding("/three", none));
    await waitFor(() => expect(three.result.current.entry).toMatchObject({ mode: "device" }));
  });

  it("is not known while the page's control plane failed to be found, and reads and rewrites nothing until it is", async () => {
    // The migration runs once per page load, so this test loads the hook afresh.
    vi.resetModules();
    const mod = await import("../useWorkspaceBinding");
    const useWorkspaceBinding = mod.useWorkspaceBinding;
    expect(mod.bindingKnown(false, "failed")).toBe(false);
    expect(mod.bindingKnown(false, "loading")).toBe(false);
    expect(mod.bindingKnown(false, "none")).toBe(true);
    expect(mod.bindingKnown(false, "ready")).toBe(true);
    expect(mod.bindingKnown(true, "failed")).toBe(true);

    const v2 = { mode: "manual", workspace: "w", controlPlane: { address: "https://elsewhere.test" }, sessionId: "s1" };
    const v1 = { mode: "agent", workspace: "w9", runner: "page-control-plane", sessionId: "s9" };
    saveWorkspaceSessionEntry("/ws", v2 as never);
    localStorage.setItem(`${LOCAL_PREFIXES.sessionV1}/old`, JSON.stringify(v1));
    const before = { ...localStorage };
    const failed: WorkspaceBindingDefaults = { ...WEB, ready: mod.bindingKnown(false, "failed"), defaultBinding: null, pageAddress: null };
    const { result, rerender } = renderHook(({ defaults }) => useWorkspaceBinding("/ws", defaults), {
      initialProps: { defaults: failed },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.entry).toBeUndefined();
    expect({ ...localStorage }).toEqual(before);

    rerender({ defaults: { ...WEB, ready: mod.bindingKnown(false, "ready") } });
    await waitFor(() => expect(result.current.entry).toMatchObject({ mode: "manual", controlPlane: { address: PAGE } }));
    expect(JSON.parse(localStorage.getItem(`${LOCAL_PREFIXES.session}/old`)!)).toEqual({
      mode: "agent",
      workspace: "w9",
      controlPlane: { address: PAGE },
      sessionId: "s9",
    });
  }, 60000);

  it("reads nothing until the build's default is known", async () => {
    expect(renderHook(() => useWorkspaceBinding("/one", { ...WEB, ready: false })).result.current.entry).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(localStorage.length).toBe(0);
  });

  it("takes the page's server on the web for an entry naming an address the page does not offer", async () => {
    saveWorkspaceSessionEntry("/ws", { mode: "manual", workspace: "w", controlPlane: { address: "https://elsewhere.test" }, sessionId: "s1" });
    const { result } = renderHook(() => useWorkspaceBinding("/ws", WEB));
    await waitFor(() =>
      expect(result.current.entry).toEqual({ mode: "manual", workspace: "w", controlPlane: { address: PAGE } }),
    );
  });
});
