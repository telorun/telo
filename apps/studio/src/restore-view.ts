import { pickInitialActiveModule } from "./editor-state";
import type { EditorTab, ViewId, Workspace } from "./model";

/** What the editor showed in a workspace when it was left: restored a page
 *  reload and a reopened closed workspace alike. */
export interface WorkspaceViewHint {
  activeModulePath: string | null;
  activeView: string;
  openTabs: EditorTab[];
  activeTabId: string | null;
  expandedDirs: string[];
}

export interface RestoredView {
  activeModulePath: string | null;
  activeView: ViewId;
  openTabs: EditorTab[];
  activeTabId: string | null;
  expandedDirs: string[];
}

/** Restores persisted tabs against a freshly-loaded workspace: drops module
 *  tabs whose module no longer exists (file tabs are kept — the FileEditor
 *  surfaces a missing file itself), ensures the active module has a tab, and
 *  picks a valid active tab. */
function restoreTabs(
  workspace: Workspace,
  persisted: { openTabs: EditorTab[]; activeTabId: string | null },
  activeModulePath: string | null,
): { openTabs: EditorTab[]; activeTabId: string | null } {
  let openTabs = persisted.openTabs.filter(
    (t) => t.type === "file" || workspace.modules.has(t.path),
  );
  if (activeModulePath && !openTabs.some((t) => t.type === "module" && t.path === activeModulePath)) {
    openTabs = [...openTabs, { type: "module", path: activeModulePath }];
  }
  const activeTabId =
    persisted.activeTabId && openTabs.some((t) => t.path === persisted.activeTabId)
      ? persisted.activeTabId
      : (activeModulePath ?? openTabs[0]?.path ?? null);
  return { openTabs, activeTabId };
}

/** The tabs, active module, view and expanded folders a loaded workspace opens
 *  with, from what was persisted of it. */
export function restoredView(workspace: Workspace, hint: WorkspaceViewHint): RestoredView {
  const activeModulePath =
    hint.activeModulePath && workspace.modules.has(hint.activeModulePath)
      ? hint.activeModulePath
      : pickInitialActiveModule(workspace);
  const activeModule = activeModulePath ? workspace.modules.get(activeModulePath) : null;
  // The Variables and Cloud views only make sense for Applications; if the
  // persisted view is one of them and the active module is a Library, fall
  // back to topology.
  const activeView = (
    (hint.activeView === "run" || hint.activeView === "cloud") && activeModule?.kind !== "Application"
      ? "topology"
      : hint.activeView || "topology"
  ) as ViewId;
  const { openTabs, activeTabId } = restoreTabs(workspace, hint, activeModulePath);
  return { activeModulePath, activeView, openTabs, activeTabId, expandedDirs: hint.expandedDirs };
}
