import { ArrowLeft } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  isModuleRootKind,
  moduleRootResource,
  MODULE_OVERVIEW_TOPOLOGY,
} from "../../../application-adapter";
import { DetailPanel } from "../../DetailPanel";
import { canDeleteSelection } from "../../resource-delete";
import type { ResolvedResourceOption, TypeKindOption } from "../../resource-schema-form/types";
import type { ViewProps } from "../types";
import { RegionErrorBoundary } from "../../RegionErrorBoundary";
import { Button } from "../../ui/button";
import { ModuleGraphView } from "./module-graph-view/ModuleGraphView";
import { extractFromDetailPanel, TemplateCanvas } from "./module-graph-view/TemplateCanvas";
import { ConfigurationPicker } from "./ConfigurationPicker";
import { ModuleBar } from "./ModuleBar";
import { PreviewNotice } from "./PreviewNotice";
import { StructuredModelNotice } from "./StructuredModelNotice";
import { useDetailPanelWidth } from "./use-detail-panel-width";
import { useJustDeleted } from "./useJustDeleted";
import type { TopologyViewProps } from "./topology-view";

/**
 * Host for the topology tab.
 *
 * **The canvas is the module graph, always.** It used to resolve a view per
 * FOCUS, so selecting a route or a step re-rooted the whole surface onto that
 * resource's own editor: the graph vanished, the panel changed under it, and the
 * way back was a breadcrumb the reader had to notice. Selecting a thing is not a
 * request to leave the place you are looking at.
 *
 * The kind-declared editors (Routes, Steps, Entries, Fields) still exist and are
 * still the right surface for a body — they render in the DETAIL PANEL, beside
 * the graph, for whatever is selected. So a click on a row now does what a click
 * on a row should: shows you that thing, where you are.
 */
export function TopologyView({
  readOnly,
  viewData,
  viewModelStatus,
  modelIsCurrent,
  onRetryViewModel,
  onPickConfiguration,
  onOpenSourceView,
  structuredModel,
  moduleGraph,
  templateGraphFor,
  isEditableModule,
  selectedResource,
  selection,
  onUpdateResource,
  onDeleteResource: deleteNow,
  onRenameResource,
  onWriteRef,
  onCreateAndLink,
  onCreateResource,
  onCreateResourceOfKind,
  onMoveField,
  onRelocateField,
  onRemoveField,
  onSelectResource,
  onSelect,
  onClearSelection,
  onOpenModule,
  onSourceEdit,
  onExtractInline,
  onInlineReference,
  onRequestAddImport,
  onFindModule,
  onRenameField,
  onRemoveImport,
  onUpgradeImport,
  onUpgradeAllImports,
  hubUrl,
  manifestCacheUrl,
  topology,
}: ViewProps) {
  const detailFrame = useRef<HTMLDivElement | null>(null);
  const { width: detailWidth, startDrag: startDetailDrag, reset: resetDetailWidth } =
    useDetailPanelWidth(detailFrame);
  // The synthesized module root, which `buildModuleViewData` puts in the
  // resource list so every surface finds it through the same lookups.
  const root = viewData.manifest.resources.find((r) => isModuleRootKind(r.kind)) ?? null;
  const { hiddenIds: justDeleted, deleteResource: onDeleteResource } = useJustDeleted(
    moduleGraph,
    viewData,
    deleteNow,
  );
  const rootKind = root ? (viewData.kinds.get(root.kind) ?? null) : null;

  const resolvedResources = useMemo<ResolvedResourceOption[]>(
    () =>
      viewData.manifest.resources.map((r) => ({
        kind: r.kind,
        name: r.name,
        role: viewData.kinds.get(r.kind)?.role || undefined,
        config: r.fields,
      })),
    [viewData],
  );

  const typeKinds = useMemo<TypeKindOption[]>(
    () =>
      [...viewData.kinds.values()]
        .filter((k) => k.role === "Telo.Type")
        .map((k) => ({ kind: k.fullKind, schema: k.schema })),
    [viewData],
  );

  // A request from another tab names a resource. It is a request to LOOK at
  // that resource, which is a selection — there is nowhere to navigate to, and
  // the graph draws it wherever it is.
  const focusRequest = topology.focusRequest;
  const onFocusPath = topology.onFocusPath;
  useEffect(() => {
    if (!focusRequest) return;
    const target = viewData.manifest.resources.find((r) => r.name === focusRequest);
    if (target) onSelectResource(target.kind, target.name);
    // Clearing the request is what stops it re-firing on every pass and dragging
    // the reader back here after they have moved on.
    onFocusPath([]);
  }, [focusRequest, viewData, onSelectResource, onFocusPath]);

  const onViewState = topology.onViewState;
  const onStateChange = useCallback(
    (next: unknown) => onViewState(GRAPH_VIEW_ID, next),
    [onViewState],
  );

  // The templated kind whose body the canvas is showing instead of the module,
  // by kind id — see `TemplateCanvas`.
  const openKind =
    (topology.viewState[TEMPLATE_VIEW_ID] as { kind?: string | null } | undefined)?.kind ?? null;
  const openTemplate = useCallback(
    (kindId: string) => onViewState(TEMPLATE_VIEW_ID, { kind: kindId }),
    [onViewState],
  );
  const closeTemplate = useCallback(
    () => onViewState(TEMPLATE_VIEW_ID, { kind: null }),
    [onViewState],
  );
  const templateStateKey = `${TEMPLATE_VIEW_ID}:${openKind ?? ""}`;
  const onTemplateStateChange = useCallback(
    (next: unknown) => onViewState(templateStateKey, next),
    [onViewState, templateStateKey],
  );
  const template = openKind ? templateGraphFor(openKind) : null;
  // Written in the module that declares it, and only when that is this one: an
  // imported kind's body is drawn but its document is not the workspace's here.
  const templateEditable =
    !readOnly &&
    !!template &&
    moduleGraph?.kinds.find((kind) => kind.id === template.kindId)?.own === true &&
    (!template.module || isEditableModule(template.module));

  // The panel's extract on a declaration inside a template body writes the
  // body, as the template canvas does; any other selection writes a document.
  const extractFromPanel = useCallback<ViewProps["onExtractInline"]>(
    (host, pointer, name) => {
      const kind = moduleGraph?.kinds.find((k) => k.template && k.own && k.name === host.name);
      const target = template?.name === host.name ? template : kind ? templateGraphFor(kind.id) : null;
      const editable = !readOnly && !!kind && (!target?.module || isEditableModule(target.module));
      if (
        target &&
        extractFromDetailPanel(target, editable, viewData, host, pointer, name, onUpdateResource)
      ) {
        return;
      }
      onExtractInline(host, pointer, name);
    },
    [moduleGraph, template, templateGraphFor, readOnly, isEditableModule, viewData, onUpdateResource, onExtractInline],
  );

  const hostViewportFor = topology.viewportFor;
  const hostViewportChange = topology.onViewportChange;
  const viewportFor = useCallback(
    (key: string) => hostViewportFor(`${GRAPH_VIEW_ID}#${key}`),
    [hostViewportFor],
  );
  const onViewportChange = useCallback<TopologyViewProps["onViewportChange"]>(
    (key, viewport) => hostViewportChange(`${GRAPH_VIEW_ID}#${key}`, viewport),
    [hostViewportChange],
  );

  const canvasProps: TopologyViewProps | null =
    root && rootKind?.schema && rootKind.topology === MODULE_OVERVIEW_TOPOLOGY
      ? {
          moduleGraph,
          isEditableModule,
          viewData,
          structuredModel,
          refResolver: structuredModel,
          resource: root,
          schema: rootKind.schema,
          resolvedResources,
          typeKinds,
          selectedResource,
          selection,
          state: topology.viewState[GRAPH_VIEW_ID],
          onStateChange,
          viewportFor,
          onViewportChange,
          onSelectResource,
          onSelect,
          onUpdateResource,
          onCreateAndLink,
          onDeleteResource,
          justDeleted,
          onWriteRef,
          // Neither is offered where nothing may be written.
          onCreateResource: readOnly ? undefined : onCreateResource,
          onRequestAddImport: readOnly ? undefined : onRequestAddImport,
          onFindModule: readOnly ? undefined : onFindModule,
          onMoveField,
          onRelocateField,
          onRemoveField,
          onExtractInline,
          onInlineReference,
          onBackgroundClick: onClearSelection,
          modelIsCurrent,
          onOpenTemplate: openTemplate,
        }
      : null;

  return (
    <div className="relative flex h-full min-w-0 flex-1 overflow-hidden">
      {/* Module chrome, not canvas content: what a module DECLARES is true
          whichever resource is selected. The module root is not a box, so its
          `logging:` is reached here too. */}
      <ModuleBar
        viewData={viewData}
        root={moduleRootResource(viewData.manifest)}
        readOnly={readOnly}
        hubUrl={hubUrl}
        manifestCacheUrl={manifestCacheUrl}
        selection={selection}
        onRequestAddImport={onRequestAddImport}
        onRenameField={onRenameField}
        onRemoveImport={onRemoveImport}
        onUpgradeImport={onUpgradeImport}
        onUpgradeAllImports={onUpgradeAllImports}
        onOpenModule={onOpenModule}
        onUpdateResource={onUpdateResource}
        onCreateResourceOfKind={onCreateResourceOfKind}
        onSelect={onSelect}
        structuredModel={structuredModel}
      />
      {/* `min-w-0` so an oversized canvas clips rather than pushing the row
          wider. Beside a dragged panel its basis is what it keeps while the panel
          shrinks first. */}
      <div
        className={`flex min-w-0 flex-1 flex-col overflow-hidden ${detailWidth === null ? "" : "basis-90"}`}
      >
        <PreviewNotice />
        {viewModelStatus.state === "ready" && viewModelStatus.model.configurations && onPickConfiguration ? (
          <ConfigurationPicker
            configurations={viewModelStatus.model.configurations}
            onPick={onPickConfiguration}
          />
        ) : null}
        {/* Keyed by module: another module's canvas opens at its own viewport. */}
        <div key={viewData.manifest.filePath} className="relative flex min-h-0 flex-1">
          <RegionErrorBoundary region="graph" resetKey={openKind}>
          {canvasProps && viewModelStatus.state !== "ready" ? (
            <StructuredModelNotice
              status={viewModelStatus}
              onOpenSource={onOpenSourceView}
              onRetry={onRetryViewModel}
            />
          ) : canvasProps && openKind ? (
            template ? (
              <TemplateCanvas
                canvas={canvasProps}
                template={template}
                editable={templateEditable}
                moduleName={moduleGraph?.root?.name ?? viewData.manifest.metadata.name}
                state={topology.viewState[templateStateKey]}
                onStateChange={onTemplateStateChange}
                onBack={closeTemplate}
              />
            ) : (
              <div className="flex h-full flex-1 flex-col items-center justify-center gap-2 bg-zinc-50 dark:bg-zinc-900">
                <span className="text-sm text-zinc-400 dark:text-zinc-600">
                  This module no longer declares a templated kind '{openKind}'
                </span>
                <Button variant="outline" size="sm" onClick={closeTemplate}>
                  <ArrowLeft />
                  Back to the module
                </Button>
              </div>
            )
          ) : canvasProps ? (
            <ModuleGraphView {...canvasProps} drawsModuleRoot />
          ) : (
            <div
              className="flex h-full flex-1 items-center justify-center bg-zinc-50 dark:bg-zinc-900"
              onClick={onClearSelection}
            >
              <span className="text-sm text-zinc-400 dark:text-zinc-600">
                This module has no canvas yet
              </span>
            </div>
          )}
          </RegionErrorBoundary>
        </div>
      </div>
      <div
        ref={detailFrame}
        // Natural width until dragged: it shares the row with the canvas, capped at the
        // size the panel has always had. Dragged, it is that many pixels where the
        // row has them. No box while the panel draws nothing (no selection), and none
        // at phone width, where the panel covers the editor.
        className={`relative hidden min-w-80 md:has-[>:nth-child(2)]:flex max-md:has-[>:nth-child(2)]:contents ${
          detailWidth === null ? "max-w-xl flex-1" : "grow-0 shrink-[999] basis-auto"
        }`}
        style={detailWidth === null ? undefined : { width: detailWidth }}
      >
      <div
        onPointerDown={startDetailDrag}
        onDoubleClick={resetDetailWidth}
        // Overhangs the border on both sides: a 1px hit area is a border, not a handle.
        className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize touch-none hover:bg-blue-400/60 max-md:hidden"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the detail panel"
        data-tooltip="Drag to resize — double-click to reset"
      />
      <RegionErrorBoundary
        region="detail panel"
        resetKey={selection}
        className="min-w-0 flex-1 border-l border-zinc-200 dark:border-zinc-800"
      >
      <DetailPanel
        selectedResource={selectedResource}
        selection={selection}
        // The canvas draws the module, never one resource's body — so the panel
        // is where a body is edited and nothing is drawn twice.
        canvasResource={null}
        viewData={viewData}
        registry={structuredModel}
        structuredModel={structuredModel}
        moduleGraph={moduleGraph}
        moduleSchema={structuredModel?.moduleRootSchema()}
        readOnly={readOnly}
        onSourceEdit={onSourceEdit}
        onExtractInline={extractFromPanel}
        onInlineReference={onInlineReference}
        onUpdateResource={onUpdateResource}
        onSelectResource={onSelectResource}
        onSelect={onSelect}
        onCreateAndLink={onCreateAndLink}
        onMoveField={onMoveField}
        onRelocateField={onRelocateField}
        onRemoveField={onRemoveField}
        onClose={onClearSelection}
        onRename={
          selectedResource && onRenameResource
            ? (newName) => onRenameResource(selectedResource, newName)
            : undefined
        }
        onDelete={
          selectedResource && !readOnly && canDeleteSelection(selectedResource, "")
            ? () => onDeleteResource(selectedResource.kind, selectedResource.name)
            : undefined
        }
      />
      </RegionErrorBoundary>
      </div>
    </div>
  );
}

/** The one canvas's id, for the per-view state bag and viewport the host keeps. */
const GRAPH_VIEW_ID = "graph";

/** Which template body is open, and — suffixed with its kind id — that body's
 *  own view state. */
const TEMPLATE_VIEW_ID = "template";
