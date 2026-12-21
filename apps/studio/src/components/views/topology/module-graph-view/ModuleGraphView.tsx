import {
  isAmbientHold,
  isOrderedRow,
  isUnwired,
  type GraphNewEntry,
  type GraphEdge,
  type GraphNode,
  type GraphPort,
  type GraphRow,
  type ModuleGraph,
} from "@telorun/analyzer";
import {
  Background,
  ControlButton,
  Controls,
  Panel,
  ReactFlow,
  ViewportPortal,
  type Edge,
  type EdgeChange,
  type Node as FlowNode,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import { AddResourceButton, EmptyCanvasActions } from "./CanvasCreateActions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Maximize } from "lucide-react";
import { canDeleteResourceByKey } from "../../../resource-delete";
import { isModuleRootKind } from "../../../../application-adapter";
import { askAboutResourcePrompt, useAgentCompose } from "../../../../agent";
import { isRecord } from "../../../../lib/utils";
import { resolveRef } from "../../../../schema-utils";
import {
  concretePathToPointer,
  parseConcretePath,
  placeOfPath,
  readConcretePath,
  writeConcretePath,
} from "../../../../lib/concrete-path";
import type { RefWrite } from "../ref-write";
import {
  ADD_TARGET_LABEL,
  BOOT_FIELD,
  bootEntries,
  bootEntryOpening,
  bootMarkers,
  bootStepArguments,
  bootStepArgumentsNode,
  firstInvokedStepArguments,
  newBootStepArguments,
  targetsEmptyHint,
  targetsTitle,
  withoutBootEntries,
  type BootMarker,
} from "../boot-targets";
import type { TopologyViewProps } from "../topology-view";
import type { Selection } from "../../../../model";
import {
  dispatchRow,
  dispatchTitle,
  isRootDrawn,
  leavesModuleRoot,
  withoutModuleRoot,
} from "./module-root";
import {
  browserEntrySelection,
  EXPORT_BROWSER,
  EXPORT_KINDS,
  EXPORT_RESOURCES,
  exportableNodes,
  exportedResourceNames,
  exportListTitle,
  exportName,
  exportRefusal,
  exportsEmptyHint,
  exportsTooltip,
  exportTitles,
  isExportsRoot,
  kindOfEntry,
  reservedExportNames,
  unexportedKinds,
} from "./exports-node";
import {
  appendedIndex,
  appendSite,
  appendSiteOfHandle,
  nestedStepArrays,
  bodyAppendArray,
  targetsToggleAction,
  type AppendContext,
} from "./append-site";
import { edgeClearWrites } from "./edge-delete";
import { assignRanks, isEntryPoint } from "./placement";
import { isImportedInstance, nodesReaching, offCanvasNodes } from "./off-canvas";
import { resolveMirrors } from "./mirrors";
import { layoutWithEdits, withEdits, type PendingEdit, type SolvedLayout } from "./optimistic-move";
import { useCanvasBusy, useCanvasWrites, type UpdatedResource } from "./use-canvas-updates";
import {
  branchOf,
  collapsibleProps,
  isList,
  listOf,
  nodeEntries,
  propKey,
  resolveVisibility,
} from "./collapsible";
import { concretePathOf } from "@telorun/sdk";
import { cardKey, isShapeEdge, namesShape, railPorts, slotCanvas, type CardPlacement, type IsOpen, type SlotSite } from "./box-geometry";
import { dockOf, drawsSlots, hostOf, hostPath, ownershipIndex } from "./ownership";
import { rowInputsSelection } from "./row-inputs";
import { isPickerPort, pickerCandidates } from "./picker-port";
import { applyEdgeSelection } from "./edge-selection";
import { detachedDivider, layoutWithElk, type ModuleGraphLayout } from "./elk-layout";
import { createStableFlow, stableEdges, stableNodes, type StableFlow } from "./stable-flow-elements";
import { anchorShift, defaultAnchor } from "./viewport-anchor";
import {
  CANVAS_OVERLAY,
  fitPadding,
  openingViewport,
  overlayInsets,
  revealOnSelection,
  unionRect,
  viewportRevealing,
  type FlowRect,
  type Insets,
} from "./viewport-reveal";
import { moduleGraphEdgeTypes, type RoutedEdgeData } from "./RoutedEdge";
import { jsonPointer } from "./field-pointer";
import { isRequiredSlot, nestedSlotTitle, portTitlesFor, propertyKeysOf, slotSegments, slotTitle } from "./slot-titles";
import { CanvasDragLayer } from "./CanvasDragLayer";
import { clearWiring, markWiring } from "./wire-marks";
import { decideDrop, rowMoves, type DragSubject, type DropContext, type DropOutcome, type DropSpot } from "./canvas-drop";
import { entrySchemaFor } from "./entry-schema";
import { ModuleDrawer } from "./ModuleDrawer";
import { drawerGroups, kindAsWritten, kindPlaneIsSoleContent } from "./drawer-groups";
import {
  handleId,
  moduleGraphNodeTypes,
  type GraphBoxData,
  type ScreenPoint,
} from "./graph-nodes";
import {
  isReferenceable,
  membersAt,
  referenceableTargets,
  referenceName,
  refusalReason,
  siteOfHandle,
  siteRefs,
  spellingFor,
  withMembers,
  type WireSite,
} from "./wire";
import { ExtractInlineDialog } from "../../../ExtractInlineDialog";
import { inlineSlotRefusal } from "./inline-slot";
import { emptyInputsMember } from "./call-inputs-member";
import { CreateResourceModal } from "../../../CreateResourceModal";
import { WireMenu } from "./WireMenu";
import { blankEntryOf, newEntriesOf, newEntryChoices } from "./new-entries";
import { moduleQueryFor, noCandidatesText } from "./no-candidates";
import { refKindNames } from "../../../resource-schema-form/ref-candidates";
import { confineFlowKeysTo } from "./canvas-key-confinement";
import { declaredNames } from "../../../../resource-naming";
import { toast } from "sonner";
import { useStableHandler } from "../../../../hooks/useStableHandler";
import { usePendingModuleText } from "../../../pending-module-text";

/**
 * The module graph, as one canvas.
 *
 * Every declaration is a box; every ordered entry inside one is a row; every
 * reference leaving a slot is an edge classed by what happens at it. The three
 * columns answer the question a reader opens the tab with — where does work
 * enter and what does it flow through — and nothing here picks one relation to
 * draw and hides the rest: flow is solid, a hold is thin, a data read is drawn
 * when the resource it concerns is selected, and a hold on something that is
 * only ever HELD collapses to the name in its slot's picker, with the target
 * itself moved to a drawer rather than left as a box no line reaches.
 *
 * The module root is the one declaration that is not a box: on an Application it
 * is drawn as the node of its `targets:` list, with an edge from each entry to
 * what it runs (see `module-root.ts`, `boot-targets.ts`); the side panel lists
 * the rest of what it declares.
 *
 * Layout and edge routing are ELK's (see `elk-layout.ts`), solved together over
 * fixed ports: an edge leaves the exact row it was declared on, and the target
 * is placed to suit. No box is dragged and no position is persisted — the view
 * state is which boxes are open, which libraries are open, and which kind is
 * highlighted. What is dragged is an entry by its grip and a card by its
 * header (`canvas-drop.ts` decides what each drop writes).
 */

/**
 * One viewport per module, not per expansion.
 *
 * It used to be keyed by the set of open branches, which meant every toggle
 * restored a different pan — and, because the key was also the flow's React
 * key, tore the canvas down and re-fitted it. Both together are what made a
 * collapse feel like the screen jumping.
 */
const VIEWPORT_KEY = "graph";
/** Fitting never magnifies: a lone box stays at its natural size. */
const FIT_MAX_ZOOM = 1;
const FIT_MIN_ZOOM = 0.1;

interface ViewState {
  /** Branches the reader has PUT AWAY, as `<node id><property>` keys. Stored as
   *  the exception rather than the rule: a branch's rows are its content — the
   *  routes, the steps, the mounts — so hiding them by default shows a
   *  canvas of summaries and makes opening every branch the price of reading the
   *  module. */
  collapsed?: string[];
  /** Slots and cards the reader has OPENED where they start shut — a card two
   *  or more levels deep. */
  expanded?: string[];
  kindsOpen?: boolean;
  kind?: string | null;
}

/**
 * How an edge is drawn: what happens at the site, not who declared it.
 *
 * A SELECTED edge is restyled here rather than left to xyflow's stylesheet: the
 * default selected-edge rule sets `stroke` in CSS, and an inline `style` — which
 * every edge here has, because its class is its colour — wins over it. So
 * selection was applied and invisible, which reads as selection not working.
 */
function edgeStyle(
  edge: GraphEdge,
  selected: boolean,
): { stroke: string; strokeWidth: number; strokeDasharray?: string } {
  const base = ((): { stroke: string; strokeWidth: number; strokeDasharray?: string } => {
    if (edge.class === "data") return { stroke: "#8b5cf6", strokeWidth: 1, strokeDasharray: "2 3" };
    if (edge.class === "holds" || edge.class === "shape") return { stroke: "#a1a1aa", strokeWidth: 1 };
    if (edge.use.includes("detached"))
      return { stroke: "#0ea5e9", strokeWidth: 1.4, strokeDasharray: "4 3" };
    if (edge.use.includes("trigger.inbound")) return { stroke: "#10b981", strokeWidth: 1.4 };
    return { stroke: "#52525b", strokeWidth: 1.4 };
  })();
  return selected
    ? { ...base, stroke: "#f43f5e", strokeWidth: base.strokeWidth + 1.6 }
    : base;
}

/** The name a site writes for a box: an export list holds plain names. */
const nameFor = (site: WireSite, node: GraphNode): string =>
  site.plain ? exportName(node) : referenceName(node);

/** A write to a list of plain names says so, so it is not written as a `!ref`. */
const plainFlag = (site: WireSite): { asName?: true } => (site.plain ? { asName: true } : {});

/** A reveal pans, briefly animated, and never changes the zoom. */
const REVEAL_PAN = { duration: 200 };

/** What the canvas showed for one text of its module. */
interface DrawnPicture {
  text: string;
  graph: ModuleGraph;
  layout: ModuleGraphLayout | null;
}

/** Pictures kept for undo, the newest last. */
const MAX_PICTURES = 16;

const PRO_OPTIONS = { hideAttribution: true };
const DEFAULT_EDGE_OPTIONS = { type: "routed" };
/** A click opens a box only from its header, controls aside: its body is worked
 *  in, and opening from there would move the view under the pointer. */
function onNodeClick(event: React.MouseEvent, node: FlowNode): void {
  const target = event.target as HTMLElement;
  if (!target.closest("[data-node-header]") || target.closest("[data-no-open]")) return;
  (node.data as { onOpen?: () => void }).onOpen?.();
}

/** The members of a box's data it calls while it renders. */
const QUERIES: ReadonlySet<string> = new Set(["isOpen", "rowGrip", "pickerOptions"]);

/** What a removed row is called in the notice that offers its undo. */
function removedRowLabel(row: GraphRow): string {
  return row.declares ?? row.name ?? row.target ?? row.path;
}

/** A host with no engine to wait for. */
const alwaysCurrent = () => true;

/** A veil and a spinner over each box a write not yet drawn lands in. It takes the
 *  clicks, so the same write is not asked twice. */
function UpdatingVeils({
  hosts,
  graph,
  nodes,
}: {
  hosts: UpdatedResource[];
  graph: ModuleGraph;
  nodes: FlowNode[];
}) {
  const boxes = graph.root ? [graph.root, ...graph.nodes] : graph.nodes;
  const veiled = nodes.filter((node) =>
    boxes.some((box) => box.id === node.id && hosts.some((h) => h.kind === box.kind && h.name === box.name)),
  );
  return (
    <ViewportPortal>
      {veiled.map((node) => (
        <div
          key={node.id}
          role="status"
          aria-label="Updating"
          data-updating={node.id}
          className="nodrag nopan absolute flex items-center justify-center rounded-lg bg-white/60 dark:bg-zinc-950/60"
          style={{
            transform: `translate(${node.position.x}px, ${node.position.y}px)`,
            width: node.width,
            height: node.height,
            zIndex: 1000,
            pointerEvents: "all",
          }}
        >
          <Loader2 className="size-5 animate-spin text-zinc-500 dark:text-zinc-400" />
        </div>
      ))}
    </ViewportPortal>
  );
}

export function ModuleGraphView({
  moduleGraph: engineGraph,
  isEditableModule,
  structuredModel,
  viewData,
  selectedResource,
  selection,
  resource,
  state,
  onStateChange,
  onSelect,
  onSelectResource,
  onUpdateResource: updateResourceProp,
  onMoveField,
  onRelocateField: relocateFieldProp,
  onRemoveField,
  onWriteRef: writeRefProp,
  onDeleteResource,
  justDeleted,
  onExtractInline: extractInlineProp,
  onInlineReference: inlineReferenceProp,
  resolvedResources,
  refResolver,
  onBackgroundClick,
  modelIsCurrent = alwaysCurrent,
  viewportFor,
  onViewportChange,
  bootWritable = true,
  drawsModuleRoot = false,
  onOpenTemplate,
  onCreateResource,
  onRequestAddImport,
  onFindModule,
}: TopologyViewProps) {
  const agentCompose = useAgentCompose();
  /** The module's text, every file it spans: what an edit drawn here writes,
   *  and what undoing it writes back — an announced text in its file's place. */
  const announced = usePendingModuleText();
  const moduleText = useMemo(
    () =>
      viewData.sourceFiles
        .map((file) => `${file.filePath}\n${announced?.filePath === file.filePath ? announced.text : file.text}`)
        .join("\0"),
    [viewData.sourceFiles, announced],
  );
  /** The files as the workspace holds them, an announced text not among them. */
  const writtenText = useMemo(
    () => viewData.sourceFiles.map((file) => file.text).join("\0"),
    [viewData.sourceFiles],
  );
  // Every write that is not drawn ahead of the engine is tracked, so its box can say so.
  const writes = useCanvasWrites(moduleText);
  const onUpdateResource = useStableHandler((...[kind, name, fields, place]: Parameters<TopologyViewProps["onUpdateResource"]>) =>
    writes.track([{ kind, name }], () => updateResourceProp(kind, name, fields, place)),
  );
  const trackWriteRef = useStableHandler((refs: RefWrite[]) =>
    writes.track(
      refs.map((ref) => ref.source),
      () => writeRefProp?.(refs),
    ),
  );
  const trackRelocate = useStableHandler(
    (...args: Parameters<NonNullable<TopologyViewProps["onRelocateField"]>>) =>
      writes.track([args[0]], () => relocateFieldProp?.(...args)),
  );
  const trackExtract = useStableHandler(
    (...args: Parameters<NonNullable<TopologyViewProps["onExtractInline"]>>) =>
      writes.track([args[0]], () => extractInlineProp?.(...args)),
  );
  const trackInline = useStableHandler(
    (host: UpdatedResource, pointer: string, inlined?: UpdatedResource) =>
      writes.track(inlined ? [host, inlined] : [host], () =>
        inlineReferenceProp?.(host, pointer, { keepSelection: true }),
      ),
  );
  const onWriteRef = writeRefProp ? trackWriteRef : undefined;
  const onRelocateField = relocateFieldProp ? trackRelocate : undefined;
  const onExtractInline = extractInlineProp ? trackExtract : undefined;
  const onInlineReference = inlineReferenceProp ? trackInline : undefined;
  /** What was on screen when an edit was first drawn over each module text. */
  const pictures = useRef<DrawnPicture[]>([]);
  /** A picture drawn again because its text is back — an undo — until the
   *  engine's next model or another text. */
  const [restored, setRestored] = useState<(DrawnPicture & { engine: ModuleGraph | null }) | null>(null);
  const restoredNow = restored && restored.text === moduleText && restored.engine === engineGraph ? restored : null;
  /** What edits are drawn over: the engine's model, or a picture drawn again. */
  const drawnBase = restoredNow ? restoredNow.graph : engineGraph;
  /** Moves and removals written since the engine's last model, drawn until its next one. */
  const [pendingEdits, setPendingEdits] = useState<{ graph: ModuleGraph | null; edits: PendingEdit[] }>({
    graph: null,
    edits: [],
  });
  const moduleGraph = useMemo(
    () =>
      drawnBase && pendingEdits.graph === drawnBase ? withEdits(drawnBase, pendingEdits.edits) : drawnBase,
    [drawnBase, pendingEdits],
  );
  /** The picture on screen, read when an edit replaces it. */
  const shown = useRef<{ graph: ModuleGraph | null; layout: ModuleGraphLayout | null }>({ graph: null, layout: null });
  const drawEdit = useCallback(
    (edit: PendingEdit) => {
      const { graph, layout } = shown.current;
      // The first picture of a text is the one no edit was drawn over yet.
      if (graph && !pictures.current.some((p) => p.text === moduleText)) {
        pictures.current = [...pictures.current.slice(1 - MAX_PICTURES), { text: moduleText, graph, layout }];
      }
      setPendingEdits((pending) => ({
        graph: drawnBase,
        edits: [...(pending.graph === drawnBase ? pending.edits : []), edit],
      }));
    },
    [drawnBase, moduleText],
  );
  // An undo writes a text back whose picture is known: it is drawn in this very
  // render rather than after the engine's next model. Only a new text is read:
  // the engine's model moving on is not an undo.
  const [readText, setReadText] = useState(moduleText);
  /** The engine's model and the announcement when the text on screen was read. */
  const atRead = useRef({ engine: engineGraph, announced });
  if (readText !== moduleText) {
    // A text left for an announced one (an undo, a redo) is kept with its
    // picture, so a redo back to it is drawn at once too — once the engine
    // answered for it, or an edit was drawn over it.
    const byAnnouncement = announced !== null && announced !== atRead.current.announced;
    const drawnFor =
      engineGraph !== atRead.current.engine || (pendingEdits.graph === drawnBase && pendingEdits.edits.length > 0);
    const { graph, layout } = shown.current;
    if (byAnnouncement && drawnFor && graph && !pictures.current.some((p) => p.text === readText)) {
      pictures.current = [...pictures.current.slice(1 - MAX_PICTURES), { text: readText, graph, layout }];
    }
    atRead.current = { engine: engineGraph, announced };
    setReadText(moduleText);
    const picture = pictures.current.findLast((p) => p.text === moduleText);
    if (picture) {
      setRestored({ ...picture, engine: engineGraph });
      setPendingEdits({ graph: null, edits: [] });
    }
  }
  /**
   * Which edges are selected.
   *
   * Local, not in the persisted view state: a selection is where the reader's
   * attention is right now, and restoring one across a tab switch would put a
   * delete gesture on something they last touched an hour ago.
   */
  const [selectedEdges, setSelectedEdges] = useState<ReadonlySet<string>>(new Set());
  /** Why the last layout could not be solved, when it could not. */
  const [layoutError, setLayoutError] = useState<string | null>(null);

  /**
   * A slot the reader has asked to fill, and where they asked — the menu opens
   * at the gesture, so the `+` beside a socket and a drag let go in empty space
   * both answer where they were made.
   *
   * Local rather than persisted view state: it is a gesture in flight, and
   * restoring one across a tab switch would reopen a menu over a slot the reader
   * last touched an hour ago.
   */
  const [wiring, setWiring] = useState<{ site: WireSite; at: ScreenPoint } | null>(null);
  /** The create dialog opened from the wire menu, for the same site. */
  const [creating, setCreating] = useState<{ inline: boolean } | null>(null);

  const view = (state as ViewState | undefined) ?? {};
  const collapsed = useMemo(() => new Set(view.collapsed ?? []), [view.collapsed]);
  const isOpen = useCallback(
    (nodeId: string, property: string) => !collapsed.has(propKey(nodeId, property)),
    [collapsed],
  );
  const isCollapsed = useCallback(
    (nodeId: string, property: string) => collapsed.has(propKey(nodeId, property)),
    [collapsed],
  );
  const selectedKind = view.kind ?? null;
  const expanded = useMemo(() => new Set(view.expanded ?? []), [view.expanded]);
  const isSlotOpen = useCallback(
    (key: string, byDefault: boolean) => (collapsed.has(key) ? false : expanded.has(key) ? true : byDefault),
    [collapsed, expanded],
  );
  /** Draw every slot, each declaration as a card in it — on a model that says
   *  where a declaration may be written; an older engine's is drawn as before. */
  const slotMode = useMemo(() => !!moduleGraph && drawsSlots(moduleGraph), [moduleGraph]);

  const patch = useCallback(
    (next: Partial<ViewState>) => onStateChange({ ...view, ...next } satisfies ViewState),
    [onStateChange, view],
  );

  /** The box the reader last acted on — held still across the re-layout its
   *  action causes. */
  const anchor = useRef<string | null>(null);

  /** The laid-out box a node is drawn in — a card's is the box holding it. */
  const boxOf = useCallback(
    (nodeId: string) => {
      let node = moduleGraph?.nodeById(nodeId);
      for (let dock = node && moduleGraph && dockOf(moduleGraph, node); dock; dock = dockOf(moduleGraph!, node!)) {
        node = dock.owner;
      }
      return node?.id ?? nodeId;
    },
    [moduleGraph],
  );

  const toggleSlot = useCallback(
    (key: string, open: boolean, nodeId: string) => {
      anchor.current = boxOf(nodeId);
      const shut = new Set(collapsed);
      const opened = new Set(expanded);
      if (open) {
        shut.add(key);
        opened.delete(key);
      } else {
        shut.delete(key);
        opened.add(key);
      }
      patch({ collapsed: [...shut], expanded: [...opened] });
    },
    [collapsed, expanded, patch, boxOf],
  );

  const toggleProperty = useCallback(
    (nodeId: string, property: string) => {
      anchor.current = boxOf(nodeId);
      const key = propKey(nodeId, property);
      const next = new Set(collapsed);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      patch({ collapsed: [...next] });
    },
    [collapsed, patch, boxOf],
  );

  const ownedBy = useMemo(
    () => (moduleGraph ? ownershipIndex(moduleGraph, slotMode) : new Map()),
    [moduleGraph, slotMode],
  );

  const selectedId = useMemo(
    () =>
      moduleGraph?.nodes.find(
        (n) => n.name === selectedResource?.name && n.kind === selectedResource?.kind,
      )?.id,
    [moduleGraph, selectedResource],
  );

  /** The module root is drawn as a node: Targets on an Application, Exports on a Library. */
  const rootDrawn = isRootDrawn(moduleGraph, drawsModuleRoot);
  const exportsRoot = rootDrawn && !!moduleGraph && isExportsRoot(moduleGraph);
  /** A template body's root standing for its `invoke:` / `provide:` slot. */
  const rootDispatch = rootDrawn && moduleGraph ? dispatchRow(moduleGraph) : undefined;
  const moduleSchema = structuredModel?.moduleRootSchema();
  const titles = useMemo(() => exportTitles(moduleSchema), [moduleSchema]);
  const listTitle = exportsRoot
    ? titles.node
    : rootDispatch
      ? dispatchTitle(moduleSchema, rootDispatch.name ?? rootDispatch.path)
      : targetsTitle(moduleSchema);
  /** What the root's node is about: what it stands for, else the module. */
  const rootSubject = moduleGraph?.root?.display?.name ?? resource.name;
  const rootHost = useMemo(() => ({ kind: resource.kind, name: resource.name }), [resource]);
  const exportedSet = useMemo(
    () => (moduleGraph?.root ? exportedResourceNames(moduleGraph.root) : new Set<string>()),
    [moduleGraph],
  );
  const reservedNames = useMemo(() => reservedExportNames(moduleSchema), [moduleSchema]);

  /** The boot sequence, by the resources its entries name. A Library has no `targets:`, so it names nothing. */
  const bootEntryList = useMemo(() => bootEntries(resource.fields[BOOT_FIELD]), [resource]);
  const bootMarkersById = useMemo(
    () => (moduleGraph ? bootMarkers(bootEntryList, moduleGraph) : new Map<string, BootMarker[]>()),
    [moduleGraph, bootEntryList],
  );
  /** The arguments form of the first boot step invoking `nodeId`, if any writes one. */
  const bootStepFor = useCallback(
    (nodeId: string) =>
      moduleGraph
        ? firstInvokedStepArguments(
            bootMarkersById.get(nodeId),
            { kind: resource.kind, name: resource.name },
            bootEntryList,
            moduleGraph,
            structuredModel,
          )
        : undefined,
    [moduleGraph, bootMarkersById, bootEntryList, resource, structuredModel],
  );
  /** What the root's list reaches: the boxes a `targets:` entry names, or an
   *  export entry — an imported one among them stays a box. */
  const bootedIds = useMemo(() => {
    const ids = new Set(bootMarkersById.keys());
    const root = moduleGraph?.root;
    if (exportsRoot && moduleGraph && root) {
      for (const edge of moduleGraph.edgesFrom(root.id)) {
        if (edge.to && !leavesModuleRoot(moduleGraph, edge, true)) ids.add(edge.to);
      }
    }
    return ids;
  }, [bootMarkersById, exportsRoot, moduleGraph]);


  /** Where a write made on a node lands: its own document, or — for a card,
   *  which has none — the box holding it, at the card's path. */
  const addressOf = useCallback(
    (node: GraphNode) => (moduleGraph ? hostOf(moduleGraph, node) : { host: node, prefix: "" }),
    [moduleGraph],
  );
  /** A node's kind schema. Kinds are listed under the alias a module writes. */
  const kindSchemaOf = useCallback(
    (node: GraphNode) => {
      const written = moduleGraph ? kindAsWritten(moduleGraph, node) : node.kind;
      return (viewData.kinds.get(written) ?? viewData.kinds.get(node.canonicalKind ?? node.kind))?.schema;
    },
    [moduleGraph, viewData],
  );
  /** Move an entry of a node's list, drawn moved at once. */
  const moveEntry = useCallback(
    (holder: GraphNode, item: string, toIndex: number) => {
      if (!onMoveField) return;
      const { host, prefix } = addressOf(holder);
      drawEdit({ holder: holder.id, item, toIndex });
      onMoveField({ kind: host.kind, name: host.name }, jsonPointer(hostPath(prefix, item)), toIndex);
    },
    [onMoveField, addressOf, drawEdit],
  );
  /** Take an entry out of a node's list, drawn gone at once. */
  const removeEntry = useCallback(
    (holder: GraphNode, item: string, label?: string) => {
      if (!onRemoveField) return;
      const { host, prefix } = addressOf(holder);
      drawEdit({ holder: holder.id, item, removed: true });
      onRemoveField({ kind: host.kind, name: host.name }, jsonPointer(hostPath(prefix, item)), label);
    },
    [onRemoveField, addressOf, drawEdit],
  );
  const refWrite = useCallback(
    (node: GraphNode, concretePath: string, rest: Omit<RefWrite, "source" | "concretePath">): RefWrite => {
      const { host, prefix } = addressOf(node);
      // A set writes what the engine says the site is written with, re-addressed with it.
      const members =
        rest.members ?? (rest.target !== null || rest.createKind ? membersAt(node, concretePath) : undefined);
      return {
        source: { kind: host.kind, name: host.name },
        concretePath: hostPath(prefix, concretePath),
        ...rest,
        ...(members ? { members: members.map((member) => ({ ...member, path: hostPath(prefix, member.path) })) } : {}),
      };
    },
    [addressOf],
  );
  /** A node's written configuration — a card's read out of its box. */
  const fieldsOf = useCallback(
    (node: GraphNode): Record<string, unknown> | undefined => {
      const { host, prefix } = addressOf(node);
      const own = host.root
        ? resource.fields
        : viewData.manifest.resources.find((r) => r.name === host.name && r.kind === host.kind)?.fields;
      if (!prefix) return own;
      const at = readConcretePath(own, prefix);
      return isRecord(at) ? at : undefined;
    },
    [addressOf, resource, viewData],
  );
  /** What emptying the slot at `path` clears: its wrapper, when the reference is
   *  all it holds and the kind does not require it — an empty `notFoundHandler`
   *  is still read as a handler. */
  const clearedPath = useCallback(
    (node: GraphNode, path: string): string => {
      const keys = parseConcretePath(path);
      if (keys.length < 2 || typeof keys.at(-1) !== "string" || typeof keys.at(-2) !== "string") return path;
      const wrapper = concretePathOf(keys.slice(0, -1));
      const held = readConcretePath(fieldsOf(node), wrapper);
      if (!isRecord(held) || Object.keys(held).length !== 1) return path;
      return isRequiredSlot(kindSchemaOf(node), placeOfPath(wrapper)) ? path : wrapper;
    },
    [fieldsOf, kindSchemaOf],
  );
  /** Take an inline declaration out of where it is written: with its list item
   *  where it is all that item references, else its slot alone. */
  const removeCard = useCallback(
    (card: GraphNode) => {
      const dock = moduleGraph && dockOf(moduleGraph, card);
      if (!dock || !onWriteRef) return;
      const entry = nodeEntries(dock.owner).find((each) => each.slots.some(({ slot }) => slot.path === dock.path));
      if (entry && entry.slots.length === 1) removeEntry(dock.owner, entry.item, kindAsWritten(moduleGraph, card));
      else onWriteRef([refWrite(dock.owner, clearedPath(dock.owner, dock.path), { target: null })]);
    },
    [moduleGraph, onWriteRef, removeEntry, refWrite, clearedPath],
  );
  /** A selection made on a card, addressed to the box holding it. */
  const onHost = useCallback(
    (node: GraphNode, selection: Selection): Selection => {
      const { host, prefix } = addressOf(node);
      if (!prefix) return selection;
      return {
        ...selection,
        resource: { kind: host.kind, name: host.name },
        pointer: `${jsonPointer(prefix)}${selection.pointer === "/" ? "" : selection.pointer}`,
      };
    },
    [addressOf],
  );

  /** Whether a write made on a node lands in an editable module — a card's in its box's. */
  const writableHere = useCallback(
    (node: GraphNode) => {
      const { host } = addressOf(node);
      const foreign = host.ownership === "enclosing" || host.ownership === "forwarded";
      return !foreign && (!host.module || isEditableModule(host.module));
    },
    [addressOf, isEditableModule],
  );
  const relocatable = !!onRelocateField;

  /** What an appended entry is written against: the list as it stands now. */
  const appendContextOf = useCallback(
    (node: GraphNode): AppendContext => ({ fields: fieldsOf(node) }),
    [fieldsOf],
  );
  /** The site that appends to the box's list, wherever the gesture started. */
  const appendSiteFor = useCallback(
    (node: GraphNode, handle: string | null | undefined) =>
      siteOfHandle(node, handle) ?? appendSiteOfHandle(node, handle, appendContextOf(node)),
    [appendContextOf],
  );

  /**
   * The edges the canvas draws, and the handle each leaves from.
   *
   * Decided before layout because the layout ROUTES them: an engine solving for
   * position and route together has to be told which lines exist and where they
   * start, and a second opinion computed afterwards in the renderer would be a
   * different set from the one that was solved.
   */
  const drawing = useMemo(() => {
    if (!moduleGraph) {
      return { drawn: [] as GraphEdge[], collapsedBySource: new Map(), heldBy: new Map() };
    }
    const collapsedBySource = new Map<string, Map<string, string[]>>();
    const heldBy = new Map<string, number>();
    const drawn: GraphEdge[] = [];
    for (const edge of moduleGraph.edges) {
      if (isShapeEdge(moduleGraph, edge) || leavesModuleRoot(moduleGraph, edge, rootDrawn)) continue;
      // A card is drawn in its slot, which says what holds it: nothing arrives.
      const to = slotMode && edge.to ? moduleGraph.nodeById(edge.to) : undefined;
      if (to && dockOf(moduleGraph, to)) continue;
      // A data read is a real dependency and a noisy one: it is drawn when the
      // resource it concerns is selected, which is when a reader is asking.
      if (edge.class === "data") {
        if (selectedId && (edge.from === selectedId || edge.to === selectedId)) drawn.push(edge);
        continue;
      }
      // Two reasons an edge is summarised at its source instead of drawn, and
      // both end the same way: the target is not a box, so a line to it would
      // point at nothing. An ambient hold is one; a reference across an import
      // boundary is the other — see `off-canvas.ts` for why each leaves. What
      // the drawn root's list reaches is always a box, so its edges are drawn.
      const target = edge.to ? moduleGraph.nodeById(edge.to) : undefined;
      const fromRoot = rootDrawn && edge.from === moduleGraph.root?.id;
      if (
        !fromRoot &&
        (isAmbientHold(edge, moduleGraph) || (target && isImportedInstance(target, bootedIds)))
      ) {
        const slots = collapsedBySource.get(edge.from) ?? new Map<string, string[]>();
        slots.set(edge.slot, [...(slots.get(edge.slot) ?? []), edge.toName]);
        collapsedBySource.set(edge.from, slots);
        if (edge.to) heldBy.set(edge.to, (heldBy.get(edge.to) ?? 0) + 1);
        continue;
      }
      drawn.push(edge);
    }
    return { drawn, collapsedBySource, heldBy };
  }, [moduleGraph, selectedId, bootedIds, rootDrawn, slotMode]);

  /** Branches a reader can shut. With slots, a port's branch has no control —
   *  a slot shuts on its own — so a state left from before shuts nothing. */
  const isBranchCollapsed = useCallback(
    (nodeId: string, property: string) => {
      if (!isCollapsed(nodeId, property)) return false;
      if (!slotMode) return true;
      const node = moduleGraph?.nodeById(nodeId);
      const prop = node ? collapsibleProps(node).find((p) => p.key === property) : undefined;
      return !prop || isList(prop);
    },
    [isCollapsed, slotMode, moduleGraph],
  );

  /** Read from the model, never from what is drawn: a shut step or a drawer
   *  takes boxes off the canvas, not resources out of the module; what an import
   *  brings is not the module's own. */
  const declaresNothing =
    !!moduleGraph && !moduleGraph.root?.rows.length && moduleGraph.nodes.every((node) => node.root || isImportedInstance(node));

  /** What survives the collapsed branches — see `resolveVisibility`. */
  const visible = useMemo(
    () =>
      moduleGraph
        ? resolveVisibility({
            graph: moduleGraph,
            drawn: drawing.drawn,
            isCollapsed: isBranchCollapsed,
            cards: slotMode,
          })
        : { nodes: new Set<string>(), edges: [] as GraphEdge[] },
    [moduleGraph, drawing, isBranchCollapsed, slotMode],
  );

  /**
   * What is a drawer row rather than a box — see `off-canvas.ts`. Split after
   * visibility, because for an ambient hold the test is whether a DRAWN edge
   * touches it: a provider control genuinely transfers to keeps its box, and the
   * line to it keeps something to point at. An imported instance needs no such
   * test and leaves either way.
   */
  const offCanvas = useMemo(
    () => (moduleGraph ? offCanvasNodes(moduleGraph, visible.edges, bootedIds) : null),
    [moduleGraph, visible, bootedIds],
  );

  /**
   * How many boxes reach each drawer row — the fan-in the canvas no longer
   * draws.
   *
   * A summarised edge is counted where it was summarised, which is the exact
   * fan-in for anything reached only that way. Anything else is counted off the
   * graph, since a declaration can leave the canvas while edges to it are still
   * in the drawn set (a provider selected into a data read), and a row saying
   * "nothing reaches this" about something half the module holds is worse than
   * no count at all.
   */
  const drawerHeldBy = useMemo(() => {
    const counts = new Map(drawing.heldBy);
    if (!moduleGraph || !offCanvas) return counts;
    for (const id of offCanvas.ids) {
      if (counts.has(id)) continue;
      counts.set(id, new Set(moduleGraph.edgesTo(id).map((edge) => edge.from)).size);
    }
    return counts;
  }, [moduleGraph, offCanvas, drawing]);

  /** What the layout is given: the visible set less what moved to a drawer and
   *  the module root, which is never a box — see `module-root.ts`. */
  const placedIds = useMemo(() => {
    if (!moduleGraph || !offCanvas) return visible.nodes;
    return withoutModuleRoot(
      moduleGraph,
      new Set(
        [...visible.nodes].filter((id) => !offCanvas.ids.has(id) && !justDeleted?.has(id)),
      ),
      rootDrawn,
    );
  }, [moduleGraph, visible, offCanvas, justDeleted, rootDrawn]);

  const sourcePathOf = useCallback(
    (edge: GraphEdge) => sourceHandlePath(moduleGraph, edge, isOpen),
    [moduleGraph, isOpen],
  );

  /** The slot layouts the next solve is given, and the renderer reads back
   *  from the layout it produced. */
  /** A slot the kind's schema requires is never folded away with the empty ones.
   *  Read through a ref: the kinds are rebuilt on every write, and a layout is
   *  solved again only when the graph or what is open changes. */
  const kinds = useRef(viewData.kinds);
  kinds.current = viewData.kinds;
  const isRequired = useCallback(
    (node: GraphNode, slot: string) =>
      isRequiredSlot(kinds.current.get(node.canonicalKind ?? node.kind)?.schema, slot),
    [],
  );
  const propertyOrder = useCallback(
    (node: GraphNode) =>
      propertyKeysOf((kinds.current.get(node.canonicalKind ?? node.kind) ?? kinds.current.get(node.kind))?.schema),
    [],
  );
  // Changes only when a drawn kind's property order does, so a late or differing
  // kind schema re-solves the slots and an unrelated edit does not.
  const propertyOrderKey = useMemo(() => {
    if (!moduleGraph) return "";
    const seen = new Set<string>();
    for (const n of moduleGraph.nodes) {
      const order = propertyOrder(n);
      seen.add(`${n.canonicalKind ?? n.kind}:${order ? order.join(",") : ""}`);
    }
    return [...seen].sort().join("|");
  }, [moduleGraph, viewData.kinds, propertyOrder]);
  const slots = useMemo(
    () =>
      slotMode && moduleGraph
        ? slotCanvas({ graph: moduleGraph, isOpen, isSlotOpen, isRequired, propertyOrder })
        : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slotMode, moduleGraph, isOpen, isSlotOpen, isRequired, propertyOrder, propertyOrderKey],
  );

  /**
   * A shared resource drawn once, mirrored at every later call site.
   *
   * Computed after visibility and before layout, because it CHANGES the edge
   * set the solver is given: a mirrored edge points at its stand-in, so the
   * solver places that stand-in beside the row it leaves and there is no long
   * line left to route.
   */
  const mirrored = useMemo(() => {
    if (!moduleGraph) return null;
    // Columns over every visible edge, a box standing for its cards: a call
    // whose target is one column on needs no mirror.
    const boxOf = (id: string): string => (slots ? slots.boxOf(id) : id);
    const ranks = assignRanks(
      moduleGraph,
      visible.edges.map((e) => ({ ...e, from: boxOf(e.from) })),
      true,
    );
    return resolveMirrors(
      moduleGraph,
      visible.edges,
      (e) =>
        e.class !== "data" && !!e.to && ranks.get(e.to) === (ranks.get(boxOf(e.from)) ?? 0) + 1,
    );
  }, [moduleGraph, visible, slots]);

  /**
   * Layout is ASYNC because the solver is. The previous result is kept on screen
   * while the next is computed — a canvas that blanked between edits would flash
   * on every keystroke — and a stale answer is discarded by generation, so a
   * slow solve cannot overwrite a newer one.
   */
  const [solved, setSolved] = useState<SolvedLayout | null>(null);
  /** The engine's model and the edits drawn over it, as a solve starts. */
  const editsAtSolve = useRef({ engine: drawnBase, pending: pendingEdits });
  editsAtSolve.current = { engine: drawnBase, pending: pendingEdits };
  useEffect(() => {
    if (!moduleGraph) {
      setSolved(null);
      return;
    }
    let live = true;
    const graph = moduleGraph;
    const { engine, pending } = editsAtSolve.current;
    const edits = pending.graph === engine ? pending.edits.length : 0;
    void layoutWithElk({
      graph: moduleGraph,
      isOpen,
      ownedBy,
      visible: placedIds,
      drawn: mirrored?.edges ?? visible.edges,
      extra: mirrored?.mirrors.map((m) => m.node) ?? [],
      sourcePathOf,
      ...(rootDrawn && moduleGraph.root ? { rootId: moduleGraph.root.id } : {}),
      ...(slots ? { slots } : {}),
    })
      .then((next) => {
        if (live) {
          setSolved({ layout: next, graph, engine, edits });
          setLayoutError(null);
        }
      })
      .catch((error: unknown) => {
        // A solver failure is not a reason to show a picture that is no longer
        // true. The previous layout stays — DELIBERATELY, and said so — while
        // the canvas reports that it is stale, because silently keeping it is
        // how a reader ends up reading a module that has moved on.
        if (live) setLayoutError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      live = false;
    };
  }, [moduleGraph, isOpen, ownedBy, visible, placedIds, mirrored, sourcePathOf, slots, rootDrawn]);

  /** The solved layout, with every edit written since it was solved drawn in
   *  its boxes at once rather than after the next solve. */
  const layout = useMemo(() => {
    if (solved && solved.graph === moduleGraph) return solved.layout;
    // A picture drawn again is shown as it was until its own solve.
    if (restoredNow && moduleGraph === restoredNow.graph && restoredNow.layout) return restoredNow.layout;
    if (!solved || !moduleGraph) return solved?.layout ?? null;
    const editedSince =
      solved.engine === drawnBase && pendingEdits.graph === drawnBase && pendingEdits.edits.length > solved.edits;
    return editedSince ? layoutWithEdits(solved.layout, solved.graph, moduleGraph, slots) : solved.layout;
  }, [solved, moduleGraph, drawnBase, restoredNow, pendingEdits, slots]);

  const busy = useCanvasBusy({
    writes,
    moduleText,
    writtenText,
    engineGraph,
    modelIsCurrent,
    drawn: solved?.graph === moduleGraph,
    failed: layoutError !== null,
    shownAlready: !!restoredNow || (pendingEdits.graph === drawnBase && pendingEdits.edits.length > 0),
  });
  shown.current = { graph: moduleGraph, layout };
  const divider = useMemo(() => (layout ? detachedDivider(layout) : null), [layout]);

  /**
   * Append a new entry to one of a box's ordered arrays: the one the engine
   * states (`addEntries`), written member by member, or — from an engine that
   * predates stating it — an empty one.
   *
   * **It writes and stops there** — no panel, no selection change. Adding a
   * target is nearly always followed by wiring it to something, which is done
   * on the new row; opening a form over it instead takes the reader out of the
   * gesture they were in, and the row is one click away if they do want it.
   *
   * The current value is read from the MANIFEST, not from the rows: rows are a
   * projection, and appending to a projection would drop whatever the
   * projection does not carry.
   */
  const addRow = useCallback(
    (node: GraphNode, array: string) => {
      const { host, prefix } = addressOf(node);
      const declared = viewData.manifest.resources.find(
        (r) => r.name === host.name && r.kind === host.kind,
      );
      if (!declared) return;
      const declaredArray = node.rowArrays.find((a) => a.field === array);
      const entry = declaredArray ? blankEntryOf(declaredArray) : undefined;
      if (entry === null) throw new Error(`'${array}' of ${node.kind} '${node.name}' has no valid empty entry`);
      const next = structuredClone(declared.fields);
      if (entry) {
        for (const member of entry.members) {
          writeConcretePath(next, hostPath(prefix, member.path), structuredClone(member.value));
        }
      } else {
        const existing = readConcretePath(declared.fields, hostPath(prefix, array));
        writeConcretePath(next, hostPath(prefix, array), [...(Array.isArray(existing) ? existing : []), {}]);
      }
      onUpdateResource(host.kind, host.name, next);
    },
    [viewData, onUpdateResource, addressOf],
  );

  /** Appends one of the new entries the engine states for a list, member by member. */
  const addNewEntry = useCallback(
    (node: GraphNode, entry: GraphNewEntry) => {
      const { host, prefix } = addressOf(node);
      const declared = viewData.manifest.resources.find(
        (r) => r.name === host.name && r.kind === host.kind,
      );
      if (!declared) return;
      const next = structuredClone(declared.fields);
      for (const member of entry.members) {
        writeConcretePath(next, hostPath(prefix, member.path), structuredClone(member.value));
      }
      onUpdateResource(host.kind, host.name, next);
    },
    [viewData, onUpdateResource, addressOf],
  );

  /**
   * What a picked slot offers.
   *
   * Memoized per CONSTRAINT rather than per slot: the same `Sql.Connection` is
   * held by every statement in the module, and expanding an abstract to its
   * implementations is a graph walk — asking once per box would run it dozens
   * of times per re-layout, at keystroke rate.
   */
  const pickerOptions = useMemo(() => {
    const cache = new Map<string, { candidates: string[]; createKinds: string[]; kindNames: string[] }>();
    return (port: GraphPort) => {
      if (!moduleGraph || !refResolver) return { candidates: [], createKinds: [], kindNames: [] };
      const key = port.refs.join("|");
      const hit = cache.get(key);
      if (hit) return hit;
      const kinds = new Set<string>();
      for (const ref of port.refs) {
        for (const kind of structuredModel?.userFacingKindsForRef(ref) ?? []) kinds.add(kind);
      }
      const answer = {
        candidates: pickerCandidates(port, moduleGraph.nodes, refResolver),
        createKinds: [...kinds].sort(),
        kindNames: refKindNames(port.refs, structuredModel),
      };
      cache.set(key, answer);
      return answer;
    };
  }, [moduleGraph, refResolver, structuredModel]);

  /** Edit a call's argument map in the detail panel, typed by what the target
   *  declares it takes — the same contract `telo check` validates the site
   *  against, so the form and the checker cannot disagree. */
  const editRowInputs = useCallback(
    (node: GraphNode, row: GraphRow) => {
      const selection = rowInputsSelection(node, row, moduleGraph, structuredModel);
      if (selection) onSelect(onHost(node, selection));
    },
    [moduleGraph, structuredModel, onSelect, onHost],
  );

  /** A `targets:` step's arguments, chipped with the kind it calls. */
  const editTargetInputs = useCallback(
    (row: GraphRow) => {
      const selected = moduleGraph
        ? bootStepArguments(rootHost, row, moduleGraph, structuredModel)
        : undefined;
      if (selected) onSelect(selected);
    },
    [moduleGraph, rootHost, structuredModel, onSelect],
  );

  /**
   * The schema of the ENTRY a row stands for — see `entry-schema.ts`. The kind's
   * schema is the canonicalized one the panel itself renders from, so an entry
   * form and a resource form cannot disagree about what a field is.
   */
  const entrySchemaOf = useCallback(
    (node: GraphNode, row: GraphRow) => {
      const schema = kindSchemaOf(node);
      const entry = entrySchemaFor(schema, row.array, readConcretePath(fieldsOf(node), row.path));
      return entry ? { schema: entry, document: schema } : undefined;
    },
    [viewData, fieldsOf],
  );

  /**
   * What clicking a row shows in the panel beside the canvas.
   *
   * **A row IS an entry, and that is what it opens.** A mount, a route, a step
   * is a line of its host's configuration, and it carries its own:
   * a guard, an argument map, a retry budget, a path and a method. Selecting the
   * host answered a question the reader did not ask — its whole body, with the
   * one line they clicked somewhere inside it — and selecting the RESOURCE at
   * the far end answered a different one, which its own box already answers.
   *
   * It SELECTS, never navigates: the canvas stays where it is.
   *
   * A DECLARATION written at the site is the same rule one level in: it has no
   * document of its own, so the panel opens at the site, typed by the kind
   * written there.
   *
   * A row that cannot be typed falls back to the HOST — an entry written as a
   * bare reference (nothing to configure, and the panel edits an object body),
   * and one whose shape the form cannot render in full. Showing the host is a
   * worse answer than the entry and a much better one than a blank panel.
   */
  /** A card opens as the declaration it is: the form at its place in its box,
   *  typed by its kind. */
  const selectCard = useCallback(
    (card: GraphNode) => {
      const schema = kindSchemaOf(card);
      onSelect(
        onHost(card, {
          resource: { kind: card.kind, name: card.name },
          pointer: "/",
          // An unresolved kind still opens, as a declaration row's does.
          schema: schema ?? { type: "object", additionalProperties: true },
        }),
      );
    },
    [viewData, onSelect, onHost],
  );

  const selectRow = useCallback(
    (node: GraphNode, row: GraphRow) => {
      if (row.kind !== "inline" || !row.declares) {
        const entry = entrySchemaOf(node, row);
        if (entry) {
          onSelect(
            onHost(node, {
              resource: { kind: node.kind, name: node.name },
              pointer: jsonPointer(row.path),
              ...entry,
            }),
          );
          return;
        }
        const { host, prefix } = addressOf(node);
        if (prefix) selectCard(node);
        else onSelectResource(host.kind, host.name);
        return;
      }
      const schema = viewData.kinds.get(row.declares)?.schema;
      onSelect({
        resource: { kind: node.kind, name: node.name },
        pointer: jsonPointer(row.path),
        // An unresolved kind still opens: a free-form map is what the author
        // has, and refusing to open it would leave a typo uneditable here.
        schema: schema ?? { type: "object", additionalProperties: true },
      });
    },
    [entrySchemaOf, viewData, onSelect, onSelectResource, onHost, addressOf, selectCard],
  );

  /**
   * What the open wire picker offers: the names already declared that this site
   * would accept, then the kinds one could be created as.
   *
   * The SAME rule the drag and a picked slot's select use, so the three ways of
   * filling one slot cannot disagree about what fills it — and it is what keeps
   * an imported instance reachable now that it is a drawer row rather than a box
   * to drop onto. Per SITE, not per module: a step's `invoke:` accepts a dozen
   * kinds in a real app while a connection slot accepts exactly one.
   */
  const wireOptions = useMemo(() => {
    if (!wiring || !moduleGraph || !refResolver) return undefined;
    // An export list takes any resource: what it offers is what is not exported
    // yet, and every kind a resource may be declared as.
    if (wiring.site.plain) {
      return {
        candidates: [
          ...new Set(
            exportableNodes(moduleGraph, exportedSet, reservedNames).map(exportName),
          ),
        ].sort(),
        createKinds: [...viewData.kinds.values()]
          .map((kind) => kind.fullKind)
          .filter((kind) => !isModuleRootKind(kind))
          .sort(),
      };
    }
    const stated = newEntriesOf(wiring.site.source, wiring.site);
    const createKinds = new Set<string>();
    for (const ref of siteRefs(wiring.site)) {
      for (const kind of structuredModel?.userFacingKindsForRef(ref) ?? []) createKinds.add(kind);
    }
    // An entry is added to `targets:` to name what no entry names yet.
    const taken = wiring.site.appends && wiring.site.source.root ? bootedIds : undefined;
    return {
      candidates: [
        ...new Set(
          referenceableTargets(wiring.site, moduleGraph.nodes, refResolver)
            .filter((node) => !taken?.has(node.id))
            .map(referenceName),
        ),
      ].sort(),
      createKinds: [...createKinds].sort(),
      inlineKinds: [...createKinds]
        .filter((kind) => spellingFor(wiring.site, { kind }, refResolver)?.acceptsInline === true)
        .sort(),
      newEntries: stated ? newEntryChoices(stated.entries, wiring.site) : [],
      newEntriesHeading: stated?.steps ? "Control flow" : "Other shapes",
    };
  }, [wiring, moduleGraph, refResolver, structuredModel, bootedIds, exportedSet, reservedNames, viewData]);

  /**
   * What follows a write that appends to the module root's `targets:`. An invoke
   * step takes arguments, so its form opens at once, typed by the called
   * resource; a bare entry has nothing to fill in.
   */
  const afterAppend = useCallback(
    (host: GraphNode, concretePath: string, target: GraphNode | undefined) => {
      if (!rootDrawn || !host.root || !moduleGraph || !target) return;
      const index = appendedIndex(concretePath);
      if (index === undefined || concretePath !== `${BOOT_FIELD}[${index}].invoke`) return;
      onSelect(newBootStepArguments(rootHost, index, target, moduleGraph, structuredModel));
    },
    [rootDrawn, moduleGraph, onSelect, rootHost, structuredModel],
  );

  /**
   * Fill the open site with a name, or with a resource created for it.
   *
   * WHICH spelling the reference lands in follows from what was picked — a site
   * with several spellings accepts different kinds at each — so a reader picks a resource and never a syntax. A choice no spelling
   * accepts is dropped rather than written somewhere it would fail: the picker
   * offered only what one of them takes, so there is nothing to report.
   */
  const fillWire = useCallback(
    (choice: { reference: string } | { createKind: string; inline: boolean; createName?: string }) => {
      if (!wiring || !moduleGraph || !refResolver || !onWriteRef) return;
      const existing =
        "reference" in choice
          ? moduleGraph.nodes.find((node) => nameFor(wiring.site, node) === choice.reference)
          : undefined;
      const target = existing ?? ("createKind" in choice ? { kind: choice.createKind } : undefined);
      const spelling = target ? spellingFor(wiring.site, target, refResolver) : undefined;
      if (spelling) {
        // A call created here has nothing to send yet: its argument map is
        // started empty, so what is missing is reported there.
        const inputs =
          "createKind" in choice
            ? emptyInputsMember(
                kindSchemaOf(wiring.site.source),
                spelling.concretePath,
                !!structuredModel?.inputTypeForKind(choice.createKind),
              )
            : undefined;
        onWriteRef([
          refWrite(wiring.site.source, spelling.concretePath, {
            ...withMembers(spelling),
            ...(inputs ? { after: [inputs] } : {}),
            target: "reference" in choice ? choice.reference : null,
            ...("createKind" in choice ? { createKind: choice.createKind } : {}),
            ...("createKind" in choice && choice.createName ? { createName: choice.createName } : {}),
            ...("createKind" in choice && choice.inline && spelling.acceptsInline ? { createInline: true as const } : {}),
            ...plainFlag(wiring.site),
          }),
        ]);
        if (wiring.site.appends) afterAppend(wiring.site.source, spelling.concretePath, existing);
      }
      setWiring(null);
      setCreating(null);
    },
    [wiring, moduleGraph, refResolver, structuredModel, kindSchemaOf, onWriteRef, afterAppend, refWrite],
  );

  /** Writes land in the module root, so the toggle needs IT to be editable. */
  const bootEditable =
    bootWritable &&
    !!moduleGraph?.root &&
    (!moduleGraph.root.module || isEditableModule(moduleGraph.root.module));

  /** Where an entry for a resource is appended to the module root's `targets`. */
  const targetsSite = useMemo(
    () =>
      moduleGraph?.root
        ? appendSite(moduleGraph.root, BOOT_FIELD, { fields: resource.fields })
        : null,
    [moduleGraph, resource],
  );

  /**
   * Add a resource to `targets`, or take it out.
   *
   * Adding writes the first spelling the slot accepts it in — a bare `!ref` to
   * start it, an invoke step to call it. Removing takes out every entry naming
   * it, an invoke step included, a lone one as a sequence edit so the rest keep
   * their tags and comments; several at once go through one field write, since
   * two sequence edits in a row would each read the workspace the other had not
   * written yet.
   */
  const toggleTarget = useCallback(
    (node: GraphNode) => {
      const named = bootMarkersById.get(node.id) ?? [];
      if (named.length === 0) {
        const spelling =
          targetsSite && refResolver ? spellingFor(targetsSite, node, refResolver) : undefined;
        if (!spelling || !onWriteRef) return;
        onWriteRef([
          { source: rootHost, concretePath: spelling.concretePath, target: referenceName(node), ...withMembers(spelling) },
        ]);
        afterAppend(moduleGraph!.root!, spelling.concretePath, node);
        return;
      }
      if (named.length === 1 && onRemoveField && moduleGraph?.root) {
        removeEntry(moduleGraph.root, `${BOOT_FIELD}[${named[0].index}]`);
        return;
      }
      onUpdateResource(resource.kind, resource.name, {
        ...resource.fields,
        [BOOT_FIELD]: withoutBootEntries(
          resource.fields[BOOT_FIELD],
          named.map((marker) => marker.index),
        ),
      });
    },
    [
      resource,
      rootHost,
      bootMarkersById,
      targetsSite,
      refResolver,
      moduleGraph,
      onWriteRef,
      afterAppend,
      onUpdateResource,
      onRemoveField,
      removeEntry,
    ],
  );

  /** Where an entry for a resource is appended to the module root's `exports.resources`. */
  const exportSite = useMemo(
    () =>
      exportsRoot && moduleGraph?.root
        ? appendSite(moduleGraph.root, EXPORT_RESOURCES, { fields: resource.fields })
        : null,
    [exportsRoot, moduleGraph, resource],
  );

  /** Export a resource, or stop exporting it. */
  const toggleExport = useCallback(
    (node: GraphNode) => {
      const root = moduleGraph?.root;
      if (!root) return;
      const name = exportName(node);
      const rows = root.rows.filter((row) => row.array === EXPORT_RESOURCES && row.name === name);
      if (rows.length === 0) {
        const spelling = exportSite?.spellings[0];
        if (!spelling || !onWriteRef) return;
        onWriteRef([{ source: rootHost, concretePath: spelling.concretePath, target: name, asName: true }]);
        return;
      }
      if (rows.length === 1 && onRemoveField) {
        removeEntry(root, rows[0].path);
        return;
      }
      const written = isRecord(resource.fields.exports) ? resource.fields.exports : {};
      const kept = (Array.isArray(written.resources) ? written.resources : []).filter(
        (entry) => entry !== name,
      );
      onUpdateResource(resource.kind, resource.name, {
        ...resource.fields,
        exports: { ...written, resources: kept },
      });
    },
    [moduleGraph, exportSite, onWriteRef, onRemoveField, removeEntry, onUpdateResource, resource, rootHost],
  );

  /** Where the `+` beside the Kinds header was pressed, while its menu is open. */
  const [kindMenu, setKindMenu] = useState<ScreenPoint | null>(null);
  const exportKind = useCallback(
    (name: string) => {
      const listed = readConcretePath(resource.fields, EXPORT_KINDS);
      onWriteRef?.([
        {
          source: rootHost,
          concretePath: `${EXPORT_KINDS}[${Array.isArray(listed) ? listed.length : 0}]`,
          target: name,
          asName: true,
        },
      ]);
      setKindMenu(null);
    },
    [resource, rootHost, onWriteRef],
  );

  /** What a click on an export entry opens: a kind rings its instances in the
   *  drawer, a resource opens, and a browser entry opens as YAML. */
  const openExportRow = useCallback(
    (row: GraphRow) => {
      const root = moduleGraph?.root;
      if (!moduleGraph || !root) return;
      if (row.array === EXPORT_BROWSER) {
        onSelect(browserEntrySelection(rootHost, row.index, moduleSchema));
        return;
      }
      if (row.array === EXPORT_KINDS) {
        patch({ kindsOpen: true, kind: kindOfEntry(moduleGraph, row.name ?? "") ?? null });
        return;
      }
      const to = moduleGraph.edgesFrom(root.id).find((edge) => edge.row === row.id)?.to;
      const target = to ? moduleGraph.nodeById(to) : undefined;
      if (target) onSelectResource(target.kind, target.name);
    },
    [moduleGraph, rootHost, moduleSchema, onSelect, onSelectResource, patch],
  );

  /** What a click on a `targets:` entry opens — see `bootEntryOpening`. */
  const openTargetRow = useCallback(
    (row: GraphRow) => {
      if (!moduleGraph) return;
      const entries = resource.fields[BOOT_FIELD];
      const opening = bootEntryOpening(
        rootHost,
        row,
        Array.isArray(entries) ? entries[row.index] : undefined,
        moduleGraph,
        structuredModel,
        moduleSchema,
      );
      if (!opening) return;
      if ("select" in opening) onSelect(opening.select);
      else onSelectResource(opening.resource.kind, opening.resource.name);
    },
    [moduleGraph, resource, rootHost, structuredModel, moduleSchema, onSelect, onSelectResource],
  );

  /** A dispatch slot's row opens the entry it names. */
  const openDispatchRow = useCallback(
    (row: GraphRow) => {
      const target = row.targetNode ? moduleGraph?.nodeById(row.targetNode) : undefined;
      if (target) onSelectResource(target.kind, target.name);
    },
    [moduleGraph, onSelectResource],
  );

  /** A reference's pill selects what it names — a box, or a drawer row. */
  const selectTarget = useCallback(
    (site: SlotSite) => {
      const target = site.targetNode ? moduleGraph?.nodeById(site.targetNode) : undefined;
      if (target) onSelectResource(target.kind, target.name);
    },
    [moduleGraph, onSelectResource],
  );

  const selectRef = useCallback(
    (target: string) => {
      const node = moduleGraph?.nodes.find((candidate) => referenceName(candidate) === target);
      if (node) onSelectResource(node.kind, node.name);
      else toast.error("Nothing to edit", { description: `${target} does not resolve to a resource in this module.` });
    },
    [moduleGraph, onSelectResource],
  );

  /** The flow elements last handed over, and each node's queries — see `stable-flow-elements.ts`. */
  const stableFlow = useRef<StableFlow | null>(null);
  const queryCache = useRef(new Map<string, { answers: string; fn: unknown }>());
  const { nodes, edges } = useMemo(() => {
    if (!moduleGraph || !layout) return { nodes: [] as FlowNode[], edges: [] as Edge[] };
    const stable = (stableFlow.current ??= createStableFlow());

    // Each query a box calls while it renders, kept the same function while its
    // answers for that node are the same — see `stable-flow-elements.ts`.
    const query = <F,>(id: string, name: string, answers: string, make: () => F): F => {
      const key = `${id}\0${name}`;
      const held = queryCache.current.get(key);
      if (held && held.answers === answers) return held.fn as F;
      const fn = make();
      queryCache.current.set(key, { answers, fn });
      return fn;
    };
    const openQuery = (id: string) => {
      const prefix = propKey(id, "");
      const shut = [...collapsed].filter((key) => key.startsWith(prefix)).sort();
      return query(id, "isOpen", shut.join("\n"), () => {
        const closed = new Set(shut);
        return (property: string) => !closed.has(propKey(id, property));
      });
    };
    const gripQuery = (node: GraphNode) => {
      const grips = new Map(node.rows.map((row) => [row.id, rowMoves(node, row, relocatable)] as const));
      return query(node.id, "rowGrip", JSON.stringify([...grips]), () => (row: GraphRow) =>
        grips.get(row.id) ?? rowMoves(node, row, relocatable),
      );
    };
    const pickerQuery = (node: GraphNode) => {
      const answers = new Map(
        [...node.ports, ...railPorts(node)].map((port) => [port.refs.join("|"), pickerOptions(port)] as const),
      );
      return query(node.id, "pickerOptions", JSON.stringify([...answers]), () => (port: GraphPort) =>
        answers.get(port.refs.join("|")) ?? pickerOptions(port),
      );
    };

    const { collapsedBySource, heldBy } = drawing;

    // Zones the selected box opens — its members get the region highlight,
    // which is what "inside this transaction" looks like when the members are
    // not contiguous on the canvas and no box can be drawn around them.
    const inZone = new Set<string>();
    const zonesByOwner = new Map<string, { site: string; attributes: Record<string, string> }[]>();
    for (const region of moduleGraph.regions) {
      if (region.kind !== "zone") continue;
      if (region.owner === selectedId) for (const member of region.members) inZone.add(member);
      zonesByOwner.set(region.owner, [
        ...(zonesByOwner.get(region.owner) ?? []),
        { site: region.site, attributes: { ...(region.attributes ?? {}) } },
      ]);
    }

    const kindInstances = new Set(
      selectedKind ? (moduleGraph.kinds.find((k) => k.id === selectedKind)?.instances ?? []) : [],
    );
    // Selecting a declaration in a drawer rings whatever reaches it — the ring
    // is what stands in for the line the canvas no longer draws. Read off EVERY
    // edge, not the drawn ones: the collapsed hold IS the relation being asked
    // about.
    const reaching = nodesReaching(moduleGraph, selectedId);
    const mirrorOf = new Map((mirrored?.mirrors ?? []).map((m) => [m.node.id, m.targetId] as const));

    const shown = layout.placed.filter(
      (placed) =>
        !justDeleted?.has(placed.node.id) && !(placed.parent && justDeleted?.has(placed.parent)),
    );
    const shownIds = new Set(shown.map((placed) => placed.node.id));
    const flowNodes: FlowNode[] = shown.map((placed) => {
      const node = placed.node;
      const collapsed = [...(collapsedBySource.get(node.id) ?? new Map()).entries()].map(
        ([slot, targets]) => ({ slot, targets: targets as string[] }),
      );
      // The canonical kind first: an instance a library declared as
      // `kind: Self.WriteLine` is only in the kind table under the name its
      // owning module gives it.
      const schema = kindSchemaOf(node);
      // A template body draws what it reaches without owning it — the module's
      // resource, what the instance supplies — and neither is written from it.
      const foreign = node.ownership === "enclosing" || node.ownership === "forwarded";
      const editable = !foreign && (!node.module || isEditableModule(node.module));
      // Ordered rows only: a declaration written at a dispatch site borrows its
      // host's array so it groups into the right branch, and counting it would
      // give the last real step a "move down" past a row that cannot move.
      const rowCountByArray: Record<string, number> = {};
      for (const row of node.rows) {
        if (!isOrderedRow(row)) continue;
        rowCountByArray[row.array] = (rowCountByArray[row.array] ?? 0) + 1;
      }
      const isMirror = mirrorOf.has(node.id);
      // Asked about only where this module declares it: that is the file named.
      const declaredHere = viewData.manifest.resources.find(
        (r) => r.name === node.name && r.kind === node.kind,
      );
      const declaredFile = declaredHere ? (declaredHere.sourceFile ?? viewData.manifest.filePath) : undefined;
      const named = isMirror ? undefined : bootMarkersById.get(node.id);
      const bootStep = named ? bootStepFor(node.id) : undefined;
      const isListNode = rootDrawn && !!node.root;
      const isExportsNode = isListNode && exportsRoot;
      const isDispatchNode = isListNode && !!rootDispatch;
      const isTargetsNode = isListNode && !exportsRoot && !rootDispatch;
      const exportedHere = exportsRoot && !isMirror && !node.root && exportedSet.has(exportName(node));
      // What moving this resource into the slot naming it comes to: the move,
      // or the reason there is none and what to change to allow it.
      const inlineActionOf = (target: GraphNode): { reason?: string; onInline: () => void } => {
        const none = { onInline: () => undefined };
        if (!moduleGraph || !onInlineReference) return none;
        if (exportedSet.has(exportName(target))) {
          return {
            ...none,
            reason: `Exported by this module, so importers reach it by name, and an inline declaration has none. Remove it from the exports first, then move it inline.`,
          };
        }
        const edges = moduleGraph.edgesTo(target.id).filter((edge) => !edge.coReferrer && !edge.call);
        const place = (edge: (typeof edges)[number]): string => {
          const from = moduleGraph.nodeById(edge.from);
          if (!from || from.root) return edge.read ?? edge.path;
          // A declaration written inline has no name: it is the kind inside its holder.
          let owner = from;
          while (!owner.name && owner.owner) owner = moduleGraph.nodeById(owner.owner) ?? owner;
          const holder = from.name || `an inline ${from.kind} in ${owner.name || "this module"}`;
          return `${edge.read ?? edge.path} of ${holder}`;
        };
        if (edges.length === 0) {
          return { ...none, reason: "Nothing references it yet. Link it to a slot first, then it can be moved into that slot." };
        }
        if (edges.length > 1) {
          return {
            ...none,
            reason: `Referenced from ${edges.length} places: ${edges.map(place).join("; ")}. An inline declaration lives in one slot, so remove the other references until one is left, then move it inline.`,
          };
        }
        const edge = edges[0]!;
        const from = moduleGraph.nodeById(edge.from);
        if (!from) return none;
        if (edge.read !== undefined) {
          return { ...none, reason: `Read by an expression (${place(edge)}), not held in a slot. Remove the expression first; only a slot can hold it inline.` };
        }
        const refusal = inlineSlotRefusal(
          moduleGraph,
          { kind: from.kind, name: from.name },
          edge.path,
          target.name,
          (owner, field) => portTitlesFor(kindSchemaOf(owner), [field])[field] ?? field,
          undefined,
        );
        if (refusal) return { ...none, reason: `${refusal} Reference it from a slot that takes a declaration to move it inline.` };
        return {
          onInline: () =>
            onInlineReference({ kind: from.kind, name: from.name }, concretePathToPointer(edge.path), {
              kind: target.kind,
              name: target.name,
            }),
        };
      };
      const canToggleExport =
        exportsRoot &&
        !isMirror &&
        bootEditable &&
        node.ownership !== "enclosing" &&
        (exportedHere || exportRefusal(node, exportedSet, reservedNames) === undefined);
      const toggleAction =
        !isMirror && !node.root && bootEditable && !exportsRoot && refResolver
          ? targetsToggleAction(node, targetsSite, refResolver, !!named && named.length > 0)
          : undefined;
      const data: GraphBoxData = {
        node,
        ...(isMirror ? { mirror: true } : {}),
        ...(node.external ? { kindLabel: kindAsWritten(moduleGraph, node) } : {}),
        ...(named && named.length > 0 ? { inTargets: true } : {}),
        targetsTitle: listTitle,
        ...(isExportsNode
          ? {
              listNode: {
                title: listTitle,
                subject: resource.name,
                tooltip: exportsTooltip(resource.name),
                hint: exportsEmptyHint(resource.name, titles),
                icon: "exports" as const,
                single: false,
              },
            }
          : {}),
        ...(isTargetsNode
          ? {
              listNode: {
                title: listTitle,
                subject: rootSubject,
                tooltip: `Runs in this order when ${rootSubject} starts.`,
                hint: targetsEmptyHint(rootSubject),
                addLabel: ADD_TARGET_LABEL,
                icon: "run" as const,
                single: true,
              },
            }
          : {}),
        ...(isDispatchNode
          ? {
              listNode: {
                title: listTitle,
                subject: rootSubject,
                tooltip: `What ${rootSubject} dispatches to.`,
                hint: `${rootSubject} dispatches to nothing yet. Drag from here to an entry to fill it.`,
                icon: "dispatch" as const,
                single: true,
              },
            }
          : {}),
        ...(exportedHere ? { exported: true } : {}),
        ...(canToggleExport ? { onToggleExport: () => toggleExport(node) } : {}),
        ...(isExportsNode && bootEditable && onWriteRef
          ? { onAddKind: (at: ScreenPoint) => setKindMenu(at) }
          : {}),
        ...(toggleAction ? { onToggleTarget: () => toggleTarget(node) } : {}),
        ...(!isMirror && !isListNode && editable && declaredHere && onWriteRef && onDeleteResource
          ? { onDelete: () => onDeleteResource(node.kind, node.name) }
          : {}),
        ...(!isMirror && !isListNode && editable && declaredHere && onWriteRef && onInlineReference
          ? { inlineAction: inlineActionOf(node) }
          : {}),
        ...(agentCompose && !isMirror && !isListNode && declaredFile !== undefined
          ? {
              onAskAgent: () =>
                agentCompose.compose(
                  askAboutResourcePrompt({
                    kind: node.kind,
                    name: node.name,
                    file: agentCompose.workspaceFile(declaredFile),
                  }),
                ),
            }
          : {}),
        ...(mirrored?.fanIn.get(node.id) ? { fanIn: mirrored.fanIn.get(node.id) } : {}),
        depth: placed.depth,
        owned: (layout.ownedBy.get(node.id) ?? []).length,
        selected: selectedResource?.name === node.name && selectedResource?.kind === node.kind,
        portTitles: portLabelsOf(node, schema),
        addLabels: addLabelsOf(node, schema),
        collapsedHolds: collapsed,
        ...(heldBy.get(node.id) ? { heldBy: heldBy.get(node.id) } : {}),
        ...(isUnwired(node, moduleGraph)
          ? {
              unwired: true,
              ...(rootDrawn
                ? {
                    unwiredHint: exportsRoot
                      ? `Nothing reaches this. Drag from ${listTitle} to export it, or reference it from another resource.`
                      : rootDispatch
                        ? `Nothing reaches this. Drag from ${listTitle} to dispatch to it, or reference it from another resource.`
                        : `Nothing reaches this. Drag from ${listTitle} to run it when ${rootSubject} starts, or reference it from another resource.`,
                  }
                : {}),
            }
          : {}),
        ...(isEntryPoint(node, moduleGraph) ? { entryPoint: true } : {}),
        ...(zonesByOwner.get(node.id) ? { zones: zonesByOwner.get(node.id) } : {}),
        ...(inZone.has(node.id) ? { inZone: true } : {}),
        ...(kindInstances.has(node.id) ||
        reaching.has(node.id) ||
        (selectedId && mirrorOf.get(node.id) === selectedId)
          ? { ofSelectedKind: true }
          : {}),
        ...((node.external || node.ownership === "enclosing") && !editable
          ? { readOnly: true }
          : {}),
        // A forwarded field is named by the kind it belongs to — the node's
        // kind — so its label is that schema's title for the field.
        ...(node.ownership === "forwarded"
          ? { label: portTitlesFor(schema, [node.name])[node.name] ?? node.name }
          : {}),
        isOpen: openQuery(node.id),
        onToggleProperty: (property: string) => toggleProperty(node.id, property),
        ...(!isMirror && layout.slots?.index.get(node.id)
          ? {
              slots: layout.slots.index.get(node.id)!.layout,
              onToggleSlot: (site: SlotSite) => toggleSlot(site.key, site.open, node.id),
              onSelectTarget: selectTarget,
              onToggleFold: (key: string, open: boolean) => toggleSlot(key, open, node.id),
            }
          : {}),
        ...(editable && onMoveField
          ? {
              rowGrip: gripQuery(node),
              entryGrip: true,
              onMoveEntry: (item: string, toIndex: number) => moveEntry(node, item, toIndex),
            }
          : {}),
        ...(editable && onRemoveField
          ? { onRemoveEntry: (item: string, label: string) => removeEntry(node, item, label) }
          : {}),
        rowCountByArray,
        // Row editing is offered only where a write can land: a published
        // import's files are not the workspace's, so the controls are absent
        // rather than present-and-refusing.
        ...(editable && onMoveField
          ? {
              onMoveRow: (row: GraphRow, toIndex: number) => moveEntry(node, row.path, toIndex),
            }
          : {}),
        ...(editable && onRemoveField
          ? { onRemoveRow: (row: GraphRow) => removeEntry(node, row.path, removedRowLabel(row)) }
          : {}),
        ...(editable
          ? {
              onEditRowInputs: (row: GraphRow) =>
                isTargetsNode ? editTargetInputs(row) : editRowInputs(node, row),
            }
          : {}),
        // Offered from the DECLARED arrays, so a server with no mounts can be
        // given its first one — the rows are what exists, not what may exist.
        ...(editable && node.rowArrays.length > 0
          ? {
              // An empty entry is no `targets:` entry: it is added by dropping a
              // resource on the list, which writes one that names it.
              ...(isListNode ? {} : { onAddRow: (array: string) => addRow(node, array) }),
              arrayLabels: Object.fromEntries(
                node.rowArrays.map((a) => [
                  a.field,
                  // The node's own header names the list.
                  isTargetsNode && a.field === BOOT_FIELD
                    ? "Entries"
                    : (portTitlesFor(schema, [a.field])[a.field] ?? a.field),
                ]),
              ),
            }
          : {}),
        ...(isExportsNode
          ? {
              arrayLabels: Object.fromEntries(
                node.rowArrays.map((a) => [a.field, exportListTitle(titles, a.field) ?? a.field]),
              ),
            }
          : {}),
        ...(editable && onWriteRef
          ? {
              appendArrays: appendableArrays(node, appendContextOf(node)),
            }
          : {}),
        ...(editable && onWriteRef && !isListNode
          ? {
              onAddAt: (array: string, at: ScreenPoint) => {
                const site = appendSite(node, array, appendContextOf(node));
                if (site) setWiring({ site, at });
              },
              appendLabels: appendLabelsOf(node, (field) => portTitlesFor(schema, [field])[field] ?? field, schema),
            }
          : {}),
        ...(editable && onWriteRef ? { connectable: true } : {}),
        ...(editable && onWriteRef && isListNode
          ? {
              bodyArray: bodyAppendArray(node, appendContextOf(node)),
              onAddAt: (array: string, at: ScreenPoint) => {
                const site = appendSite(node, array, appendContextOf(node));
                if (site) setWiring({ site, at });
              },
            }
          : {}),
        ...(editable && onWriteRef
          ? {
              // Emptying a slot is the same write whether it held a reference
              // or a declaration: the site goes back to unfilled. It is the
              // write deleting an edge already performs, offered where the slot
              // draws no edge to delete.
              onClearSlot: (concretePath: string) =>
                onWriteRef([
                  {
                    source: { kind: node.kind, name: node.name },
                    concretePath: clearedPath(node, concretePath),
                    target: null,
                  },
                ]),
              onCreateAtSlot: (concretePath: string, at: ScreenPoint) => {
                const site = siteOfHandle(node, handleId(concretePath));
                // The site is looked up by HANDLE rather than trusted from the
                // caller, so what is offered is the slot's own — one rule for
                // the `+` and for the drag that ends in space.
                if (site) setWiring({ site, at });
              },
            }
          : {}),
        ...(editable && onExtractInline
          ? {
              onExtractInline: (concretePath: string, kind: string) =>
                setExtracting({
                  host: { kind: node.kind, name: node.name },
                  pointer: jsonPointer(concretePath),
                  kind,
                }),
            }
          : {}),
        pickerOptions: pickerQuery(node),
        onSelectRef: selectRef,
        ...(editable && onFindModule ? { onFindModule: (query: string) => onFindModule(query) } : {}),
        // A picked slot writes the same reference a drag does, through the same
        // path — so filling one by select and filling it by wire cannot land
        // differently. `createKind` rides the write, because creating the
        // resource and pointing at it must be ONE workspace mutation.
        ...(editable && onWriteRef
          ? {
              onPickRef: (concretePath: string, target: string | null) =>
                onWriteRef([
                  { source: { kind: node.kind, name: node.name }, concretePath, target },
                ]),
              onCreateRef: (concretePath: string, createKind: string) =>
                onWriteRef([
                  {
                    source: { kind: node.kind, name: node.name },
                    concretePath,
                    target: null,
                    createKind,
                  },
                ]),
            }
          : {}),
        ...(node.ownership === "forwarded"
          ? {}
          : {
              onOpen: () => {
                // A list node opens nothing: the canvas draws all of its list.
                // A boot-invoked imported instance has no form of its own: its arguments are the step's.
                if (node.external && bootStep) onSelect(bootStep);
                else if (!isListNode) onSelectResource(node.kind, node.name);
              },
            }),
        // A row click SELECTS — the panel shows this resource's body beside the
        // canvas. It used to navigate into the target, which replaced the whole
        // surface with that resource's editor: a click on a row is a request to
        // see the row, never to leave the picture it is in.
        //
        // A DECLARATION written at a dispatch site is the one row whose click
        // means something narrower: it has no document of its own, so the panel
        // is opened at the site itself, typed by the kind written there. That is
        // the only way to edit one without first giving it a name.
        onSelectRow: (row: GraphRow) =>
          isExportsNode
            ? openExportRow(row)
            : isTargetsNode
              ? openTargetRow(row)
              : isDispatchNode
                ? openDispatchRow(row)
                : selectRow(node, row),
      };
      return {
        id: node.id,
        type: "box",
        deletable: false,
        // Only edges are selectable — a box is opened, not selected, and making
        // it selectable would mean maintaining node selection state for a
        // gesture that does nothing.
        selectable: false,
        position: { x: placed.x, y: placed.y },
        width: placed.width,
        height: placed.height,
        data: data as unknown as Record<string, unknown>,
        draggable: false,
        // An owned declaration is drawn inside the box that declares it, which
        // is what `parentId` means to xyflow: its position is relative, and it
        // moves and clips with its owner.
        ...(placed.parent ? { parentId: placed.parent, extent: "parent" as const } : {}),
      };
    });

    // Every card, inside the box or card holding it: placed by the walk the
    // layout read, and moving with its holder as xyflow's `parentId` says.
    const cardData = (card: CardPlacement): GraphBoxData => {
      const node = card.node;
      const { host, prefix } = addressOf(node);
      const hostRef = { kind: host.kind, name: host.name };
      const editable = !host.module || isEditableModule(host.module);
      const schema = kindSchemaOf(node);
      const rowCountByArray: Record<string, number> = {};
      for (const row of node.rows) {
        if (isOrderedRow(row)) rowCountByArray[row.array] = (rowCountByArray[row.array] ?? 0) + 1;
      }
      return {
        node,
        depth: card.depth,
        owned: 0,
        selected:
          !!selection &&
          selection.resource.kind === host.kind &&
          selection.resource.name === host.name &&
          selection.pointer === jsonPointer(prefix),
        portTitles: portLabelsOf(node, schema),
        addLabels: addLabelsOf(node, schema),
        collapsedHolds: [],
        ...(node.external ? { kindLabel: kindAsWritten(moduleGraph, node) } : {}),
        slots: card.layout,
        // Where its diagnostics are found: on the named box holding it, under its path there.
        diagnosticsHost: (({ host, prefix }) => ({ name: host.name, prefix }))(addressOf(node)),
        card: { open: card.layout.open, onToggle: () => toggleSlot(cardKey(node.id), card.layout.open, node.id) },
        isOpen: openQuery(node.id),
        onToggleProperty: (property: string) => toggleProperty(node.id, property),
        onToggleSlot: (site: SlotSite) => toggleSlot(site.key, site.open, node.id),
        onToggleFold: (key: string, open: boolean) => toggleSlot(key, open, node.id),
        onSelectTarget: selectTarget,
        rowCountByArray,
        onOpen: () => selectCard(node),
        ...(editable && onMoveField
          ? {
              rowGrip: gripQuery(node),
              entryGrip: true,
              onMoveEntry: (item: string, toIndex: number) => moveEntry(node, item, toIndex),
            }
          : {}),
        ...(editable && onRemoveField
          ? { onRemoveEntry: (item: string, label: string) => removeEntry(node, item, label) }
          : {}),
        ...(editable && (onExtractInline || onMoveField) ? { cardDrag: true } : {}),
        ...(editable && onExtractInline
          ? { onExtract: () => setExtracting({ host: hostRef, pointer: jsonPointer(prefix), kind: node.kind }) }
          : {}),
        ...(editable && onWriteRef && onRemoveField ? { onRemoveCard: () => removeCard(node) } : {}),
        onSelectRow: (row: GraphRow) => selectRow(node, row),
        pickerOptions: pickerQuery(node),
        onSelectRef: selectRef,
        ...(editable && onFindModule ? { onFindModule: (query: string) => onFindModule(query) } : {}),
        ...(editable && onMoveField
          ? {
              onMoveRow: (row: GraphRow, toIndex: number) => moveEntry(node, row.path, toIndex),
            }
          : {}),
        ...(editable && onRemoveField
          ? { onRemoveRow: (row: GraphRow) => removeEntry(node, row.path, removedRowLabel(row)) }
          : {}),
        ...(editable ? { onEditRowInputs: (row: GraphRow) => editRowInputs(node, row) } : {}),
        ...(editable && node.rowArrays.length > 0
          ? {
              onAddRow: (array: string) => addRow(node, array),
              arrayLabels: Object.fromEntries(
                node.rowArrays.map((a) => [a.field, portTitlesFor(schema, [a.field])[a.field] ?? a.field]),
              ),
            }
          : {}),
        ...(editable && onWriteRef
          ? {
              appendArrays: appendableArrays(node, appendContextOf(node)),
              onAddAt: (array: string, at: ScreenPoint) => {
                const site = appendSite(node, array, appendContextOf(node));
                if (site) setWiring({ site, at });
              },
              appendLabels: appendLabelsOf(node, (field) => portTitlesFor(schema, [field])[field] ?? field, schema),
              connectable: true,
              onClearSlot: (concretePath: string) =>
                onWriteRef([refWrite(node, clearedPath(node, concretePath), { target: null })]),
              onCreateAtSlot: (concretePath: string, at: ScreenPoint) => {
                const site = siteOfHandle(node, handleId(concretePath));
                if (site) setWiring({ site, at });
              },
              onPickRef: (concretePath: string, target: string | null) =>
                onWriteRef([
                  refWrite(node, target === null ? clearedPath(node, concretePath) : concretePath, { target }),
                ]),
              onCreateRef: (concretePath: string, createKind: string) =>
                onWriteRef([refWrite(node, concretePath, { target: null, createKind })]),
            }
          : {}),
      };
    };
    const cardNodes: FlowNode[] = [];
    for (const placed of shown) {
      const entry = mirrorOf.has(placed.node.id) ? undefined : layout.slots?.index.get(placed.node.id);
      const walk = (holder: { node: GraphNode; cards: CardPlacement[] }): void => {
        for (const card of holder.cards) {
          cardNodes.push({
            id: card.node.id,
            type: "box",
            deletable: false,
            selectable: false,
            draggable: false,
            parentId: holder.node.id,
            position: { x: card.x, y: card.y },
            width: card.width,
            height: card.height,
            data: cardData(card) as unknown as Record<string, unknown>,
          });
          walk(card.layout);
        }
      };
      if (entry) walk(entry.layout);
    }
    for (const card of cardNodes) shownIds.add(card.id);
    flowNodes.push(...cardNodes);

    const flowEdges: Edge[] = (mirrored?.edges ?? visible.edges)
      .map((edge) => {
        // On a canvas of slots, an edge leaves the socket the walk placed —
        // a card's own included — or docks on its box.
        const socket = layout.slots?.socket(edge);
        const source = socket?.node ?? (layout.slots ? layout.slots.boxOf(edge.from) : edge.from);
        const path = layout.slots ? socket?.handle : sourcePathOf(edge);
        return { edge, source, path };
      })
      .filter(({ edge, source }) => edge.to && shownIds.has(source) && shownIds.has(edge.to))
      .map(({ edge, source, path }) => {
        const selected = selectedEdges.has(edge.id);
        const data: RoutedEdgeData = {
          ...(layout.routes.get(edge.id) ? { points: layout.routes.get(edge.id) } : {}),
          ...(edge.read ? { label: edge.read } : {}),
        };
        return {
          id: edge.id,
          type: "routed",
          source,
          target: edge.to!,
          ...(path ? { sourceHandle: handleId(path) } : {}),
          animated: false,
          selected,
          style: edgeStyle(edge, selected),
          data,
        };
      });

    const drawnIds = new Set(flowNodes.map((n) => n.id));
    for (const key of queryCache.current.keys()) {
      if (!drawnIds.has(key.slice(0, key.lastIndexOf("\0")))) queryCache.current.delete(key);
    }
    return { nodes: stableNodes(stable, flowNodes, QUERIES), edges: stableEdges(stable, flowEdges) };
  }, [
    moduleGraph,
    layout,
    drawing,
    visible,
    sourcePathOf,
    isOpen,
    selectedKind,
    selectedId,
    selectedResource,
    viewData,
    toggleProperty,
    isEditableModule,
    editRowInputs,
    addRow,
    onMoveField,
    onRemoveField,
    onWriteRef,
    onDeleteResource,
    onExtractInline,
    onInlineReference,
    onSelectResource,
    selectedEdges,
    justDeleted,
    mirrored,
    pickerOptions,
    selectRow,
    bootMarkersById,
    bootStepFor,
    onSelect,
    bootEditable,
    refResolver,
    toggleTarget,
    targetsSite,
    rootDrawn,
    listTitle,
    resource,
    rootHost,
    moduleSchema,
    appendContextOf,
    openTargetRow,
    editTargetInputs,
    agentCompose,
    exportsRoot,
    titles,
    exportedSet,
    reservedNames,
    toggleExport,
    openExportRow,
    selectTarget,
    selectRef,
    toggleSlot,
    addressOf,
    selectCard,
    refWrite,
    selection,
    relocatable,
    collapsed,
    removeCard,
  ]);


  /** A declaration the reader has asked to name, waiting on that name — and,
   *  when it was dropped on a site, the write that fills it with the name. */
  const [extracting, setExtracting] = useState<{
    host: { kind: string; name: string };
    pointer: string;
    kind: string;
    fill?: Omit<RefWrite, "target">;
    also?: string;
  } | null>(null);

  /**
   * Append a resource dropped on a box that holds an ordered list: it lands in the
   * first of the list's spellings that accepts it, and says so when none does.
   */
  const appendDropped = useCallback(
    (host: GraphNode, dropped: GraphNode) => {
      if (!refResolver || !onWriteRef || host.id === dropped.id || !isReferenceable(dropped)) return;
      const context = appendContextOf(host);
      let refused: WireSite | undefined;
      for (const { field } of host.rowArrays) {
        const site = appendSite(host, field, context);
        if (!site) continue;
        const spelling = spellingFor(site, dropped, refResolver);
        if (!spelling) {
          refused ??= site;
          continue;
        }
        const reason = site.plain ? exportRefusal(dropped, exportedSet, reservedNames) : undefined;
        if (reason) {
          toast.error("Not added", { description: reason });
          return;
        }
        onWriteRef([
          refWrite(host, spelling.concretePath, {
            target: nameFor(site, dropped),
            ...plainFlag(site),
            ...withMembers(spelling),
          }),
        ]);
        afterAppend(host, spelling.concretePath, dropped);
        return;
      }
      if (refused) {
        toast.error("Not added", {
          description: refusalReason({ refs: siteRefs(refused) }, dropped),
        });
      }
    },
    [refResolver, onWriteRef, appendContextOf, afterAppend, exportedSet, reservedNames, refWrite],
  );

  /**
   * A drag that ended on the CANVAS rather than on a box.
   *
   * The gesture was already half-there: dragging out of a socket and letting go
   * in space did nothing at all, silently. It is the same request the `+` beside
   * a socket makes, so it opens the same menu — at the point the wire was let
   * go, which is where the reader is looking. What they choose is placed by the
   * LAYOUT rather than at the drop point, because the layout is solved again on
   * every edit, so a dropped position would survive exactly until the write that
   * created it.
   */
  const onConnectEnd = useStableHandler(
    (
      event: MouseEvent | TouchEvent,
      state: {
        toNode?: { id: string } | null;
        fromNode?: { id: string } | null;
        fromHandle?: { id?: string | null; type?: string } | null;
      },
    ) => {
      if (canvasElRef.current) clearWiring(canvasElRef.current);
      if (!moduleGraph || !onWriteRef) return;
      const point = "changedTouches" in event ? event.changedTouches[0] : event;
      const from = state.fromNode ? moduleGraph.nodeById(state.fromNode.id) : undefined;
      if (state.toNode) {
        // A drag from the Resources header that ended on a box it may not add:
        // the connection was refused, so say why.
        const to = moduleGraph.nodeById(state.toNode.id);
        const site = from && state.fromHandle?.type === "source" ? appendSiteFor(from, state.fromHandle.id) : null;
        const reason = site?.plain && to ? exportRefusal(to, exportedSet, reservedNames) : undefined;
        if (reason) toast.error("Not added", { description: reason });
        return;
      }
      // Dragged from a box's inbound socket and let go on the Targets node: the
      // box is appended to it, as if dropped on its header.
      if (state.fromHandle?.type === "target") {
        const hit = document
          .elementFromPoint(point.clientX, point.clientY)
          ?.closest(".react-flow__node")
          ?.getAttribute("data-id");
        const list = hit && rootDrawn ? moduleGraph.nodeById(hit) : undefined;
        if (from && list?.root) appendDropped(list, from);
        return;
      }
      const site = from ? appendSiteFor(from, state.fromHandle?.id) : null;
      if (!site) return;
      setWiring({ site, at: { x: point.clientX, y: point.clientY } });
    },
  );

  /** A drag is legal when the slot's own declared constraint accepts the target
   *  — the same `x-telo-ref` the checker validates the written reference
   *  against, so the canvas never allows a wire `telo check` would reject. */
  const isValidConnection = useStableHandler(
    (connection: { source?: string | null; sourceHandle?: string | null; target?: string | null }) => {
      if (!moduleGraph || !refResolver) return false;
      const from = connection.source ? moduleGraph.nodeById(connection.source) : undefined;
      const to = connection.target ? moduleGraph.nodeById(connection.target) : undefined;
      if (!from || !to || !isReferenceable(to)) return false;
      const site = appendSiteFor(from, connection.sourceHandle);
      if (!site || !spellingFor(site, to, refResolver)) return false;
      return !site.plain || exportRefusal(to, exportedSet, reservedNames) === undefined;
    },
  );

  const onConnectStart = useStableHandler(
    (_event: unknown, from: { nodeId: string | null; handleId: string | null; handleType: string | null }) => {
      const canvas = canvasElRef.current;
      if (!canvas || !from.nodeId || from.handleType !== "source") return;
      markWiring(
        canvas,
        from.nodeId,
        (id) => isValidConnection({ source: from.nodeId!, sourceHandle: from.handleId, target: id }),
        (id) => {
          const node = moduleGraph?.nodeById(id);
          return node ? hostOf(moduleGraph!, node).host.id : id;
        },
      );
    },
  );

  /** Write the reference the drag described: point the site it started from at
   *  the resource it ended on, by the name a reference to it is WRITTEN with —
   *  alias-qualified when it crosses an import boundary, and in whichever
   *  spelling of that site accepts the target's kind. */
  const onConnect = useStableHandler(
    (connection: { source?: string | null; sourceHandle?: string | null; target?: string | null }) => {
      if (!moduleGraph || !onWriteRef || !refResolver) return;
      const from = connection.source ? moduleGraph.nodeById(connection.source) : undefined;
      const to = connection.target ? moduleGraph.nodeById(connection.target) : undefined;
      if (!from || !to || !isReferenceable(to)) return;
      const site = appendSiteFor(from, connection.sourceHandle);
      const spelling = site ? spellingFor(site, to, refResolver) : undefined;
      if (!site || !spelling) return;
      onWriteRef([
        refWrite(from, spelling.concretePath, { target: nameFor(site, to), ...plainFlag(site), ...withMembers(spelling) }),
      ]);
      if (site.appends) afterAppend(from, spelling.concretePath, to);
    },
  );

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    setSelectedEdges((current) => applyEdgeSelection(current, changes));
  }, []);

  /**
   * Delete / Backspace removes the selected resource when no edge is selected —
   * the edge case is the canvas's own. Typing in a field never reaches it.
   */
  const onKeyDeleteResource = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      if (selectedEdges.size > 0 || !selectedResource || !onWriteRef || !onDeleteResource) return;
      if (!canDeleteResourceByKey(selectedResource, selection)) return;
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, select, [contenteditable], .monaco-editor, .native-edit-context")) return;
      const declared = viewData.manifest.resources.some(
        (r) => r.name === selectedResource.name && r.kind === selectedResource.kind,
      );
      if (!declared) return;
      event.preventDefault();
      onDeleteResource(selectedResource.kind, selectedResource.name);
    },
    [selectedEdges, selectedResource, selection, onWriteRef, viewData, onDeleteResource],
  );

  /**
   * Delete the selected edges — which means clearing the reference each one
   * came from, since an edge is not a thing of its own: it is a slot holding a
   * name. An array item is spliced (its position is meaningful), a single slot
   * is cleared, and both go through the same write the drag does.
   */
  const onEdgesDelete = useStableHandler(
    (deleted: Edge[]) => {
      if (!moduleGraph || !onWriteRef) return;
      const writes = edgeClearWrites(
        moduleGraph,
        deleted.map((edge) => edge.id),
        isEditableModule,
        clearedPath,
      );
      if (writes.length > 0) onWriteRef(writes);
      // The ids are about to stop existing — the write rebuilds the graph — so
      // the set is cleared rather than left holding names of nothing.
      setSelectedEdges(new Set());
    },
  );

  /** A click on the edge leaving a root entry opens that entry, as its row does. */
  const onEdgeClick = useStableHandler(
    (event: unknown, flowEdge: Edge) => {
      const edge = moduleGraph?.edges.find((e) => e.id === flowEdge.id);
      if (!moduleGraph || !rootDrawn || !edge?.row || edge.from !== moduleGraph.root?.id) return;
      const row = moduleGraph.root.rows.find((r) => r.id === edge.row);
      if (!row) return;
      if (exportsRoot) openExportRow(row);
      else openTargetRow(row);
    },
  );

  /**
   * Hold the canvas still across a re-layout.
   *
   * The flow is NOT remounted per expansion — it used to be keyed by the
   * collapsed set, so every toggle tore it down, restored a different viewport
   * and re-fitted, which is most of what "the screen moves" was. What remains is
   * that ELK legitimately re-places boxes when one changes height, so the
   * viewport moves by exactly what the anchor box moved and the rearrangement
   * happens around a fixed point.
   */
  const flow = useRef<ReactFlowInstance | null>(null);
  const canvasElRef = useRef<HTMLDivElement | null>(null);
  const previousLayout = useRef<ModuleGraphLayout | null>(null);
  /** The node a module starts from — Targets, Exports — where one is drawn. */
  const rootId = rootDrawn ? moduleGraph?.root?.id : undefined;
  /** Whether the canvas has its first viewport: a saved one, or the opening placement. */
  const opened = useRef(!!viewportFor(VIEWPORT_KEY));
  /**
   * Place the canvas once, when it opens with no saved viewport: as soon as the
   * first layout, the flow and a measurable canvas are all there. The placement
   * is saved as the module's viewport, so a remount — a panel opening around
   * the canvas — restores it rather than fitting again.
   */
  const openCanvas = useCallback(() => {
    const instance = flow.current;
    const canvas = canvasElRef.current;
    const current = previousLayout.current;
    if (opened.current || !instance || !canvas || !current) return;
    const room = canvasRoom(canvas);
    const graph = unionRect(
      current.placed.map((at) => ({ x: at.absoluteX, y: at.absoluteY, width: at.width, height: at.height })),
    );
    if (room.size.width === 0 || room.size.height === 0) return;
    opened.current = true;
    // An empty canvas keeps the default viewport: nothing is there to place.
    if (!graph) return;
    const entry = rootId ? placedRect(current, [rootId]) : undefined;
    const viewport = openingViewport(graph, entry, room.size, room.insets, { min: FIT_MIN_ZOOM, max: FIT_MAX_ZOOM });
    void instance.setViewport(viewport);
    onViewportChange(VIEWPORT_KEY, viewport);
  }, [rootId, onViewportChange]);
  // Read through a ref, so a new callback identity never re-runs the effects below.
  const openCanvasRef = useRef(openCanvas);
  openCanvasRef.current = openCanvas;
  useEffect(() => {
    const previous = previousLayout.current;
    previousLayout.current = layout;
    if (!layout || !flow.current) return;
    // The first layout arrives AFTER mount, because the solve is async.
    if (!opened.current) {
      openCanvasRef.current();
      return;
    }
    if (!previous) return;
    const shift = anchorShift(previous, layout, anchor.current ?? defaultAnchor(previous, layout));
    anchor.current = null;
    if (!shift) return;
    const viewport = flow.current.getViewport();
    flow.current.setViewport({
      ...viewport,
      x: viewport.x - shift.dx * viewport.zoom,
      y: viewport.y - shift.dy * viewport.zoom,
    });
  }, [layout]);

  // The detail panel opening narrows the canvas: keep the selected box in view
  // by panning to it rather than refitting everything.
  const [canvasEl, setCanvasElState] = useState<HTMLDivElement | null>(null);
  const setCanvasEl = useCallback((el: HTMLDivElement | null) => {
    canvasElRef.current = el;
    setCanvasElState(el);
  }, []);
  useEffect(() => (canvasEl ? confineFlowKeysTo(canvasEl) : undefined), [canvasEl]);
  // A boot step's arguments are selected on the module root; the box to keep in view is the one it calls.
  const revealId = useMemo(
    () =>
      (moduleGraph
        ? bootStepArgumentsNode(
            selection,
            { kind: resource.kind, name: resource.name },
            bootEntryList,
            moduleGraph,
          )
        : undefined) ?? selectedId,
    [selectedId, selection, resource, moduleGraph, bootEntryList],
  );
  const reveal = useRef<{ ids: (string | undefined)[]; layout: ModuleGraphLayout | null }>({
    ids: [],
    layout: null,
  });
  // The selected node too, when the revealed one is what its selection calls.
  reveal.current = { ids: [revealId, selectedId], layout };
  useEffect(() => {
    if (!canvasEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      // A canvas that had no size yet opens now; afterwards a resize keeps the zoom.
      if (!opened.current) {
        openCanvasRef.current();
        return;
      }
      const instance = flow.current;
      const { ids, layout: current } = reveal.current;
      const placed = placedRect(current, ids);
      if (!instance || !placed) return;
      const room = canvasRoom(canvasEl);
      const next = viewportRevealing(instance.getViewport(), placed, room.size, room.insets);
      if (next) void instance.setViewport(next, REVEAL_PAN);
    });
    observer.observe(canvasEl);
    return () => observer.disconnect();
  }, [canvasEl]);

  // A node selected from a list, or just created, is brought into view once —
  // the panel is already open, so nothing resizes to trigger the observer above.
  const revealed = useRef<string | undefined>(undefined);
  const userMoving = useRef(false);
  // React Flow re-renders every node and edge wrapper when a callback it is
  // handed changes, so each is of fixed identity.
  const onInit = useStableHandler((instance: ReactFlowInstance) => {
    flow.current = instance;
    openCanvasRef.current();
  });
  const onMoveStart = useStableHandler((event: MouseEvent | TouchEvent | null) => {
    userMoving.current = event !== null;
  });
  const onMoveEnd = useStableHandler((event: MouseEvent | TouchEvent | null, viewport: Viewport) => {
    userMoving.current = false;
    onViewportChange(VIEWPORT_KEY, viewport);
  });
  useEffect(() => {
    const instance = flow.current;
    const placed = revealId && layout?.byId.get(revealId) ? placedRect(layout, [revealId, selectedId]) : undefined;
    const room = canvasEl ? canvasRoom(canvasEl) : undefined;
    const next = revealOnSelection(
      revealed.current,
      revealId,
      placed,
      instance?.getViewport() ?? { x: 0, y: 0, zoom: 1 },
      room?.size ?? { width: 0, height: 0 },
      room?.insets,
    );
    if (!instance || !canvasEl || !room) return;
    const alreadyRevealed = revealed.current === revealId;
    revealed.current = next.revealed;
    if (next.viewport) {
      void instance.setViewport(next.viewport, REVEAL_PAN);
    } else if (alreadyRevealed && placed && !userMoving.current) {
      // A write re-laid the graph out: keep the selected node in view, moving
      // nothing when it already is and nothing while the reader pans.
      const kept = viewportRevealing(instance.getViewport(), placed, room.size, room.insets);
      if (kept) void instance.setViewport(kept, REVEAL_PAN);
    }
  }, [revealId, selectedId, layout, canvasEl]);

  /** What a drag on the canvas may write, and where. */
  const dropContext = useMemo((): DropContext | undefined => {
    if (!moduleGraph) return undefined;
    const root = moduleGraph.root;
    return {
      graph: moduleGraph,
      resolver: refResolver ?? undefined,
      movable: (node) => !!onMoveField && writableHere(node),
      writable: (node) => !!onWriteRef && writableHere(node),
      relocatable,
      extractable: !!onExtractInline,
      // A template body's dispatch node is no list a resource is added to.
      ...(rootDrawn && root && bootEditable && onWriteRef && !rootDispatch
        ? { list: { node: root.id, title: listTitle, site: exportsRoot ? exportSite : targetsSite } }
        : {}),
      slotTitle: (holder, concretePath) =>
        slotTitle(
          kindSchemaOf(holder),
          placeOfPath(concretePath),
        ),
    };
  }, [
    moduleGraph,
    refResolver,
    onMoveField,
    onWriteRef,
    writableHere,
    relocatable,
    onExtractInline,
    rootDrawn,
    bootEditable,
    rootDispatch,
    listTitle,
    exportsRoot,
    exportSite,
    targetsSite,
    viewData,
  ]);
  const decide = useCallback(
    (subject: DragSubject, spots: DropSpot[]): DropOutcome =>
      dropContext ? decideDrop(dropContext, subject, spots) : { type: "none" },
    [dropContext],
  );
  const dragLabel = useCallback(
    (subject: DragSubject): string => {
      if (subject.type === "card") {
        const card = moduleGraph?.nodeById(subject.card);
        return card ? (card.external ? kindAsWritten(moduleGraph!, card) : card.kind) : "";
      }
      if (subject.type === "entry") {
        const holder = moduleGraph?.nodeById(subject.holder);
        const entry = holder && nodeEntries(holder).find((each) => each.item === subject.item);
        return entry?.slots[0]?.slot.target ?? subject.item;
      }
      const row = moduleGraph?.nodeById(subject.holder)?.rows.find((r) => r.id === subject.row);
      return row ? (row.name ?? row.declares ?? row.target ?? row.variantLabel ?? row.path) : "";
    },
    [moduleGraph],
  );
  /** Apply what a drop decided: a move or relocation of the entry, or the naming
   *  dialog for a card dragged out of its holder. Anything else snaps back. */
  const applyDrop = useCallback(
    (outcome: DropOutcome) => {
      if (!moduleGraph) return;
      if (outcome.type === "move" || outcome.type === "relocate") {
        const holder = moduleGraph.nodeById(outcome.holder);
        if (!holder) return;
        const { host, prefix } = addressOf(holder);
        const hostRef = { kind: host.kind, name: host.name };
        const item = jsonPointer(hostPath(prefix, outcome.item));
        anchor.current = boxOf(holder.id);
        if (outcome.type === "move") moveEntry(holder, outcome.item, outcome.toIndex);
        else onRelocateField?.(hostRef, item, jsonPointer(hostPath(prefix, outcome.toArray)), outcome.toIndex);
        return;
      }
      if (outcome.type !== "extract") return;
      const card = moduleGraph.nodeById(outcome.card);
      const fillHolder = outcome.fill ? moduleGraph.nodeById(outcome.fill.holder) : undefined;
      if (!card || (outcome.fill && !fillHolder)) return;
      const { host, prefix } = addressOf(card);
      const fill =
        outcome.fill && fillHolder
          ? refWrite(fillHolder, outcome.fill.concretePath, { target: null, ...withMembers(outcome.fill) })
          : undefined;
      setExtracting({
        host: { kind: host.kind, name: host.name },
        pointer: jsonPointer(prefix),
        kind: card.kind,
        ...(fill && outcome.fill
          ? {
              fill: {
                source: fill.source,
                concretePath: fill.concretePath,
                ...(outcome.fill.plain ? { asName: true as const } : {}),
                ...(fill.members ? { members: fill.members } : {}),
              },
              also: outcome.fill.also,
            }
          : {}),
      });
    },
    [moduleGraph, addressOf, boxOf, moveEntry, onRelocateField, refWrite],
  );

  if (!moduleGraph || !layout) {
    return (
      <div
        role="status"
        className="flex h-full flex-1 flex-col items-center justify-center gap-2 bg-zinc-50 dark:bg-zinc-900"
      >
        <Loader2 className="size-5 animate-spin text-zinc-400 dark:text-zinc-600" />
        <span className="text-sm text-zinc-400 dark:text-zinc-600">Analyzing module…</span>
      </div>
    );
  }

  const kindPlane = kindPlaneIsSoleContent(moduleGraph, offCanvas?.ids ?? new Set());
  // The Exports node is where a Library's exports are written, so it stays the canvas.
  const kindOnly = kindPlane && !exportsRoot;

  return (
    <div className="flex h-full min-h-0 flex-1">
      {!kindOnly && (
        <div
          ref={setCanvasEl}
          className="relative h-full min-w-0 flex-1 bg-zinc-50 dark:bg-zinc-900"
          onKeyDown={onKeyDeleteResource}
        >
          {layoutError && (
            <div className="pointer-events-none absolute inset-x-0 top-2 z-20 flex justify-center">
              <div
                data-canvas-overlay
                className="pointer-events-auto max-w-lg rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] text-amber-800 shadow-sm dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                This picture is out of date — the layout could not be solved:{" "}
                {layoutError}
              </div>
            </div>
          )}
          <CanvasDragLayer decide={decide} onDrop={applyDrop} labelOf={dragLabel}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={moduleGraphNodeTypes}
            edgeTypes={moduleGraphEdgeTypes}
            nodesDraggable={false}
            // A click that jitters must not start a wire from a list node's body.
            connectionDragThreshold={5}
            nodesConnectable={!!onWriteRef}
            // An edge is selectable so it can be deleted: it stands for a
            // reference, and clearing that reference is the only edit an edge
            // itself affords.
            edgesFocusable={!!onWriteRef}
            elementsSelectable={!!onWriteRef}
            deleteKeyCode={onWriteRef ? ["Delete", "Backspace"] : null}
            onEdgesChange={onEdgesChange}
            onEdgesDelete={onEdgesDelete}
            onEdgeClick={onEdgeClick}
            isValidConnection={isValidConnection}
            onConnect={onConnect}
            onConnectStart={onConnectStart}
            onConnectEnd={onConnectEnd}
            onInit={onInit}
            defaultViewport={viewportFor(VIEWPORT_KEY) ?? undefined}
            onMoveStart={onMoveStart}
            onMoveEnd={onMoveEnd}
            minZoom={FIT_MIN_ZOOM}
            proOptions={PRO_OPTIONS}
            onNodeClick={onNodeClick}
            onPaneClick={onBackgroundClick}
            defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
          >
            <Background />
            {busy.hosts.length > 0 && <UpdatingVeils hosts={busy.hosts} graph={moduleGraph} nodes={nodes} />}
            {busy.canvas && (
              <Panel position="bottom-center">
                <div
                  role="status"
                  className="flex items-center gap-1.5 rounded border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-500 shadow-sm dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400"
                >
                  <Loader2 className="size-3.5 animate-spin" />
                  Updating…
                </div>
              </Panel>
            )}
            {divider && (
              <ViewportPortal>
                <div
                  aria-hidden
                  className="pointer-events-none absolute border-l-2 border-dashed border-zinc-400 dark:border-zinc-500"
                  style={{ transform: `translate(${divider.x}px, ${divider.y}px)`, height: divider.height }}
                />
              </ViewportPortal>
            )}
            <Controls
              className="max-md:hidden"
              position="bottom-left"
              showZoom={false}
              showInteractive={false}
              showFitView={false}>
              <ControlButton
                data-tooltip="Fit view"
                aria-label="Fit view"
                onClick={() => void flow.current?.fitView(fitOptionsOf(canvasElRef.current))}>
                <Maximize />
              </ControlButton>
            </Controls>
            {onCreateResource && (
              <Panel position="top-left">
                <AddResourceButton onClick={onCreateResource} />
              </Panel>
            )}
          </ReactFlow>
          </CanvasDragLayer>
          {onCreateResource && declaresNothing && (
            <EmptyCanvasActions
              beside={nodes.length > 0}
              hasImports={viewData.manifest.imports.length > 0}
              onAddResource={onCreateResource}
              onAddImport={onRequestAddImport}
            />
          )}
        </div>
      )}
      {wiring && wireOptions && !creating && (
        <WireMenu
          at={wiring.at}
          candidates={wireOptions.candidates}
          createKinds={wireOptions.createKinds}
          {...("inlineKinds" in wireOptions ? { inlineKinds: wireOptions.inlineKinds } : {})}
          {...("newEntries" in wireOptions
            ? {
                newEntries: (wireOptions.newEntries ?? []).map(({ label }) => label),
                newEntriesHeading: wireOptions.newEntriesHeading,
                onAddEntry: (index: number) => {
                  const choice = wireOptions.newEntries?.[index];
                  if (choice) addNewEntry(wiring.site.source, choice.entry);
                  setWiring(null);
                },
              }
            : {})}
          emptyText={noCandidatesText(refKindNames(siteRefs(wiring.site), structuredModel))}
          {...(onFindModule
            ? {
                onFind: () => {
                  onFindModule(moduleQueryFor(refKindNames(siteRefs(wiring.site), structuredModel)));
                  setWiring(null);
                },
              }
            : {})}
          onPick={(reference) => fillWire({ reference })}
          onCreateNew={(inline) => setCreating({ inline })}
          onCancel={() => setWiring(null)}
        />
      )}
      {wiring && wireOptions && creating && (
        <CreateResourceModal
          open
          onOpenChange={(next) => {
            if (!next) {
              setCreating(null);
              setWiring(null);
            }
          }}
          // The kinds the menu offered: what satisfies this site's contract.
          kinds={[...viewData.kinds.values()].filter((kind) =>
            (creating.inline ? wireOptions.inlineKinds ?? [] : wireOptions.createKinds).includes(kind.fullKind),
          )}
          takenNames={declaredNames(viewData.manifest)}
          inline={creating.inline}
          onCreate={(createKind, createName) =>
            fillWire({ createKind, inline: creating.inline, ...(createName ? { createName } : {}) })
          }
        />
      )}
      {kindMenu && (
        <WireMenu
          at={kindMenu}
          candidates={unexportedKinds(moduleGraph)}
          createKinds={[]}
          heading="Export"
          emptyText="This module declares no kind that is not exported."
          onPick={exportKind}
          onCancel={() => setKindMenu(null)}
        />
      )}
      {extracting && (
        <ExtractInlineDialog
          open
          onOpenChange={(next) => {
            if (!next) setExtracting(null);
          }}
          kind={extracting.kind}
          role={viewData.kinds.get(extracting.kind)?.role}
          // An exported name may not be one the export list reserves.
          taken={[
            ...declaredNames(viewData.manifest),
            ...resolvedResources.map((r) => r.name),
            ...(extracting.fill?.asName ? reservedNames : []),
          ]}
          {...(extracting.also ? { also: extracting.also } : {})}
          onExtract={(name) => {
            onExtractInline?.(
              extracting.host,
              extracting.pointer,
              name,
              extracting.fill ? { ...extracting.fill, target: name } : undefined,
            );
            setExtracting(null);
          }}
        />
      )}
      <ModuleDrawer
        groups={drawerGroups({
          graph: moduleGraph,
          offCanvas: offCanvas!,
          sole: kindOnly,
          ownKinds: kindPlane || exportsRoot,
        })}
        kindLabel={(node) => kindAsWritten(moduleGraph, node)}
        heldBy={drawerHeldBy}
        open={view.kindsOpen ?? false}
        sole={kindOnly}
        onToggle={() => patch({ kindsOpen: !view.kindsOpen })}
        selectedKind={selectedKind}
        onSelectKind={(kind) => patch({ kind })}
        {...(onOpenTemplate ? { onOpenTemplate } : {})}
        selectedResource={selectedResource}
        onSelectResource={onSelectResource}
      />
    </div>
  );
}

/**
 * Which handle an edge leaves from — and, when that handle is not rendered,
 * none, so the edge docks on the box itself.
 *
 * Collapsing a box hides its rows, and a row's handle goes with them. An edge
 * naming a handle that does not exist is DROPPED by xyflow, which is why
 * collapsing used to delete the connection rather than summarise it: the whole
 * point of collapsing is to show less detail about a relation, not to deny the
 * relation exists.
 */
function sourceHandlePath(
  graph: ModuleGraph | null,
  edge: GraphEdge,
  isOpen: IsOpen,
): string | undefined {
  // A data read is not a slot, so it has no handle of its own.
  if (!graph || edge.class === "data") return undefined;
  const node = graph.nodeById(edge.from);
  if (edge.row) {
    const row = node?.rows.find((r) => r.id === edge.row);
    // A row that renders no socket has none to leave from — a declaration row,
    // and a slot already occupied by one. See `RowLine`.
    if (row && (row.kind === "inline" || row.dispatch?.inline)) return undefined;
    // A row inside a collapsed branch is not drawn, so its handle is not there
    // to leave from; the edge docks on the box. A list of blocks cannot be shut.
    if (!row || !node) return undefined;
    const branch = branchOf(node, row.array);
    const blocks = collapsibleProps(node).find((prop) => prop.key === branch)?.blocks;
    if (!blocks && !isOpen(edge.from, branch)) return undefined;
    return row.path;
  }
  // A port whose occupancy is drawn as rows renders no socket either.
  const port = node?.ports.find(
    (p) => p.slots.some((slot) => slot.path === edge.path) || p.addPath === edge.path,
  );
  // A picked slot draws a select and no socket, so nothing docks on it.
  if (!node || !port || port.rowOwned || namesShape(port) || isPickerPort(port)) {
    return undefined;
  }
  if (!isOpen(edge.from, branchOf(node, port.slot))) return undefined;
  return edge.path;
}

/** What each of a node's lists is added to with: "Add step" on a step list, else
 *  "Add" and the schema's title of one item, else the list's title. */
function appendLabelsOf(
  node: GraphNode,
  titleOf: (field: string) => string,
  schema: Record<string, unknown> | undefined,
): Record<string, string> {
  const one = (field: string): string => {
    const list = isRecord(schema?.properties) ? schema.properties[field] : undefined;
    const item = isRecord(list) ? resolveRef(list.items, schema) : undefined;
    return isRecord(item) && typeof item.title === "string" ? `Add ${item.title.toLowerCase()}` : titleOf(field);
  };
  return Object.fromEntries([
    ...node.rowArrays.map((a) => [a.field, a.kind === "step" ? "Add step" : one(a.field)] as const),
    ...nestedStepArrays(node).map((list) => [list, "Add step"] as const),
  ]);
}

/** A node's slot labels: a list by its name, a slot nested in objects by its path. */
function portLabelsOf(node: GraphNode, schema: Record<string, unknown> | undefined): Record<string, string> {
  const slots = [...node.ports, ...railPorts(node)].map((port) => port.slot);
  const titles = portTitlesFor(schema, slots);
  if (!schema) return titles;
  for (const slot of slots) {
    const segments = slotSegments(slot);
    if (segments.length > 1 && segments.every((segment) => "key" in segment)) {
      titles[slot] = nestedSlotTitle(schema, slot);
    }
  }
  return titles;
}

/** "Add <item title>" for each reference list whose schema names its items. */
function addLabelsOf(node: GraphNode, schema: Record<string, unknown> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const port of [...node.ports, ...railPorts(node)]) {
    const list = listOf(port);
    if (list === undefined) continue;
    let at: unknown = schema;
    for (const segment of slotSegments(`${list}[]`)) {
      const held = resolveRef(at, schema);
      if (!isRecord(held)) {
        at = undefined;
        break;
      }
      at = "key" in segment
        ? isRecord(held.properties) ? held.properties[segment.key] : undefined
        : segment.wildcard === "{}" ? held.additionalProperties : held.items;
    }
    const item = resolveRef(at, schema);
    if (isRecord(item) && typeof item.title === "string") out[port.slot] = `Add ${item.title.toLowerCase()}`;
  }
  return out;
}

/** Every list of the box a new entry may be appended to: its declared arrays and its nested step lists. */
function appendableArrays(node: GraphNode, context: AppendContext): string[] {
  return [...node.rowArrays.map((a) => a.field), ...nestedStepArrays(node)].filter(
    (array) => appendSite(node, array, context) !== null,
  );
}

/** Where the laid-out nodes `ids` sit together, those placed. */
function placedRect(layout: ModuleGraphLayout | null, ids: readonly (string | undefined)[]): FlowRect | undefined {
  return unionRect(
    [...new Set(ids)].flatMap((id) => {
      const placed = id ? layout?.byId.get(id) : undefined;
      return placed ? [{ x: placed.absoluteX, y: placed.absoluteY, width: placed.width, height: placed.height }] : [];
    }),
  );
}

/** Fit options that leave the canvas's overlays clear, by a margin. */
function fitOptionsOf(canvas: HTMLElement | null) {
  return { padding: fitPadding(canvas ? canvasRoom(canvas).insets : undefined), maxZoom: FIT_MAX_ZOOM };
}

/** The room a canvas has to reveal a node in: its size, less what is drawn
 *  over it — its own panels, and every element marked {@link CANVAS_OVERLAY}
 *  wherever it lives. */
function canvasRoom(canvas: HTMLElement): { size: { width: number; height: number }; insets: Insets } {
  const box = canvas.getBoundingClientRect();
  const size = { width: canvas.clientWidth, height: canvas.clientHeight };
  const overlays = [...document.querySelectorAll<HTMLElement>(`.react-flow__panel, [${CANVAS_OVERLAY}]`)].map((overlay) => {
    const rect = overlay.getBoundingClientRect();
    return { x: rect.left - box.left, y: rect.top - box.top, width: rect.width, height: rect.height };
  });
  return { size, insets: overlayInsets(size, overlays) };
}
