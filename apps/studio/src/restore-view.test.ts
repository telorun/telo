import { describe, expect, it } from "vitest";

import type { ParsedManifest, Workspace } from "./model";
import { restoredView } from "./restore-view";

const workspace = {
  modules: new Map(
    ["cli", "todos", "lib"].map((name) => [`/workspace/${name}/telo.yaml`, { kind: "Application" } as ParsedManifest]),
  ),
} as unknown as Workspace;

describe("restoredView", () => {
  it("opens every persisted tab in order with the same one active, dropping a module that is gone", () => {
    const view = restoredView(workspace, {
      activeModulePath: "/workspace/todos/telo.yaml",
      activeView: "run",
      openTabs: [
        { type: "module", path: "/workspace/cli/telo.yaml" },
        { type: "module", path: "/workspace/gone/telo.yaml" },
        { type: "module", path: "/workspace/todos/telo.yaml" },
        { type: "module", path: "/workspace/lib/telo.yaml" },
      ],
      activeTabId: "/workspace/todos/telo.yaml",
      expandedDirs: [],
    });

    expect(view.openTabs.map((t) => t.path)).toEqual([
      "/workspace/cli/telo.yaml",
      "/workspace/todos/telo.yaml",
      "/workspace/lib/telo.yaml",
    ]);
    expect(view).toMatchObject({ activeTabId: "/workspace/todos/telo.yaml", activeView: "run" });
  });
});
