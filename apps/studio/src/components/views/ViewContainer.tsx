import { Lock } from "lucide-react";
import { useEffect } from "react";
import { getModuleFiles, summarizeFiles } from "../../diagnostics-aggregate";
import type { ModuleKind, ViewId } from "../../model";
import { RunBar, RunDock, useRun } from "../../run";
import { DiagnosticBadge } from "../diagnostics/DiagnosticBadge";
import { RegionErrorBoundary } from "../RegionErrorBoundary";
import { CloudView } from "./cloud/CloudView";
import { useDiagnosticsState } from "../diagnostics/DiagnosticsContext";
import { OutlineView } from "./outline/OutlineView";
import { RunConfigView } from "./run/RunConfigView";
import { SourceView } from "./source/SourceView";
import { TopologyView } from "./topology/TopologyView";
import type { ViewProps } from "./types";

interface ViewContainerProps {
  activeView: ViewId;
  onChangeView: (view: ViewId) => void;
  viewProps: ViewProps;
}

interface TabEntry {
  id: ViewId;
  label: string;
  /** If true, hidden when the active module is a Library. */
  applicationOnly?: boolean;
  /** If true, hidden unless a Telo Cloud project is open. */
  cloudOnly?: boolean;
}

const VIEW_TABS: TabEntry[] = [
  { id: "topology", label: "Graph" },
  { id: "outline", label: "Outline" },
  { id: "run", label: "Variables", applicationOnly: true },
  { id: "cloud", label: "Cloud", applicationOnly: true, cloudOnly: true },
  { id: "source", label: "Source" },
];

function isTabVisible(tab: TabEntry, kind: ModuleKind, cloudOpen: boolean): boolean {
  if (tab.applicationOnly && kind !== "Application") return false;
  if (tab.cloudOnly && !cloudOpen) return false;
  return true;
}

/** Views that are edit surfaces: while the agent holds the workspace they get a
 *  pointer-blocking overlay. The Outline only lists and navigates, so it stays
 *  interactive, and Source handles its own Monaco read-only mode. */
const OVERLAY_LOCKED_VIEWS: ReadonlySet<ViewId> = new Set<ViewId>(["topology", "run"]);

export function ViewContainer({ activeView, onChangeView, viewProps }: ViewContainerProps) {
  const kind = viewProps.viewData.manifest.kind;
  const visibleTabs = VIEW_TABS.filter((t) => isTabVisible(t, kind, viewProps.cloud !== null));
  // Module-wide rollup surfaced on the Source tab — the same dot + count the
  // sidebar shows per module, since Source is where you go to fix diagnostics.
  const diagState = useDiagnosticsState();
  const sourceSummary = summarizeFiles(diagState, getModuleFiles(viewProps.viewData.manifest));
  // If the active view is hidden (e.g. "run" while viewing a Library), render
  // nothing — Editor is expected to reset activeView when this happens, but we
  // guard here so a stale state doesn't crash the canvas.
  const renderedView = visibleTabs.some((t) => t.id === activeView) ? activeView : null;
  // The Cloud view is remembered per workspace, and a workspace is not always
  // a Cloud project: one that is no longer offered gives way to the graph.
  const cloudViewGone = activeView === "cloud" && renderedView === null;
  useEffect(() => {
    if (cloudViewGone) onChangeView("topology");
  }, [cloudViewGone, onChangeView]);

  const { dockFillsPane } = useRun();
  const appPath = viewProps.run.appPath;
  // A maximized dock takes the whole pane; the view strip above it stays, so the
  // module — and the way back — never leave the screen. Whether it does is the
  // run context's answer, not this component's: the dock renders nothing when
  // the app has nothing to show, and hiding the views against a second reading
  // of "maximized" is what left the pane blank after a Clear.
  const dockMaximized = appPath !== null && dockFillsPane(appPath);
  const openRunTab = () => onChangeView("run");

  return (
    <div className="flex h-full flex-1 flex-col overflow-hidden">
      {/* Wraps: a pane too narrow for both gives the run controls a row of their own. */}
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-1 border-b border-zinc-200 bg-white px-3 py-1 dark:border-zinc-800 dark:bg-zinc-950">
        {visibleTabs.map((tab) => (
          <div key={tab.id} className="flex items-center">
            <button
              onClick={() => onChangeView(tab.id)}
              className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                activeView === tab.id
                  ? "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
                  : "text-zinc-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-200"
              }`}
            >
              {tab.label}
            </button>
            {tab.id === "source" && <DiagnosticBadge summary={sourceSummary} size="sm" />}
          </div>
        ))}
        {appPath && (
          <div className="ml-auto min-w-0">
            <RunBar
              appPath={appPath}
              runnerName={viewProps.run.runnerName}
              onRun={viewProps.run.onRun}
              onOpenSettings={viewProps.run.onOpenSettings}
            />
          </div>
        )}
      </div>

      {/* Remote modules get their own banner above the view tabs (Editor), so
       *  only the agent lock is announced here. */}
      {(viewProps.readOnlyReason === "agent" || viewProps.readOnlyReason === "cloud") && (
        <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-amber-200 bg-amber-50 px-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          <Lock className="size-3 shrink-0" />
          {viewProps.readOnlyReason === "agent"
            ? "Editing is paused while the agent is working."
            : "Editing is paused while the workspace is updated."}
        </div>
      )}

      <div className={`relative flex-1 overflow-hidden ${dockMaximized ? "hidden" : "flex"}`}>
        {/* Per view, so a view that fails leaves the tab strip — and with it
            the Source view, where the cause is usually fixed — in reach. */}
        <RegionErrorBoundary
          region="view"
          resetKey={`${viewProps.viewData.manifest.filePath}#${renderedView}`}
        >
          {renderedView === "topology" && <TopologyView {...viewProps} />}
          {renderedView === "outline" && <OutlineView {...viewProps} />}
          {renderedView === "source" && <SourceView {...viewProps} />}
          {renderedView === "cloud" && viewProps.cloud && (
            <CloudView
              name={viewProps.viewData.manifest.metadata.name}
              modulePath={viewProps.cloud.modulePath}
            />
          )}
          {renderedView === "run" && (
            <RunConfigView
              manifest={viewProps.viewData.manifest}
              viewModelStatus={viewProps.viewModelStatus}
              environment={viewProps.environment}
              readOnly={viewProps.readOnly}
            />
          )}
        </RegionErrorBoundary>
        {viewProps.readOnly && renderedView && OVERLAY_LOCKED_VIEWS.has(renderedView) && (
          <div
            aria-hidden
            className="absolute inset-0 z-10 cursor-not-allowed bg-white/40 dark:bg-zinc-950/40"
          />
        )}
      </div>

      {appPath && (
        <RegionErrorBoundary
          region="run dock"
          resetKey={appPath}
          className="h-32 flex-none border-t border-zinc-200 dark:border-zinc-800"
        >
          <RunDock
            appPath={appPath}
            appName={viewProps.viewData.manifest.metadata.name}
            editedTelo={viewProps.run.editedTelo}
            onOpenConfig={openRunTab}
          />
        </RegionErrorBoundary>
      )}
    </div>
  );
}
