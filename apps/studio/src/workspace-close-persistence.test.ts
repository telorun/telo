import { beforeEach, describe, expect, it } from "vitest";
import { INITIAL_STATE } from "./editor-state";
import type { Workspace } from "./model";
import { forgetWorkspaceRoot, loadClosedWorkspaceView, loadPersistedState, saveState } from "./storage";
import { LOCAL_PREFIXES } from "./storage-keys";

/** A closed workspace stays closed across a reload. Two things pull the other
 *  way and both are deliberate: a workspace-less state keeps the last root, and
 *  a browser-stored workspace is found again by its files. */

const open = { ...INITIAL_STATE, workspace: { rootDir: "/workspace" } as Workspace };

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(`${LOCAL_PREFIXES.workspace}/workspace/apps/demo/telo.yaml`, "x");
});

describe("closing a workspace", () => {
  it("is reopened on reload while it was merely left open", () => {
    saveState(open);
    expect(loadPersistedState()?.rootDir).toBe("/workspace");
  });

  it("is found by its files when no root was ever recorded", () => {
    expect(loadPersistedState()?.rootDir).toBe("/workspace");
  });

  it("is not reopened after the user closed it", () => {
    saveState(open);
    forgetWorkspaceRoot();
    expect(loadPersistedState()?.rootDir).toBeNull();
  });

  it("stays closed through the workspace-less save that follows the close", () => {
    saveState(open);
    forgetWorkspaceRoot();
    saveState(INITIAL_STATE);
    expect(loadPersistedState()?.rootDir).toBeNull();
  });

  it("is reopened again once the user opens it after a close", () => {
    forgetWorkspaceRoot();
    saveState(open);
    saveState(INITIAL_STATE);
    expect(loadPersistedState()?.rootDir).toBe("/workspace");
  });
});

describe("the tabs of a closed workspace", () => {
  const tabs = [
    { type: "module", path: "/workspace/cli/telo.yaml" },
    { type: "module", path: "/workspace/todos/telo.yaml" },
    { type: "module", path: "/workspace/lib/telo.yaml" },
  ] as const;
  const withTabs = { ...open, openTabs: [...tabs], activeTabId: tabs[1].path, activeModulePath: tabs[1].path };

  it("come back, in order with the same one active, when that workspace is opened again", () => {
    saveState(withTabs);
    forgetWorkspaceRoot();
    saveState(INITIAL_STATE);

    expect(loadClosedWorkspaceView("/workspace")).toMatchObject({
      openTabs: tabs,
      activeTabId: tabs[1].path,
      activeModulePath: tabs[1].path,
    });
  });

  it("are not offered to another workspace", () => {
    saveState(withTabs);
    forgetWorkspaceRoot();

    expect(loadClosedWorkspaceView("/elsewhere")).toBeNull();
  });
});
