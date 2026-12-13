import { createContext, memo, useContext } from "react";
import { isOrderedRow, type GraphChoice, type GraphNode, type GraphPort, type GraphRow } from "@telorun/analyzer";
import { concretePathBelow } from "@telorun/sdk";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import {
  ChevronDown,
  ChevronRight,
  CircleDashed,
  FileCog,
  ChevronsDown,
  ChevronsUp,
  Braces,
  CornerDownRight,
  Info,
  ListMinus,
  ListPlus,
  Lock,
  Package,
  PackageMinus,
  PackagePlus,
  Play,
  Plus,
  Radio,
  Shield,
  SlidersHorizontal,
  Trash2,
  FoldVertical,
  Unplug,
  Eraser,
  FilePlus2,
  Filter,
  CopyMinus,
  Import,
  Sparkles,
  Repeat,
  GitFork,
  MoreHorizontal,
} from "lucide-react";
import { summarizeResource, type DiagnosticsSummary } from "../../../../diagnostics-aggregate";
import { joinConcretePath } from "../../../../lib/concrete-path";
import { diagnosticsOfBlock, drawnBlockPaths } from "./block-diagnostics";
import { CREATE_REF_OPTION_PREFIX } from "../../../resource-schema-form/ref-candidates";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../../../ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../ui/select";
import { DiagnosticBadge } from "../../../diagnostics/DiagnosticBadge";
import { useActiveFilePaths, useDiagnosticsState } from "../../../diagnostics/DiagnosticsContext";
import { severityBorderClass } from "../../../diagnostics/severity";
import {
  branchOf,
  collapsibleProps,
  isCollapsible,
  isList,
  type CollapsibleProp,
} from "./collapsible";
import {
  CARD_HEADER_HEIGHT,
  headerHeightOf,
  CARD_GAP,
  HEADER_SOCKET,
  MORE_SOCKET,
  ROW_DEPTH_INDENT,
  ROW_PAD,
  SLOT_INSET,
  drawnRows,
  hasListHeader,
  hasAppendButton,
  rowHasSlot,
  GRIP_WIDTH,
  STEP_PAD,
  STEP_MARGIN,
  SLOT_MARGIN,
  insertionY,
  rowDrawsSocket,
  type SlotLayout,
  type SlotLine,
  type SlotSite,
} from "./box-geometry";
import { exportsAreEmpty } from "./collapsible";
import { moduleQueryFor, noCandidatesText } from "./no-candidates";
import { slotSegments } from "./slot-titles";
import { matchLabel } from "./match-label";
import { isPickerPort, pickerRows, type PickerRow as PickerLine } from "./picker-port";
import {
  DropRegion,
  EntryGrip,
  RowGrip,
  useCardDrag,
  useDraggedSubject,
  useDropRegion,
  useInsertionLine,
} from "./CanvasDragLayer";

/**
 * One box: a declaration, its declared reference slots, and — when opened — the
 * ordered rows it owns.
 *
 * The box is the whole vocabulary. A port row is a SLOT, filled or not, so an
 * unwired `notFoundHandler` reads as an empty socket rather than as nothing at
 * all; an ordered row is a step, a route or a boot target, drawn in written
 * order because that order is the behaviour. Both carry their own handle, so an
 * edge docks onto the exact slot or row that declares it instead of onto the
 * box as a whole.
 */

/**
 * Where on the viewport a control sits — what a menu opening "here" is anchored
 * to.
 *
 * Viewport coordinates, not canvas ones: the menu is portalled to the document,
 * so a canvas coordinate would have to be transformed by a pan and zoom the menu
 * knows nothing about, and would drift the moment either changed.
 */
export interface ScreenPoint {
  x: number;
  y: number;
}

/** A control's own position, so a menu opens at the thing that opened it rather
 *  than at the pointer, which may be anywhere within it. */
function pointOf(event: { currentTarget: Element }): ScreenPoint {
  const rect = event.currentTarget.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.bottom };
}

/** Handles must survive a name that carries dots and brackets. */
export const handleId = (raw: string): string => raw.replace(/[^A-Za-z0-9_-]/g, "_");

/** The handle on an ordered list's header: where a drag that appends an entry starts. */
export const appendHandleId = (array: string): string => handleId(`append:${array}`);

/** The handle spanning a root list node's body: a drag from anywhere on the
 *  node starts the wire its list's append handle starts. */
export const bodyHandleId = (array: string): string => handleId(`body:${array}`);

/** Last segment of a slot path, markers stripped — the label when the schema
 *  offers no title. */
function slotLabel(slot: string, titles: Record<string, string>): string {
  return titles[slot] ?? slotSegments(slot).flatMap((step) => ("key" in step ? [step.key] : [])).at(-1) ?? slot;
}

export interface GraphBoxData extends Record<string, unknown> {
  node: GraphNode;
  /** Nesting depth — 0 for a box of its own, deeper for one drawn inside its
   *  owner. Drives the quieter chrome a nested box gets. */
  depth: number;
  /** How many declarations this box draws inside itself. */
  owned: number;
  selected: boolean;
  /** Slot path → label, resolved from the kind schema by the view. */
  portTitles: Record<string, string>;
  /** Ambient holds this box declares, collapsed to `slot → target` chips
   *  instead of edges — for the slots a picker does not already answer. */
  collapsedHolds: { slot: string; targets: string[] }[];
  /** How many ambient holds arrive here — the count that replaces the fan-in. */
  heldBy?: number;
  /** Nothing reaches this declaration: no reference, no `targets:` entry. */
  unwired?: boolean;
  /** What the unreached mark says on hover. */
  unwiredHint?: string;
  /** A way work ENTERS: a resource registering an inbound trigger. Marked on
   *  the box, since the flow ranking already puts it left. */
  entryPoint?: boolean;
  /** Some `targets:` entry names this resource. */
  inTargets?: boolean;
  /** What the `targets` list is called, for the menu entries that name it. */
  targetsTitle?: string;
  /** Add this resource to the `targets` list, or take it out. Absent where it
   *  may not be one, or where the module root cannot be written. */
  onToggleTarget?: () => void;
  /** This box is the module root drawn as its list's node: the title, the name
   *  of the module, what the icon says on hover and what an empty node says to
   *  do. Such a box has no inbound socket and nothing to delete. `single` is a
   *  node holding one list, whose header then carries only the count. */
  listNode?: {
    title: string;
    subject: string;
    tooltip: string;
    hint: string;
    /** The header's add button, when the list takes a typed-in append. */
    addLabel?: string;
    icon: "run" | "exports" | "dispatch";
    single: boolean;
  };
  /** Some `exports.resources` entry names this resource. */
  exported?: boolean;
  /** Export this resource, or stop exporting it. Absent where it may not be
   *  exported, or where the module root cannot be written. */
  onToggleExport?: () => void;
  /** Offer the kinds the module declares and does not export yet, at a point. */
  onAddKind?: (at: ScreenPoint) => void;
  /** The ordered lists a dragged resource may be appended to, by field — each
   *  draws a source handle on its header. */
  appendArrays?: string[];
  /** The list a drag from a root list node's body appends to. */
  bodyArray?: string;
  /** Open the menu of what may be appended to `array`, at a point. */
  onAddAt?: (array: string, at: ScreenPoint) => void;
  /** What the `+` on an appendable list's header is called, by field. */
  appendLabels?: Record<string, string>;
  /** Delete this resource from the module. Absent where it is not declared
   *  here or the module cannot be written. */
  onDelete?: () => void;
  /** A card's diagnostics are its holder's, found under the card's path there. */
  diagnosticsHost?: { name: string; prefix: string };
  /** Move this resource into the slot that references it. `reason` is set
   *  where it cannot be, and says what to change to allow it. Absent where the
   *  resource is not declared here or the module cannot be written. */
  inlineAction?: { reason?: string; onInline: () => void };
  /** Put a question about this resource into the agent's composer. Absent
   *  where no agent panel is offered. */
  onAskAgent?: () => void;
  /** Zone regions this box OPENS, as `attribute → reason` — what it guarantees
   *  about everything its body reaches. */
  zones?: { site: string; attributes: Readonly<Record<string, string>> }[];
  /** Inside a zone the selected box opens — the region highlight. */
  inZone?: boolean;
  /** Highlighted because it is RELATED to what a drawer has selected: an
   *  instance of the selected kind, or a box that reaches the selected provider
   *  or shape. One ring, because it says one thing — this is what you asked
   *  about — and the drawer says which question was asked. */
  ofSelectedKind?: boolean;
  /** Its module's files cannot be edited from here (a published import), or it
   *  is drawn on a template body without belonging to it. */
  readOnly?: boolean;
  /** The kind as this module writes it (an imported one, through its alias). */
  kindLabel?: string;
  /** What the box is called when its name is not its label — a forwarded
   *  field, titled by the kind's schema. */
  label?: string;
  /** Is this branch — or this ROW's subtree — open? A row is addressed by its
   *  own stable id, which cannot collide with a field name. */
  isOpen: (property: string) => boolean;
  /** Open or put away one branch — and, with it, everything only that branch
   *  reaches. Takes a row id just as readily: a body nests, so a `while` is put
   *  away with its contents. */
  onToggleProperty: (property: string) => void;
  /** Absent for a box with nothing to open — a forwarded field. */
  onOpen?: () => void;
  onSelectRow?: (row: GraphRow) => void;
  /** Move a row within its own array. Absent when the module is not editable
   *  here — a published import has nowhere for the write to land. */
  onMoveRow?: (row: GraphRow, toIndex: number) => void;
  /** Remove a row from its array. */
  onRemoveRow?: (row: GraphRow) => void;
  /** Move or remove a reference-list entry, by its item path (`pages[1]`). */
  onMoveEntry?: (item: string, toIndex: number) => void;
  onRemoveEntry?: (item: string, label: string) => void;
  /** Entries may be dragged to reorder here. */
  entryGrip?: boolean;
  /** What a reference list's add button says, by slot, where the schema names it. */
  addLabels?: Record<string, string>;
  /** Edit this call's arguments — the map the slot declared for them. */
  onEditRowInputs?: (row: GraphRow) => void;
  /** How many rows share each array, so the last one hides its "down". */
  rowCountByArray?: Record<string, number>;
  /** Append a row to one of this box's ordered arrays. Absent where a write
   *  cannot land. */
  onAddRow?: (array: string) => void;
  /** Human label per array, for the add control (`targets`, `Mounts`). */
  arrayLabels?: Record<string, string>;
  /**
   * This box is a MIRROR: a stand-in for a resource drawn in full elsewhere,
   * put beside the call site that reaches it so a shared utility does not pull
   * a line across the whole picture. It carries a name and a kind and nothing
   * else — there is one original with one configuration and one verdict from
   * the checker, and repeating those per call site is worse than the lines they
   * replaced.
   */
  mirror?: boolean;
  /** How many call sites reach this box in all — said on the ORIGINAL, so the
   *  count survives the mirroring that hid the lines. */
  fanIn?: number;
  /** Wiring by drag is offered from this box's ports — false where a write
   *  cannot land (a published import). */
  connectable?: boolean;
  /** What a picked slot offers: the names already declared that may fill it,
   *  and the kinds one could be created as. Absent when no resolver is in hand,
   *  where the select degrades to showing what is set. */
  pickerOptions?: (port: GraphPort) => { candidates: string[]; createKinds: string[]; kindNames?: string[] };
  /** Open a module search for `query`, offered by a picker with nothing to pick. */
  onFindModule?: (query: string) => void;
  /** Fill one picked slot, or clear it with `null`. Absent where a write cannot
   *  land, which is what makes the select read-only rather than refusing. */
  onPickRef?: (concretePath: string, target: string | null) => void;
  /** Create a resource of `kind` and fill this slot with it, in ONE write — the
   *  only thing that keeps a slot fillable when nothing of its kind exists. */
  onCreateRef?: (concretePath: string, kind: string) => void;
  /**
   * Offer to create a resource AND wire it, at one concrete site.
   *
   * Beside the socket rather than only through a drag: a drag into empty space
   * is the same gesture and reaches the same picker, but it has to be
   * discovered, cannot be started from the keyboard, and asks for pointer
   * precision a click does not. Absent where a write cannot land.
   */
  onCreateAtSlot?: (concretePath: string, at: ScreenPoint) => void;
  /** Empty one filled site — a reference or a declaration written at it. The
   *  same write in both cases: the slot goes back to being unfilled. */
  onClearSlot?: (concretePath: string) => void;
  /** Give a declaration written at a slot a name and a document of its own,
   *  leaving a reference behind. The one thing that can be done to a
   *  declaration and to nothing else. */
  onExtractInline?: (concretePath: string, kind: string) => void;
  /** The box drawn with slots: its lines, from the one walk the layout read.
   *  Absent on a model from an engine that does not say where a declaration
   *  may be written, which is drawn as it always was. */
  slots?: SlotLayout;
  /** This node is a CARD: a declaration drawn in the slot holding it. */
  card?: { open: boolean; onToggle: () => void };
  /** Open or shut one slot. */
  onToggleSlot?: (site: SlotSite) => void;
  /** A reference's pill was pressed: select what it names. */
  onSelectTarget?: (site: SlotSite) => void;
  /** Select the resource a picked reference names, written as the picker shows it. */
  onSelectRef?: (target: string) => void;
  /** Whether a row draws the grip that drags it elsewhere in its body. */
  rowGrip?: (row: GraphRow) => boolean;
  /** This card's header drags it: inside its holder to move its entry, out of
   *  it to give it a name of its own. */
  cardDrag?: boolean;
  /** Take this inline declaration out of where it is written. */
  onRemoveCard?: () => void;
  /** Give this card a name and a document of its own, leaving a reference. */
  onExtract?: () => void;
  /** Open or fold a run of empty slots. */
  onToggleFold?: (key: string, open: boolean) => void;
}

/** The select value standing in for "nothing" — Radix reserves the empty
 *  string, and a resource name can never contain a space. */
const PICKER_NONE = "· none ·";
const FIND_MODULE_OPTION = "· find a module ·";

function ownershipNote(node: GraphNode): string | null {
  if (node.external && node.ownership !== "inline" && node.ownership !== "scoped") {
    const source = node.alias ?? node.module;
    return source ? `from ${source}` : "imported";
  }
  switch (node.ownership) {
    case "inline":
      return "inline";
    case "scoped":
      return "scoped";
    case "imported":
      return node.module ? `from ${node.module}` : "imported";
    case "injected":
      return "supplied";
    case "enclosing":
      return "module";
    default:
      return null;
  }
}

/** A `!if` / `!switch` the picked configuration resolves: the alternative it
 *  takes, with the others in the tooltip. A declaration-position choice has no
 *  path; one in a field names it. */
function ChoiceChip({ choice }: { choice: GraphChoice }) {
  const selected = choice.selected ?? "none";
  return (
    <span
      className="flex shrink-0 items-center gap-0.5 rounded bg-amber-50 px-1 text-[9px] text-amber-700 dark:bg-amber-950/40 dark:text-amber-300"
      data-tooltip={`${choice.path ? `${choice.path}: ` : ""}${choice.alternatives
        .map((a) => `${a.key === choice.selected ? "● " : "○ "}${a.key}${a.kind ? ` → ${a.kind}` : ""}`)
        .join("\n")}`}
    >
      <GitFork className="size-2.5" />
      {choice.path ? `${choice.path} = ` : ""}
      {selected}
    </span>
  );
}

/** A press on a control or a grip is that control's, never the start of a wire. */
/** Whether a point is on a step's block. What a step holds is drawn over its
 *  block rather than inside it, so it is told by place, not by ancestry. */
function overStepBlock(body: Element, x: number, y: number): boolean {
  return [...body.querySelectorAll("[data-step-block]")].some((block) => {
    const at = block.getBoundingClientRect();
    return x >= at.left && x <= at.right && y >= at.top && y <= at.bottom;
  });
}

/** The wire's cursor is shown only where a drag would start one. */
function showWireCursor(event: React.MouseEvent<HTMLElement>): void {
  const handle = event.currentTarget.parentElement;
  if (!handle) return;
  if (overStepBlock(event.currentTarget, event.clientX, event.clientY)) {
    handle.style.setProperty("cursor", "default", "important");
  } else handle.style.removeProperty("cursor");
}

function keepControlsFromWire(event: React.SyntheticEvent): void {
  const point = "touches" in event ? (event as React.TouchEvent).touches[0] : (event as React.MouseEvent);
  if (
    (event.target as HTMLElement).closest("button, select, input, [role=combobox], [data-grip]") ||
    (point && overStepBlock(event.currentTarget, point.clientX, point.clientY))
  ) {
    event.stopPropagation();
  }
}

/**
 * A root list node is one wire source: a drag from anywhere on its body —
 * except a step's block, a grip or a control — starts the wire that appends to
 * its list. The node is pinned, so the gesture has nothing else to mean. Clicks
 * pass through to the header and rows; only a drag past the flow's threshold
 * connects.
 */
function BodyDrag({ data, children }: { data: GraphBoxData; children: React.ReactNode }) {
  const array = data.listNode && data.connectable ? data.bodyArray : undefined;
  if (!array) return <>{children}</>;
  return (
    <Handle
      id={bodyHandleId(array)}
      type="source"
      position={Position.Right}
      isConnectable
      // Without it a plain click on the node would enter click-to-connect mode.
      onClick={undefined}
      className="!pointer-events-auto !static !flex !size-auto !min-h-0 !min-w-0 !flex-1 !translate-x-0 !translate-y-0 !flex-col !rounded-none !border-0 !bg-transparent !transform-none !cursor-crosshair [&.connectingfrom]:!cursor-grabbing"
    >
      <div
        className="contents"
        onMouseDown={keepControlsFromWire}
        onTouchStart={keepControlsFromWire}
        onMouseMove={showWireCursor}
      >
        {children}
      </div>
    </Handle>
  );
}

/** What a box's blocks read to find their own diagnostics: the resource's list,
 *  every block drawn in it, and where this box sits in the resource. */
const BlockDiagnostics = createContext<{ summary: DiagnosticsSummary | null; drawn: string[]; prefix: string } | null>(null);

/** The diagnostics the block at `path` (below this box's own) shows. */
function useBlockDiagnostics(path: string): DiagnosticsSummary | null {
  const held = useContext(BlockDiagnostics);
  return held ? diagnosticsOfBlock(held.summary, joinConcretePath(held.prefix, path), held.drawn) : null;
}

function GraphBox({ data }: NodeProps<Node<GraphBoxData>>) {
  const { node } = data;
  const diagState = useDiagnosticsState();
  const filePaths = useActiveFilePaths();
  const listNode = data.listNode;
  // Where a dragged card's holder is found, and where a list node takes one.
  const dropRef = useDropRegion(
    `box:${node.id}`,
    listNode ? { type: "list", node: node.id } : { type: "box", node: node.id },
  );
  // The list's node is not the module's box: its diagnostics are the module's.
  const summary = listNode ? undefined : summarizeResource(diagState, filePaths, node.name);
  // What a drawn block holds is shown on it; the header keeps the rest.
  const blocks = data.slots ? drawnBlockPaths(data.slots) : [];
  const headerSummary = data.slots ? diagnosticsOfBlock(summary ?? null, null, blocks) : summary;
  // A way IN is marked on the node rather than by where it sits: entry points
  // no longer have a lane, since one pulled a whole chain into it.
  const Icon = data.entryPoint ? Radio : FileCog;
  const border =
    (summary && severityBorderClass(summary.worstSeverity)) ||
    (node.unknownKind
      ? "border-amber-400 dark:border-amber-500"
      : data.unwired
        ? "border-dashed border-zinc-300 dark:border-zinc-600"
        : "border-zinc-200 dark:border-zinc-700");
  // A `shape` slot names a TYPE — no runtime relation, nothing to wire, and no
  // edge is ever drawn for it — so it is not a socket. It stays in the field
  // form, where a type is edited.
  const note = ownershipNote(node);
  const nested = data.depth > 0;
  if (data.mirror) {
    return (
      <div
        className={`flex h-full w-full items-center gap-1 overflow-hidden rounded border border-dashed bg-zinc-50/70 px-1.5 text-left dark:bg-zinc-900/40 ${
          data.selected || data.ofSelectedKind
            ? "border-indigo-400 dark:border-indigo-500"
            : "border-zinc-300 dark:border-zinc-700"
        }`}
        data-tooltip={`${node.name} — ${node.kind}, drawn in full elsewhere`}
        data-node-header
      >
        <Handle
          type="target"
          position={Position.Left}
          className="!size-1.5 !border-zinc-300 !bg-white dark:!bg-zinc-900"
        />
        <CopyMinus className="size-2.5 shrink-0 text-zinc-400" />
        <span className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">{node.name}</span>
        <span className="ml-auto shrink-0 truncate text-[9px] uppercase tracking-wide text-zinc-300 dark:text-zinc-600">
          {node.kind.split(".").pop()}
        </span>
      </div>
    );
  }

  // Not a declaration: what each instance of the kind supplies at one field. It
  // has a name and the forward reaching it, and nothing to open or configure.
  if (node.ownership === "forwarded") {
    const label = data.label ?? node.name;
    return (
      <div
        className="flex h-full w-full items-center gap-1 overflow-hidden rounded border border-dashed border-sky-300 bg-sky-50/70 px-1.5 text-left dark:border-sky-800 dark:bg-sky-950/30"
        data-tooltip={`${label} — supplied by each ${node.kind} instance, read as self.${node.name}`}
      >
        <Handle
          type="target"
          position={Position.Left}
          className="!size-1.5 !border-sky-300 !bg-white dark:!bg-zinc-900"
        />
        <Import className="size-2.5 shrink-0 text-sky-500" />
        <span className="truncate text-[11px] text-zinc-600 dark:text-zinc-300">{label}</span>
        <span className="ml-auto shrink-0 truncate text-[9px] text-sky-600 dark:text-sky-400">
          instance
        </span>
      </div>
    );
  }

  if (data.card && data.slots) return <CardBox data={data} layout={data.slots} dropRef={dropRef} />;

  // The body's tree, walked ONCE per box: the same list the geometry sized this
  // box from, so the rows cannot run past its border.
  const drawn = drawnRows(node);

  const header = (
    <div data-node-header className="cursor-pointer">
      <div className="flex items-center gap-1.5 px-2 pt-1.5">
        {listNode ? (
          listNode.icon === "exports" ? (
            <Package className="size-3.5 shrink-0 text-zinc-400" />
          ) : listNode.icon === "dispatch" ? (
            <CornerDownRight className="size-3.5 shrink-0 text-zinc-400" />
          ) : (
            <Play className="size-3.5 shrink-0 text-zinc-400" />
          )
        ) : (
          <Icon className="size-3.5 shrink-0 text-zinc-400" />
        )}
        <span className="min-w-0 truncate text-xs font-semibold text-zinc-800 dark:text-zinc-100">
          {listNode ? listNode.title : node.name}
        </span>
        {listNode && (
          <span
            className="shrink-0 text-zinc-400"
            data-tooltip={listNode.tooltip}
            aria-label={listNode.tooltip}
          >
            <Info className="size-3" />
          </span>
        )}
        {data.fanIn ? (
          <span
            className="shrink-0 rounded bg-zinc-100 px-1 text-[9px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
            data-tooltip={`${data.fanIn} call sites reach this; those not wired to it here are drawn as mirrors`}
          >
            ×{data.fanIn}
          </span>
        ) : null}
        {data.readOnly && (
          <Lock
            className="size-3 shrink-0 text-zinc-400"
            aria-label={
              node.ownership === "enclosing"
                ? "declared by the module, not this body — edit it on the module canvas"
                : "published import — its files are not editable here"
            }
          />
        )}
        {data.unwired && (
          <span
            className="shrink-0 text-zinc-400"
            data-tooltip={data.unwiredHint ?? UNWIRED_HINT}
            aria-label={data.unwiredHint ?? UNWIRED_HINT}
          >
            <Unplug className="size-3" />
          </span>
        )}
        {headerSummary && (
          <span data-no-open className="ml-auto flex shrink-0">
            <DiagnosticBadge summary={headerSummary} size="sm" />
          </span>
        )}
        {data.inlineAction && (
          // The span carries the tooltip: a disabled button shows none of its own.
          <span
            data-no-open
            data-tooltip={data.inlineAction.reason ?? "Move this resource into the slot that references it"}
            className={headerSummary ? "shrink-0" : "ml-auto shrink-0"}
          >
            <button
              type="button"
              data-no-open
              disabled={!!data.inlineAction.reason}
              aria-label={`Move ${node.name} inline`}
              className="nodrag nopan block rounded p-0.5 text-zinc-400 enabled:hover:bg-zinc-200 enabled:hover:text-zinc-700 disabled:pointer-events-none disabled:opacity-40 dark:enabled:hover:bg-zinc-700"
              onClick={(e) => {
                e.stopPropagation();
                data.inlineAction?.onInline();
              }}
            >
              <FoldVertical className="size-3" />
            </button>
          </span>
        )}
        {data.onDelete && (
          <button
            type="button"
            data-no-open
            data-tooltip="Delete this resource"
            aria-label={`Delete ${node.name}`}
            // Always there: one appearing on hover would push the diagnostic badge aside and
            // take its place under the pointer.
            className={`nodrag nopan shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-red-600 dark:hover:bg-zinc-700 ${
              headerSummary || data.inlineAction ? "" : "ml-auto"
            }`}
            onClick={(e) => {
              e.stopPropagation();
              data.onDelete?.();
            }}
          >
            <Trash2 className="size-3" />
          </button>
        )}
      </div>
      {!listNode && (
      <div className="flex items-center gap-1 px-2 pb-1">
        <span className="truncate text-[10px] uppercase tracking-wide text-zinc-400">
          {node.unknownKind
            ? "unresolved kind"
            : (data.kindLabel ?? node.kind)}
        </span>
        {note && (
          <span className="shrink-0 rounded bg-zinc-100 px-1 text-[9px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
            {note}
          </span>
        )}
        {node.family && (
          <span
            className="flex shrink-0 items-center gap-0.5 rounded bg-sky-50 px-1 text-[9px] text-sky-700 dark:bg-sky-950/40 dark:text-sky-300"
            data-tooltip={`one member for each ${node.family.as} of ${node.family.source}`}
          >
            <Repeat className="size-2.5" />
            {node.family.source}
          </span>
        )}
        {node.choice && <ChoiceChip choice={node.choice} />}
        {(node.choices ?? []).map((choice) => (
          <ChoiceChip key={choice.path} choice={choice} />
        ))}
        {/* A box drawn with slots has a fixed header, so its zones are a chip. */}
        {data.slots && (data.zones ?? []).length > 0 && (
          <span
            className="flex shrink-0 items-center gap-0.5 rounded bg-violet-50 px-1 text-[9px] text-violet-700 dark:bg-violet-950/40 dark:text-violet-300"
            data-tooltip={(data.zones ?? [])
              .map(
                (zone) =>
                  `${zone.site}${Object.keys(zone.attributes).length > 0 ? ` — ${Object.entries(zone.attributes).map(([name, reason]) => `${name}: ${reason}`).join(", ")}` : ""}`,
              )
              .join("\n")}
          >
            <Shield className="size-2.5" />
            {(data.zones ?? []).length}
          </span>
        )}
        {data.heldBy ? (
          <span
            className="ml-auto shrink-0 rounded bg-zinc-100 px-1 text-[9px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
            data-tooltip={`${data.heldBy} resource(s) hold this`}
          >
            ×{data.heldBy}
          </span>
        ) : null}
      </div>
      )}
    </div>
  );

  const box = (
    <div
      className={`flex w-full flex-col rounded-md border text-left shadow-sm ${
        nested
          ? "bg-zinc-50/90 dark:bg-zinc-800/60"
          : "bg-white dark:bg-zinc-900"
      } ${border} ${
        data.selected ? "ring-2 ring-indigo-400 ring-offset-1 dark:ring-offset-zinc-900" : ""
      } ${
        data.inZone ? "ring-1 ring-violet-300 dark:ring-violet-700" : ""
      } ${data.ofSelectedKind ? "ring-1 ring-indigo-300 dark:ring-indigo-700" : ""}`}
      style={{ height: nested ? "100%" : undefined, minHeight: nested ? undefined : "100%" }}
      ref={data.slots ? dropRef : undefined}
    >
      {!listNode && (
        <Handle
          type="target"
          position={Position.Left}
          className="!size-2 !border-zinc-400 !bg-white dark:!bg-zinc-900"
        />
      )}
      <BodyDrag data={data}>
      {data.slots ? (
        <BlockDiagnostics.Provider value={{ summary: summary ?? null, drawn: blocks, prefix: "" }}>
          <SlotBody
            layout={data.slots}
            data={data}
            header={
              <div data-node-header className="cursor-pointer overflow-hidden" style={{ height: headerHeightOf(node) }}>
                {header}
              </div>
            }
          />
        </BlockDiagnostics.Provider>
      ) : (
        <>
          <div className={node.root ? "overflow-hidden" : undefined} style={node.root ? { height: headerHeightOf(node) } : undefined}>
            {header}
          </div>
      {(data.zones ?? []).map((zone) => (
        <div
          key={zone.site}
          className="mx-2 mb-1 flex items-center gap-1 rounded bg-violet-50 px-1 py-0.5 text-[9px] text-violet-700 dark:bg-violet-950/40 dark:text-violet-300"
          data-tooltip={Object.entries(zone.attributes)
            .map(([name, reason]) => `${name}: ${reason}`)
            .join("\n")}
        >
          <Shield className="size-2.5 shrink-0" />
          <span className="truncate">
            {zone.site}
            {Object.keys(zone.attributes).length > 0
              ? ` — ${Object.keys(zone.attributes).join(", ")}`
              : ""}
          </span>
        </div>
      ))}

      {collapsibleProps(node).map((prop) => (
        <PropertyGroup
          key={prop.key}
          prop={prop}
          label={data.arrayLabels?.[prop.key] ?? slotLabel(prop.key, data.portTitles)}
          drawn={drawn}
          onToggle={() => data.onToggleProperty(prop.key)}
          data={data}
        />
      ))}
      {listNode && exportsAreEmpty(node) && (
        <p
          className="h-[44px] overflow-hidden px-2 text-[10px] leading-snug text-zinc-400"
          data-tooltip={listNode.hint}
        >
          {listNode.hint}
        </p>
      )}
        </>
      )}
      </BodyDrag>
    </div>
  );

  if (!data.onToggleTarget && !data.onToggleExport && !data.onAskAgent && !data.onDelete) return box;
  const list = data.targetsTitle ?? "Targets";
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{box}</ContextMenuTrigger>
      {/* Portalled, and React still bubbles its clicks through the box — which
          would open the resource under the menu. */}
      <ContextMenuContent data-no-open className="w-48" onClick={(e) => e.stopPropagation()}>
        {data.onToggleTarget && (
          <ContextMenuItem className="text-xs" onSelect={data.onToggleTarget}>
            {data.inTargets ? <ListMinus /> : <ListPlus />}
            {data.inTargets ? `Remove from ${list}` : `Add to ${list}`}
          </ContextMenuItem>
        )}
        {data.onToggleExport && (
          <ContextMenuItem className="text-xs" onSelect={data.onToggleExport}>
            {data.exported ? <PackageMinus /> : <PackagePlus />}
            {data.exported ? "Stop exporting" : "Export"}
          </ContextMenuItem>
        )}
        {data.onAskAgent && (
          <ContextMenuItem className="text-xs" onSelect={data.onAskAgent}>
            <Sparkles />
            Ask AI
          </ContextMenuItem>
        )}
        {data.onDelete && (
          <ContextMenuItem className="text-xs" onSelect={data.onDelete}>
            <Trash2 />
            Delete
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

const UNWIRED_HINT = "nothing references this, and it is in no targets";

/**
 * One collapsible branch of a box: its slots, its ordered rows, and — where
 * collapsing it would hide something — the control that puts the whole thing
 * away.
 *
 * Collapsing hides what the branch REACHES, not the branch itself — the header
 * line stays, because it is what reopens it, and because a slot with no socket
 * is a slot nothing can be wired into. A branch that reaches nothing therefore
 * gets no control at all (see `isCollapsible`), and is drawn open.
 */
function PropertyGroup({
  prop,
  label,
  drawn,
  onToggle,
  data,
}: {
  prop: CollapsibleProp;
  label: string;
  /** The box's rows, already capped — filtered here to this branch rather than
   *  re-walked, so every branch agrees with the geometry. */
  drawn: GraphRow[];
  onToggle: () => void;
  data: GraphBoxData;
}) {
  const collapsible = isCollapsible(prop);
  const open = !collapsible || data.isOpen(prop.key);
  const rows = open ? drawn.filter((row) => branchOf(data.node, row.array) === prop.key) : [];
  // The count a reader recognises is the array's own length — a `while` is one
  // step, however many statements are inside it.
  const count = prop.rows.filter((row) => !row.parent).length;
  return (
    <>
      {prop.ports.map((port) =>
        isPickerPort(port) ? (
          <PickerPortRows key={port.slot} port={port} label={label} data={data} />
        ) : (
          <PortRow
            key={port.slot}
            port={port}
            label={label}
            collapsed={data.collapsedHolds.find((h) => h.slot === port.slot)?.targets ?? []}
            connectable={(data.connectable ?? false) && open}
            open={open}
            {...(collapsible ? { onToggle } : {})}
            {...(data.onCreateAtSlot ? { onCreate: data.onCreateAtSlot } : {})}
            {...(data.onClearSlot ? { onClear: data.onClearSlot } : {})}
          />
        ),
      )}
      {/* The branch header. Drawn for any branch that is a LIST, not only an
          appendable one: a library's exports have rows and no add affordance,
          and gating this on `ordered` left them with no label and no rows. */}
      {isList(prop) && hasListHeader(prop) && (
        <ListHeader prop={prop} label={label} collapsible={collapsible} open={open} count={count} onToggle={onToggle} data={data} />
      )}
      {data.listNode && !prop.exportList && isList(prop) && prop.rows.length === 0 && (
        <p
          className="h-[44px] overflow-hidden px-2 text-[10px] leading-snug text-zinc-400"
          data-tooltip={data.listNode.hint}
        >
          {data.listNode.hint}
        </p>
      )}
      {rows.map((row) => (
        <RowLine
          key={row.id}
          row={row}
          // Last within its OWN array — a nested row's siblings are its branch's,
          // not the whole body's, so the count comes from the array it sits in.
          last={(data.rowCountByArray?.[row.array] ?? 0) - 1 === row.index}
          onSelect={data.onSelectRow}
          {...(data.onCreateAtSlot && row.dispatch && !row.dispatch.inline && !row.target
            ? { onCreate: (at: ScreenPoint) => data.onCreateAtSlot!(row.dispatch!.path, at) }
            : {})}
          {...(data.onClearSlot && row.dispatch && (row.dispatch.inline || row.target)
            ? { onClear: () => data.onClearSlot!(row.dispatch!.path) }
            : {})}
          {...(data.onExtractInline && row.kind === "inline" && row.declares
            ? { onExtract: () => data.onExtractInline!(row.path, row.declares!) }
            : {})}
          {...(data.onMoveRow ? { onMove: data.onMoveRow } : {})}
          {...(data.onRemoveRow ? { onRemove: data.onRemoveRow } : {})}
          {...(data.onEditRowInputs ? { onEditInputs: data.onEditRowInputs } : {})}
        />
      ))}
      {hasAppendButton(data.node, prop) ? (
        <AppendButton prop={prop} data={data} />
      ) : (
        prop.addsEntry && open && data.onAddRow && <AddRow label={label} onAdd={() => data.onAddRow!(prop.key)} />
      )}
    </>
  );
}

/** The full-width button under a list of blocks. It adds the entry the engine
 *  states needs no reference, else opens the menu of what fits; beside a box it
 *  keeps the socket a wire appends from. */
function AppendButton({ prop, data }: { prop: CollapsibleProp; data: GraphBoxData }) {
  const array = data.listNode ? data.bodyArray : prop.key;
  const label = data.listNode ? data.listNode.addLabel : (data.appendLabels?.[prop.key] ?? "Add step");
  const offered = !!array && !!data.onAddAt && (!!data.listNode || !!data.appendArrays?.includes(array));
  const blank = data.onAddRow ? () => data.onAddRow!(prop.key) : undefined;
  const press =
    prop.blankEntry && blank
      ? blank
      : offered
        ? (e: React.MouseEvent) => data.onAddAt!(array!, pointOf(e))
        : prop.addsEntry
          ? blank
          : undefined;
  if (!label || !press) return null;
  return (
    <div className="relative h-full">
      <AddButton label={label} onPress={press} />
      {!data.listNode && offered && (
        <Handle
          id={appendHandleId(array!)}
          type="source"
          position={Position.Right}
          isConnectable={data.connectable ?? false}
          data-tooltip={`Drag to a resource: ${label}`}
          className="!size-1.5 !border-dashed !border-zinc-400 !bg-transparent"
        />
      )}
    </div>
  );
}

function AddButton({ label, onPress }: { label: string; onPress: (e: React.MouseEvent) => void }) {
  return (
    <button
      type="button"
      data-no-open
      data-tooltip={label}
      className="nodrag nopan absolute top-0 flex h-[22px] items-center justify-center gap-1 rounded-md bg-zinc-100 text-[10px] text-zinc-500 hover:bg-zinc-200 hover:text-zinc-800 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
      style={{ left: STEP_MARGIN, right: STEP_MARGIN }}
      onClick={(e) => {
        e.stopPropagation();
        onPress(e);
      }}
    >
      <Plus className="size-3" />
      {label}
    </button>
  );
}

/** A list's header line: its label and what appends to it, with a chevron and a
 *  count where the list can be put away. */
function ListHeader({
  prop,
  label,
  collapsible,
  open,
  count,
  onToggle,
  data,
}: {
  prop: CollapsibleProp;
  label: string;
  collapsible: boolean;
  open: boolean;
  count: number;
  onToggle: () => void;
  data: GraphBoxData;
}) {
  const appends = !data.listNode && data.onAddAt && data.appendArrays?.includes(prop.key);
  return (
    <div className="relative">
      <button
        type="button"
        data-no-open
        disabled={!collapsible}
        data-tooltip={
          collapsible ? (open ? `Put away ${label}` : `Show ${label}`) : `${label} — nothing yet`
        }
        className={`nodrag nopan flex h-[18px] w-full items-center gap-1 px-2 text-[10px] text-zinc-400 enabled:hover:bg-zinc-50 enabled:hover:text-zinc-700 dark:enabled:hover:bg-zinc-800 dark:enabled:hover:text-zinc-200 ${
          appends ? "pr-6" : ""
        }`}
        onClick={(e) => {
          e.stopPropagation();
          if (collapsible) onToggle();
        }}
      >
        {collapsible &&
          (open ? (
            <ChevronDown className="size-2.5 shrink-0" />
          ) : (
            <ChevronRight className="size-2.5 shrink-0" />
          ))}
        <span className="truncate">{label}</span>
        <span className="ml-auto shrink-0">{count || ""}</span>
      </button>
      {prop.names === "kind" && data.onAddKind && (
        <button
          type="button"
          data-no-open
          data-tooltip={`Export a kind from ${data.listNode?.subject ?? "this module"}`}
          aria-label={`Add to ${label}`}
          className="nodrag nopan absolute right-6 top-0 flex h-[18px] items-center rounded px-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
          onClick={(e) => {
            e.stopPropagation();
            data.onAddKind!(pointOf(e));
          }}
        >
          <Plus className="size-2.5" />
        </button>
      )}
      {/* Where a drag that APPENDS an entry starts: an entry that does not
          exist has no row to start from. */}
      {prop.names === "resource" && data.onAddAt && data.appendArrays?.includes(prop.key) && (
        <button
          type="button"
          data-no-open
          data-tooltip={`Add a resource to ${data.listNode?.subject ?? "the exports"}`}
          className="nodrag nopan absolute right-6 top-0 flex h-[18px] items-center gap-0.5 rounded px-1 text-[10px] text-indigo-600 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-950"
          onClick={(e) => {
            e.stopPropagation();
            data.onAddAt!(prop.key, pointOf(e));
          }}
        >
          <Plus className="size-2.5" />
          Add resource
        </button>
      )}
      {/* The add site, offered as a press: the same menu a wire let go in empty space opens. */}
      {!data.listNode && data.onAddAt && data.appendArrays?.includes(prop.key) && (
        <button
          type="button"
          data-no-open
          data-tooltip={data.appendLabels?.[prop.key] ?? label}
          aria-label={data.appendLabels?.[prop.key] ?? label}
          className="nodrag nopan absolute right-2 top-0 flex h-[18px] items-center rounded px-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
          onClick={(e) => {
            e.stopPropagation();
            data.onAddAt!(prop.key, pointOf(e));
          }}
        >
          <Plus className="size-2.5" />
        </button>
      )}
      {!data.listNode && data.appendArrays?.includes(prop.key) && (
        <Handle
          id={appendHandleId(prop.key)}
          type="source"
          position={Position.Right}
          isConnectable={data.connectable ?? false}
          data-tooltip={`Drag to a resource to add it to ${label}`}
          className="!size-1.5 !border-dashed !border-zinc-400 !bg-transparent"
        />
      )}
    </div>
  );
}

/** One declared slot. An empty one keeps its socket: the slot exists whether or
 *  not anything fills it, and it is the only thing an editor can offer to fill.
 *  `onToggle` is absent when collapsing would hide nothing — the chevron is
 *  then not drawn at all, and the row's first column goes to the label. */
function PortRow({
  port,
  label,
  collapsed,
  connectable,
  open,
  onToggle,
  onCreate,
  onClear,
}: {
  port: GraphPort;
  label: string;
  collapsed: string[];
  connectable: boolean;
  open: boolean;
  onToggle?: () => void;
  onCreate?: (concretePath: string, at: ScreenPoint) => void;
  onClear?: (concretePath: string) => void;
}) {
  const filled = port.slots.filter((s) => s.target || s.inline);
  const empty = filled.length === 0;
  const filledPath = filled.length === 1 ? filled[0].path : undefined;
  const inlineCount = port.slots.filter((s) => s.inline).length;
  return (
    <div className="group relative flex h-5 items-center gap-1 px-2 text-[10px]">
      {onToggle && (
        <button
          type="button"
          data-no-open
          data-tooltip={open ? `Put away ${label}` : `Show what ${label} reaches`}
          aria-label={open ? `Put away ${label}` : `Show what ${label} reaches`}
          aria-expanded={open}
          className="nodrag nopan shrink-0 text-zinc-300 hover:text-zinc-600 dark:text-zinc-600 dark:hover:text-zinc-300"
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        >
          {open ? <ChevronDown className="size-2.5" /> : <ChevronRight className="size-2.5" />}
        </button>
      )}
      <span className={empty ? "truncate text-zinc-400" : "truncate text-zinc-600 dark:text-zinc-300"}>
        {label}
      </span>
      {empty ? (
        <CircleDashed
          className="size-2.5 shrink-0 text-zinc-300 dark:text-zinc-600"
          aria-label="unset — drag from the socket, or set it in the panel"
        />
      ) : collapsed.length > 0 ? (
        <span className="ml-auto truncate text-zinc-500 dark:text-zinc-400">
          {collapsed.join(", ")}
        </span>
      ) : inlineCount > 0 ? (
        <span className="ml-auto text-zinc-400" data-tooltip="declared inline at this slot">
          inline{inlineCount > 1 ? ` ×${inlineCount}` : ""}
        </span>
      ) : (
        <span className="ml-auto text-zinc-400">{filled.length > 1 ? `×${filled.length}` : ""}</span>
      )}
      {port.slots.map((slot) => (
        <Handle
          key={slot.path}
          id={handleId(slot.path)}
          type="source"
          position={Position.Right}
          isConnectable={connectable}
          className="!size-1.5 !border-zinc-300 !bg-white dark:!border-zinc-600 dark:!bg-zinc-900"
        />
      ))}
      {/* The append slot: dragging from here writes a NEW array item, which is
          the only way to add one without a name to type first. */}
      {port.addPath && (
        <Handle
          id={handleId(port.addPath)}
          type="source"
          position={Position.Right}
          isConnectable={connectable}
          className="!size-1.5 !border-dashed !border-zinc-400 !bg-transparent"
        />
      )}
      {/* An array always has a next site, so it keeps its "add"; a single slot
          that is already filled offers the only other thing it can — emptying
          it. */}
      {port.addPath
        ? onCreate && (
            <SlotButton kind="add" className={empty ? "ml-auto" : ""} onClick={(at) => onCreate(port.addPath!, at)} />
          )
        : filledPath && onClear
          ? <SlotButton kind="clear" onClick={() => onClear(filledPath)} />
          : onCreate && port.slots[0] && (
              <SlotButton kind="add" className="ml-auto" onClick={(at) => onCreate(port.slots[0].path, at)} />
            )}
    </div>
  );
}

/**
 * What a slot offers: fill it, or empty it.
 *
 * ONE control, because a slot is in one of two states and the reader is asking
 * about the state it is in — an "add" beside a slot that is already occupied
 * offers a gesture whose only possible meaning is "replace what is here", said
 * by the wrong word. Shown on hover, like a row's own controls: a permanent
 * control on every socket is a lot of chrome for something used once per slot,
 * and the drag into empty space reaches the same picker for anyone who prefers
 * it.
 */
function SlotButton({
  kind,
  onClick,
  className = "",
}: {
  kind: "add" | "clear";
  onClick: (at: ScreenPoint) => void;
  className?: string;
}) {
  const Icon = kind === "add" ? Plus : Eraser;
  return (
    <button
      type="button"
      data-no-open
      data-tooltip={kind === "add" ? "Fill this slot" : "Empty this slot"} aria-label={kind === "add" ? "Fill this slot" : "Empty this slot"}
      className={`nodrag nopan shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200 ${className}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick(pointOf(e));
      }}
    >
      <Icon className="size-2.5" />
    </button>
  );
}

/**
 * An ambient hold, as one select per occupancy.
 *
 * A connection, a table, a declared shape is HELD by half the module, so the
 * canvas never draws the edge — it shows the name. Showing it as text left the
 * one field a reader most often wants to change reachable only through the
 * detail panel, while the empty case showed a socket that no line could ever
 * leave. The select is what the old canvas offered for exactly these slots, and
 * what the panel still offers for the same field, so the two agree about what
 * may fill it.
 *
 * Array-valued holds draw a row per entry plus one for the next, which is how a
 * schema's first table is added at all; the label rides the first row, since
 * repeating it down the stack says nothing.
 */
function PickerPortRows({
  port,
  label,
  data,
}: {
  port: GraphPort;
  label: string;
  data: GraphBoxData;
}) {
  const options = data.pickerOptions?.(port) ?? { candidates: [], createKinds: [] };
  return (
    <>
      {pickerRows(port).map((row, index) => (
        <PickerRow
          key={row.path ?? `slot-${index}`}
          label={index === 0 ? label : ""}
          role={row.role}
          value={row.target}
          candidates={options.candidates}
          createKinds={data.onCreateRef ? options.createKinds : []}
          holdsRemove={!!port.array}
          refs={options.kindNames ?? port.refs}
          {...(data.onFindModule ? { onFindModule: data.onFindModule } : {})}
          {...(row.path && data.onPickRef
            ? { onPick: (target: string | null) => data.onPickRef!(row.path!, target) }
            : {})}
          {...(row.path && data.onCreateRef
            ? { onCreate: (kind: string) => data.onCreateRef!(row.path!, kind) }
            : {})}
          {...(row.role === "item" && row.path && data.onClearSlot
            ? { onRemove: () => data.onClearSlot!(row.path!) }
            : {})}
          {...(data.onSelectRef
            ? { onOpen: row.target ? () => data.onSelectRef!(row.target!) : null }
            : {})}
        />
      ))}
    </>
  );
}

/** One picked slot: the name it holds, changeable in place. Disabled — rather
 *  than absent — where no write can land, so a published import still reads as
 *  a slot holding something. */
function PickerRow({
  label,
  role,
  value,
  variant,
  candidates,
  allListed,
  createKinds,
  holdsRemove,
  refs,
  onFindModule,
  onPick,
  onCreate,
  onRemove,
  onOpen,
}: {
  label: string;
  role: "slot" | "item" | "add";
  value: string | undefined;
  /** `entry`: the select alone; `add`: the full-width button under a list. */
  variant?: "entry" | "add";
  candidates: string[];
  /** Nothing is left to offer because the list holds every candidate. */
  allListed?: true;
  createKinds: string[];
  /** Another line of this list can carry a remove, so every line of it holds its room. */
  holdsRemove: boolean;
  /** The kinds the slot takes, said when nothing fits it. */
  refs: string[];
  onFindModule?: (query: string) => void;
  onPick?: (target: string | null) => void;
  onCreate?: (kind: string) => void;
  /** Take this ENTRY out of its array. Array items only — an array has no
   *  holes, so removing is the only thing emptying one can mean. */
  onRemove?: () => void;
  /** Select the resource this line names. `null` on a line that names none,
   *  which holds the button's room so every select stays aligned. */
  onOpen?: (() => void) | null;
}) {
  // A name written into the slot that no longer resolves is still offered, or
  // opening the select would silently drop what the manifest says.
  const known = value && !candidates.includes(value) ? [value, ...candidates] : candidates;
  const noneLeft = known.length === 0 && !(onCreate && createKinds.length > 0);
  const nothingFits = !allListed && refs.length > 0 && noneLeft;
  const select = (
    <Select
      value={value ?? PICKER_NONE}
      disabled={!onPick}
      onValueChange={(next) => {
        if (next.startsWith(CREATE_REF_OPTION_PREFIX)) {
          onCreate?.(next.slice(CREATE_REF_OPTION_PREFIX.length));
          return;
        }
        if (next === FIND_MODULE_OPTION) {
          onFindModule?.(moduleQueryFor(refs));
          return;
        }
        onPick?.(next === PICKER_NONE ? null : next);
      }}
    >
      {variant === "add" ? (
        <SelectTrigger
          size="sm"
          data-tooltip={label}
          className="nodrag nopan !h-[22px] !min-h-0 w-full !justify-center !gap-1 !rounded-md !border-0 !bg-zinc-100 !px-1 !py-0 !text-[10px] text-zinc-500 !shadow-none hover:!bg-zinc-200 hover:text-zinc-800 disabled:!opacity-100 dark:!bg-zinc-800 dark:text-zinc-400 dark:hover:!bg-zinc-700 dark:hover:text-zinc-100 [&>svg:last-child]:hidden"
        >
          <Plus className="size-3" />
          {label}
        </SelectTrigger>
      ) : (
        <SelectTrigger
          size="sm"
          className="nodrag nopan !h-4 !min-h-0 !gap-1 !rounded !px-1 !py-0 !text-[10px] max-w-[120px] disabled:!opacity-100"
        >
          <SelectValue placeholder="—" />
        </SelectTrigger>
      )}
      {/* The add button shows no value, which an item-aligned list needs to be placed. */}
      <SelectContent {...(variant === "add" ? { position: "popper" as const, align: "start" as const } : {})}>
        {role !== "item" && variant !== "add" && <SelectItem value={PICKER_NONE}>—</SelectItem>}
        {allListed && noneLeft && (
          <p className="max-w-[200px] px-2 py-1.5 text-[10px] text-zinc-500 dark:text-zinc-400">
            Everything that fits is already listed.
          </p>
        )}
        {nothingFits && (
          <p className="max-w-[200px] px-2 py-1.5 text-[10px] text-zinc-500 dark:text-zinc-400">
            {noCandidatesText(refs)}
          </p>
        )}
        {nothingFits && onFindModule && <SelectItem value={FIND_MODULE_OPTION}>Find a module…</SelectItem>}
        {known.map((name) => (
          <SelectItem key={name} value={name}>
            {name}
          </SelectItem>
        ))}
        {onCreate &&
          createKinds.map((kind) => (
            <SelectItem
              key={`${CREATE_REF_OPTION_PREFIX}${kind}`}
              value={`${CREATE_REF_OPTION_PREFIX}${kind}`}
            >
              New {kind}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  );
  if (variant === "entry") return select;
  if (variant === "add") {
    return (
      <div style={{ paddingLeft: STEP_MARGIN, paddingRight: STEP_MARGIN }} data-no-open>
        {select}
      </div>
    );
  }
  return (
    <div className="group flex h-5 items-center gap-1 px-2 text-[10px]" data-no-open>
      <span className="truncate text-zinc-600 dark:text-zinc-300">{label}</span>
      {/* One right-aligned group, so a label lines up with every other label on
          the box whatever controls its own line carries — and so nothing slides
          under the pointer when the remove appears. */}
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {/* The line that APPENDS says so. It used to render exactly like a
            filled one, so the only thing marking "add another" was an empty
            select at the bottom of a stack. */}
        {role === "add" && (
          <Plus className="size-2.5 text-zinc-400" aria-label={`Add to ${label || "list"}`} />
        )}
        {select}
        {onOpen !== undefined && (
          <span className="flex size-3.5 shrink-0 items-center justify-center">
            {onOpen && <OpenButton name={value} onOpen={onOpen} />}
          </span>
        )}
        {/* The remove's slot is held on EVERY line of a list, not just the lines
            that have one: held only where the control exists, it aligned those
            selects 20px left of the rest. A line outside a list holds none. */}
        {(holdsRemove || onRemove) && (
        <span className="flex size-3.5 shrink-0 items-center justify-center">
          {onRemove && (
            <button
              type="button"
              data-tooltip="Remove this entry" aria-label="Remove this entry"
              className="nodrag nopan rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
              onClick={(e) => {
                e.stopPropagation();
                onRemove();
              }}
            >
              <Trash2 className="size-2.5" />
            </button>
          )}
        </span>
        )}
      </span>
    </div>
  );
}

/**
 * One ordered entry, drawn in written order because the order is behaviour —
 * moved by its grip, which nothing else on the canvas starts from, or by the
 * move controls, which work from the keyboard and on a touch screen.
 */
function RowLine({
  row,
  slotted,
  inBlock,
  fold,
  grip,
  last,
  onCreate,
  onClear,
  onExtract,
  onSelect,
  onMove,
  onRemove,
  onEditInputs,
}: {
  row: GraphRow;
  /** Drawn on a canvas of slots: its call is the slot beneath it, so the line
   *  keeps only its identity — and room on the left for the grip. `true` when
   *  this row has that slot. */
  slotted?: boolean;
  /** A step: its line sits inside its block, which carries the handle. */
  inBlock?: { left: number; right: number };
  /** Shows or puts away what the step holds. */
  fold?: { open: boolean; onToggle: () => void };
  /** The grip that drags it, where it has somewhere to go. */
  grip?: React.ReactNode;
  last: boolean;
  /** Create a resource and wire it into this row's own dispatch — a step's
   *  `invoke:`, a route's `handler:`, a boot target. Absent once the slot is
   *  filled, where {@link onClear} takes its place, and where a write cannot
   *  land. */
  onCreate?: (at: ScreenPoint) => void;
  /** Empty this row's dispatch, whether it holds a reference or a declaration
   *  written at the site. */
  onClear?: () => void;
  /** Give this declaration a name and a document of its own. `inline` rows
   *  only — it is the one thing that can be done to a declaration and to
   *  nothing else. */
  onExtract?: () => void;
  onSelect?: (row: GraphRow) => void;
  onMove?: (row: GraphRow, toIndex: number) => void;
  onRemove?: (row: GraphRow) => void;
  onEditInputs?: (row: GraphRow) => void;
}) {
  // What the row IS, in the order a reader recognizes it by: its declared name,
  // else what matches it, else what it dispatches to — a boot target has none of
  // the first two and is entirely "run this". The concrete path is the last
  // resort, and says nothing a reader wanted.
  const matched = row.match ? matchLabel(row.match) : undefined;
  // A DECLARATION written at the site is named by the kind it declares — there
  // is nothing elsewhere to point at, so the kind is the whole identity.
  //
  // What a statement IS comes from the branch it matched. The chip reads the
  // author's own title where there is one, and the branch's IDENTITY otherwise
  // — never a segment sliced out of the title, which was a vocabulary hidden
  // inside prose the author is free to reword.
  const keyword = row.variantLabel ?? row.variant;
  const named =
    row.declares ??
    row.name ??
    row.emitted ??
    (row.repeat ? `each ${row.repeat.as} of ${row.repeat.source}` : undefined) ??
    matched ??
    (slotted ? undefined : row.target);
  // The branch is a chip whether or not the row has a name, so every row of a
  // list reads alike.
  const chip = keyword;
  const label = named ?? (keyword ? "" : row.path);
  // Suppress the arrow when the label already IS the target, and where the slot
  // beneath names it.
  const dispatch = !slotted && row.target && label !== row.target ? row.target : undefined;
  // Reordering and removal are for ORDERED entries: a declaration has no
  // sibling to be moved past, and removing it is an edit to its host's config
  // rather than a splice.
  const ordered = isOrderedRow(row);
  // A step's block holds the diagnostics inside the step.
  const rowBadge = useBlockDiagnostics(row.path);
  const blockBadge = inBlock ? rowBadge : null;
  const RowIcon =
    row.kind === "inline" ? Braces : row.kind === "reference" ? CornerDownRight : row.kind === "repeat" ? Repeat : null;
  return (
    <div
      className={`group relative flex h-5 items-center gap-1 text-[10px] ${inBlock ? "" : "px-2"}`}
      style={
        inBlock
          ? { paddingLeft: inBlock.left, paddingRight: inBlock.right }
          : { paddingLeft: ROW_PAD + row.depth * ROW_DEPTH_INDENT }
      }
    >
      {/* The grip sits in the row's left padding, so the text lines up with the slot under it. */}
      {!inBlock && grip && (
        <span className="absolute inset-y-0 w-2" style={{ left: row.depth * ROW_DEPTH_INDENT }}>
          {grip}
        </span>
      )}
      {fold ? (
        <button
          type="button"
          data-no-open
          data-tooltip={fold.open ? "Collapse" : "Expand"}
          aria-label={fold.open ? "Collapse" : "Expand"}
          aria-expanded={fold.open}
          className="nodrag nopan shrink-0 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
          onClick={(e) => {
            e.stopPropagation();
            fold.onToggle();
          }}
        >
          {fold.open ? <ChevronDown className="size-2.5" /> : <ChevronRight className="size-2.5" />}
        </button>
      ) : (
        inBlock && <span className="size-2.5 shrink-0" />
      )}
      {RowIcon && <RowIcon className="size-2.5 shrink-0 text-zinc-400" />}
      {chip && (
        <button
          type="button"
          className={`nodrag nopan shrink-0 cursor-pointer rounded px-1 text-[9px] text-zinc-500 hover:text-indigo-600 dark:text-zinc-400 dark:hover:text-indigo-300 ${
            inBlock ? "bg-white dark:bg-zinc-900" : "bg-zinc-100 dark:bg-zinc-800"
          }`}
          data-tooltip={row.variantLabel ?? row.variant}
          onClick={() => onSelect?.(row)}
        >
          {chip}
        </button>
      )}
      {label && (
        <button
          type="button"
          className={`nodrag nopan cursor-pointer truncate text-left hover:text-indigo-600 dark:hover:text-indigo-300 ${
            row.kind === "inline" ? "font-medium text-zinc-500 dark:text-zinc-400" : "text-zinc-700 dark:text-zinc-200"
          }`}
          data-tooltip={row.kind === "inline" ? "declared here — click to edit it" : undefined}
          onClick={() => onSelect?.(row)}
        >
          {label}
        </button>
      )}
      {row.unknownKind && (
        <span className="shrink-0 text-[9px] text-amber-500" data-tooltip="this kind resolves to nothing">
          ?
        </span>
      )}
      {/* The expression this statement turns on. It takes the right-hand side
          when there is no target to name there — for a loop it IS the
          behaviour — and shrinks to a marker beside the arrow when there is,
          because what a dispatch calls outranks whether it is guarded. */}
      {row.predicate && !dispatch && !slotted && (
        <span
          className="ml-auto truncate font-mono text-[9px] text-zinc-400"
          data-tooltip={row.predicate}
        >
          {row.predicate}
        </span>
      )}
      {row.predicate && (dispatch || slotted) && (
        <span className="ml-auto shrink-0 text-zinc-400" data-tooltip={row.predicate} aria-label={row.predicate}>
          <Filter className="size-2.5" />
        </span>
      )}
      {dispatch && (
        <span
          className={`${row.predicate ? "" : "ml-auto "}truncate text-zinc-400`}
          data-tooltip={`dispatches ${dispatch}`}
        >
          → {dispatch}
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-0.5">
        {blockBadge && <DiagnosticBadge summary={blockBadge} size="sm" />}
        {onCreate && (
          <RowButton title="Create a resource and wire it here" onClick={onCreate}>
            <Plus className="size-2.5" />
          </RowButton>
        )}
        {onClear && (
          <RowButton title="Empty this slot" onClick={onClear}>
            <Eraser className="size-2.5" />
          </RowButton>
        )}
        {onExtract && (
          <RowButton
            title="Give this its own name and document, leaving a reference here"
            onClick={onExtract}
          >
            <FilePlus2 className="size-2.5" />
          </RowButton>
        )}
        {onEditInputs && row.inputs && (
          <RowButton title="Edit this call's arguments" onClick={() => onEditInputs(row)}>
            <SlidersHorizontal className="size-2.5" />
          </RowButton>
        )}
        {ordered && onMove && row.index > 0 && (
          <RowButton title="Move up — order is behaviour" onClick={() => onMove(row, row.index - 1)}>
            <ChevronsUp className="size-2.5" />
          </RowButton>
        )}
        {ordered && onMove && !last && (
          <RowButton title="Move down" onClick={() => onMove(row, row.index + 1)}>
            <ChevronsDown className="size-2.5" />
          </RowButton>
        )}
        {(ordered || row.kind === "export") && onRemove && (
          <>
            <span aria-hidden className="mx-0.5 h-3 w-px bg-zinc-200 dark:bg-zinc-700" />
            <RowButton title="Remove" destructive onClick={() => onRemove(row)}>
              <Trash2 className="size-2.5" />
            </RowButton>
          </>
        )}
      </span>
      {/* A socket is where a wire can START. A slot already holding a
          DECLARATION cannot take one without destroying what is written there,
          and a declaration row dispatches nothing of its own — its references
          are the rows beneath it — so neither draws one. Offering a socket that
          can only refuse is the defect this whole rail exists to avoid. */}
      {(slotted === undefined ? rowDrawsSocket(row) : !row.dispatch && rowDrawsSocket(row)) && (
        <Handle
          id={handleId(row.path)}
          type="source"
          position={Position.Right}
          className="!size-1.5 !border-zinc-300 !bg-white dark:!border-zinc-600 dark:!bg-zinc-900"
        />
      )}
    </div>
  );
}

/** Select the resource a picked reference names, to edit it in the detail panel. */
function OpenButton({ name, onOpen }: { name: string | undefined; onOpen: () => void }) {
  const label = name ? `Edit ${name}` : "Edit this resource";
  return (
    <button
      type="button"
      data-no-open
      data-tooltip={label}
      aria-label={label}
      className="nodrag nopan rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
    >
      <SlidersHorizontal className="size-2.5" />
    </button>
  );
}

/**
 * Append a row to an ordered array — the last thing a canvas of ordered lists
 * was missing, since a reader could reorder and remove what was there and had
 * nowhere to add.
 *
 * Drawn only where the engine states a valid entry with no reference in it
 * (`addEntries`), which is what it writes; a list whose entry needs a reference (a
 * step, a route) is added to through its header's `+`. A model from an engine
 * that predates `addEntries` draws it on every ordered list and writes an empty
 * entry.
 */
function AddRow({ label, onAdd }: { label: string; onAdd: () => void }) {
  return (
    <button
      type="button"
      data-no-open
      data-tooltip={`Add to ${label}`}
      className="nodrag nopan flex h-5 w-full items-center gap-1 px-2 text-[10px] text-zinc-400 hover:bg-zinc-50 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
      onClick={(e) => {
        e.stopPropagation();
        onAdd();
      }}
    >
      <Plus className="size-2.5 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** A row's own control: `nodrag`/`nopan` so the canvas does not read the press
 *  as the start of a pan. */
function RowButton({
  title,
  onClick,
  children,
  destructive,
}: {
  title: string;
  onClick: (at: ScreenPoint) => void;
  children: React.ReactNode;
  /** Set for the one action that deletes: last in the row, red on hover. */
  destructive?: boolean;
}) {
  return (
    <button
      type="button"
      data-no-open
      data-tooltip={title}
      aria-label={title}
      className={
        destructive
          ? "nodrag nopan rounded p-0.5 text-zinc-400 hover:bg-red-100 hover:text-red-600 dark:hover:bg-red-950/50 dark:hover:text-red-400"
          : "nodrag nopan rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
      }
      onClick={(e) => {
        e.stopPropagation();
        onClick(pointOf(e));
      }}
    >
      {children}
    </button>
  );
}

/**
 * A box or card drawn with slots: each line at the y the one walk gave it, so a
 * socket sits exactly where the layout put its port.
 */
function SlotBody({
  layout,
  data,
  header,
}: {
  layout: SlotLayout;
  data: GraphBoxData;
  header: React.ReactNode;
}) {
  const line = useInsertionLine();
  const lineY = line && line.holder === data.node.id ? insertionY(layout, line) : undefined;
  const lifted = useDraggedSubject();
  const isLifted = (block: SlotLayout["blocks"][number]): boolean =>
    !!lifted &&
    lifted.type !== "card" &&
    lifted.holder === data.node.id &&
    (lifted.type === "row" ? block.row?.id === lifted.row : !block.row && block.id === lifted.item);
  return (
    <div className="relative w-full" style={{ height: layout.height }} data-slot-body>
      {layout.blocks.map((block) => (
        <div
          key={`block:${block.id}`}
          className="absolute rounded-md border border-zinc-200 bg-zinc-100/70 dark:border-zinc-700 dark:bg-zinc-800/60"
          style={{ left: block.left, right: block.right, top: block.y, height: block.height }}
          data-step-block={block.id}
        />
      ))}
      {layout.lines.map((line, index) => (
        <div
          key={`${line.kind}:${index}`}
          className="absolute inset-x-0"
          style={{ top: line.y, height: line.height }}
        >
          {line.kind === "header" ? header : <SlotLineView line={line} data={data} />}
        </div>
      ))}
      {layout.blocks.map((block) => {
        const grip = !block.grip ? null : block.row ? (
          data.rowGrip?.(block.row) && <RowGrip holder={data.node.id} row={block.row.id} />
        ) : (
          data.entryGrip && <EntryGrip holder={data.node.id} item={block.id} />
        );
        return (
          grip && (
            <div
              key={`grip:${block.id}`}
              className="absolute z-10"
              style={{ left: block.left, top: block.y, height: block.height, width: GRIP_WIDTH }}
              data-grip-block={block.id}
            >
              {grip}
            </div>
          )
        );
      })}
      {layout.blocks.map(
        (block) =>
          block.item !== undefined && (
            <DropRegion
              key={`drop:${block.id}`}
              id={`entry:${data.node.id}:${block.id}`}
              region={{ type: "entry", holder: data.node.id, item: block.item }}
              style={{ top: block.y, height: block.height }}
            />
          ),
      )}
      {rowRegions(layout).map(({ row, y, height }) => (
        <DropRegion
          key={`drop:${row.id}`}
          id={`row:${data.node.id}:${row.id}`}
          region={{ type: "row", holder: data.node.id, row: row.id }}
          style={{ top: y, height }}
        />
      ))}
      {layout.blocks.filter(isLifted).map((block) => (
        <div
          key={`lifted:${block.id}`}
          className="pointer-events-none absolute z-10 rounded-md bg-white/70 dark:bg-zinc-900/70"
          style={{ left: block.left, right: block.right, top: block.y, height: block.height }}
          data-lifted
        />
      ))}
      {lineY !== undefined && (
        <div
          className="pointer-events-none absolute inset-x-1 z-10 h-0.5 -translate-y-1/2 rounded bg-indigo-500"
          style={{ top: lineY }}
          data-insertion-line
        >
          <span className="absolute -left-1 -top-[3px] size-2 rounded-full bg-indigo-500" />
          <span className="absolute -right-1 -top-[3px] size-2 rounded-full bg-indigo-500" />
        </div>
      )}
    </div>
  );
}

/** Each ordered row's region: its line and the slot beneath it. */
function rowRegions(layout: SlotLayout): { row: GraphRow; y: number; height: number }[] {
  const out: { row: GraphRow; y: number; height: number }[] = [];
  layout.lines.forEach((line, index) => {
    if (line.kind !== "row" || !isOrderedRow(line.row)) return;
    const next = layout.lines[index + 1];
    const slot = next?.kind === "slot" && next.site.row?.id === line.row.id ? next.height : 0;
    out.push({ row: line.row, y: line.y, height: line.height + slot });
  });
  return out;
}

function SlotLineView({
  line,
  data,
}: {
  line: SlotLine;
  data: GraphBoxData;
}) {
  switch (line.kind) {
    case "port":
      return <SlotPortLabel port={line.port} data={data} />;
    case "entry":
      return <EntryLine line={line} data={data} />;
    case "member":
      return (
        <div
          className="flex h-full items-center text-[10px] text-zinc-400"
          style={{ paddingLeft: line.left, paddingRight: line.right }}
        >
          <span className="truncate">{line.text}</span>
        </div>
      );
    case "append-port":
      return <AppendPort port={line.port} data={data} {...(line.member ? { member: line.member } : {})} />;
    case "picker":
      return (
        <div style={line.inside ? { paddingLeft: line.inside.left - 8, paddingRight: line.inside.right - 8 } : undefined}>
          <SlotPicker
            port={line.port}
            row={line.picker}
            data={data}
            label={line.add ? addLabel(line.port, data, line.add.member) : line.first ? portLabel(line.port, data) : ""}
            {...(line.add?.listed ? { listed: line.add.listed } : {})}
            {...(line.add ? { variant: "add" as const } : line.inside ? { inBlock: true } : {})}
          />
        </div>
      );
    case "list": {
      const { prop } = line;
      const collapsible = isCollapsible(prop);
      return (
        <ListHeader
          prop={prop}
          label={data.arrayLabels?.[prop.key] ?? slotLabel(prop.key, data.portTitles)}
          collapsible={collapsible}
          open={!collapsible || data.isOpen(prop.key)}
          count={prop.rows.filter((row) => !row.parent).length}
          onToggle={() => data.onToggleProperty(prop.key)}
          data={data}
        />
      );
    }
    case "row": {
      const { row } = line;
      return (
        <RowLine
          row={row}
          slotted={line.slotted}
          {...(line.fold
            ? { fold: { open: line.fold.open, onToggle: () => data.onToggleProperty(row.id) } }
            : {})}
          {...(line.block
            ? {
                inBlock: {
                  left: line.block.left + (line.block.grip ? GRIP_WIDTH : STEP_PAD),
                  right: line.block.right + STEP_PAD,
                },
              }
            : data.rowGrip?.(row)
              ? { grip: <RowGrip holder={data.node.id} row={row.id} /> }
              : {})}
          last={(data.rowCountByArray?.[row.array] ?? 0) - 1 === row.index}
          onSelect={data.onSelectRow}
          {...(data.onClearSlot && rowHasSlot(row) && row.dispatch && (row.dispatch.inline || row.target)
            ? { onClear: () => data.onClearSlot!(row.dispatch!.path) }
            : {})}
          {...(data.onMoveRow ? { onMove: data.onMoveRow } : {})}
          {...(data.onRemoveRow ? { onRemove: data.onRemoveRow } : {})}
          {...(data.onEditRowInputs ? { onEditInputs: data.onEditRowInputs } : {})}
        />
      );
    }
    case "sublist":
      return <SublistHeader line={line} data={data} />;
    case "slot":
      return <SlotWell site={line.site} data={data} />;
    case "branch":
      return <BranchZone line={line} data={data} />;
    case "empty-list":
      return (
        <div className="flex h-full items-start" style={{ paddingLeft: STEP_MARGIN, paddingRight: STEP_MARGIN }} data-empty-list>
          <div className="flex h-5 w-full items-center rounded border border-dashed border-zinc-300 px-1.5 text-[10px] italic text-zinc-400 dark:border-zinc-600">
            empty
          </div>
        </div>
      );
    case "append":
      return <AppendButton prop={line.prop} data={data} />;
    case "add":
      return line.prop.addsEntry && data.onAddRow ? (
        <AddRow
          label={data.arrayLabels?.[line.prop.key] ?? slotLabel(line.prop.key, data.portTitles)}
          onAdd={() => data.onAddRow!(line.prop.key)}
        />
      ) : null;
    case "hint":
      return data.listNode ? (
        <p className="h-full overflow-hidden px-2 text-[10px] leading-snug text-zinc-400" data-tooltip={data.listNode.hint}>
          {data.listNode.hint}
        </p>
      ) : null;
    case "fold":
      return (
        <button
          type="button"
          data-no-open
          disabled={!data.onToggleFold}
          data-tooltip={line.open ? "Fold the empty slots into one line" : "Show the empty slots"}
          className="nodrag nopan flex h-full w-full items-center gap-1 px-2 text-[10px] italic text-zinc-400 enabled:hover:bg-zinc-50 enabled:hover:text-zinc-700 dark:enabled:hover:bg-zinc-800 dark:enabled:hover:text-zinc-200"
          onClick={(e) => {
            e.stopPropagation();
            data.onToggleFold?.(line.key, line.open);
          }}
        >
          {line.open ? <ChevronDown className="size-2.5 shrink-0" /> : <ChevronRight className="size-2.5 shrink-0" />}
          {line.count} empty slots
        </button>
      );
    case "more":
      return (
        <button
          type="button"
          data-no-open
          data-tooltip="Open it to see everything it holds"
          className="nodrag nopan relative flex h-full w-full items-center px-2 text-[10px] text-zinc-500 hover:bg-zinc-50 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          onClick={(e) => {
            e.stopPropagation();
            data.onOpen?.();
          }}
        >
          +{line.count} more
          <Handle
            id={handleId(MORE_SOCKET)}
            type="source"
            position={Position.Right}
            isConnectable={false}
            className="!size-1.5 !border-zinc-300 !bg-white dark:!border-zinc-600 dark:!bg-zinc-900"
          />
        </button>
      );
    default:
      return null;
  }
}

/** The `+` that opens the add menu at a nested step list's append site. */
function SublistAdd({ array, data }: { array: string; data: GraphBoxData }) {
  if (!data.onAddAt || !data.appendArrays?.includes(array)) return null;
  const label = data.appendLabels?.[array] ?? "Add step";
  return (
    <button
      type="button"
      data-no-open
      data-tooltip={label}
      aria-label={label}
      className="nodrag nopan ml-auto flex h-[18px] shrink-0 items-center rounded px-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
      onClick={(e) => {
        e.stopPropagation();
        data.onAddAt!(array, pointOf(e));
      }}
    >
      <Plus className="size-2.5" />
    </button>
  );
}

/** A step list nested in a step: the list's small header, indented at its depth. */
function SublistHeader({ line, data }: { line: Extract<SlotLine, { kind: "sublist" }>; data: GraphBoxData }) {
  return (
    <div
      className="absolute inset-y-0 flex items-center gap-1 text-[10px] text-zinc-400"
      style={{ left: line.left, right: line.right }}
      data-sublist-header={line.array}
    >
      <span className="truncate">{line.label}</span>
      <SublistAdd array={line.array} data={data} />
    </div>
  );
}

/** An empty step branch: a thin labelled zone a dragged row may end in. */
function BranchZone({ line, data }: { line: Extract<SlotLine, { kind: "branch" }>; data: GraphBoxData }) {
  const ref = useDropRegion(`branch:${data.node.id}:${line.path}`, {
    type: "branch",
    holder: data.node.id,
    array: line.path,
  });
  const name = concretePathBelow(line.path, line.row.path) ?? line.path;
  return (
    <div
      ref={ref}
      className="absolute inset-y-0 flex items-center rounded-l border-y border-l border-dashed border-zinc-300 pl-2 text-[9px] italic text-zinc-400 dark:border-zinc-600"
      style={{ left: line.left, right: line.right }}
      data-branch-zone
    >
      <span className="truncate">{data.rowGrip ? `${name} — drop a step here` : name}</span>
      <SublistAdd array={line.path} data={data} />
    </div>
  );
}

/** A picked slot as a place a dragged card may end; one naming no site is none. */
function PickerDrop({
  id,
  holder,
  path,
  filled,
  centred,
  children,
}: {
  id: string;
  holder: string;
  path?: string;
  filled: boolean;
  centred?: true;
  children: React.ReactNode;
}) {
  const ref = useDropRegion(id, { type: "slot", holder, path: path ?? "", handle: path ?? "", filled });
  return (
    <div ref={path ? ref : undefined} className={centred ? "flex h-full items-center" : "h-full"}>
      {children}
    </div>
  );
}

/** What a port is called on its own line: its schema title, else its keys as written. */
function portLabel(port: GraphPort, data: GraphBoxData): string {
  return data.portTitles[port.slot] ?? slotSegments(port.slot).flatMap((step) => ("key" in step ? [step.key] : [])).join(" › ");
}

/** A rail port's own line, above its slots or its list's entries. */
function SlotPortLabel({ port, data }: { port: GraphPort; data: GraphBoxData }) {
  return (
    <div className="flex h-full items-center px-2 text-[10px]">
      <span className="truncate text-zinc-600 dark:text-zinc-300">{portLabel(port, data)}</span>
    </div>
  );
}

/** A picked slot drawn in a box: its line, its entry's select, or its list's add. */
function SlotPicker({
  port,
  row,
  label,
  data,
  variant,
  inBlock,
  listed,
}: {
  port: GraphPort;
  row: PickerLine;
  label: string;
  data: GraphBoxData;
  variant?: "entry" | "add";
  /** Its entry is removed by its block's own button. */
  inBlock?: true;
  /** What the list already holds, which its add no longer offers. */
  listed?: string[];
}) {
  const options = data.pickerOptions?.(port) ?? { candidates: [], createKinds: [] };
  const candidates = listed ? options.candidates.filter((name) => !listed.includes(name)) : options.candidates;
  const removes = !variant && !inBlock && row.role === "item";
  return (
    <PickerDrop
      id={`pick:${data.node.id}:${port.slot}:${row.path ?? row.role}`}
      holder={data.node.id}
      path={row.path}
      filled={row.role === "item" || !!row.target}
      {...(variant === "entry" ? { centred: true as const } : {})}
    >
      <PickerRow
        label={label}
        role={row.role}
        value={row.target}
        {...(variant ? { variant } : {})}
        candidates={candidates}
        {...(candidates.length === 0 && options.candidates.length > 0 ? { allListed: true as const } : {})}
        createKinds={data.onCreateRef ? options.createKinds : []}
        holdsRemove={!!port.array}
        refs={options.kindNames ?? port.refs}
        {...(data.onFindModule ? { onFindModule: data.onFindModule } : {})}
        {...(row.path && data.onPickRef ? { onPick: (target: string | null) => data.onPickRef!(row.path!, target) } : {})}
        {...(row.path && data.onCreateRef ? { onCreate: (kind: string) => data.onCreateRef!(row.path!, kind) } : {})}
        {...(removes && row.path && data.onClearSlot ? { onRemove: () => data.onClearSlot!(row.path!) } : {})}
        {...(data.onSelectRef && variant !== "entry"
          ? { onOpen: row.target ? () => data.onSelectRef!(row.target!) : null }
          : {})}
      />
    </PickerDrop>
  );
}

/** What a reference list's add control says. */
function addLabel(port: GraphPort, data: GraphBoxData, member?: string): string {
  const named = data.addLabels?.[port.slot];
  return named ?? `Add to ${portLabel(port, data)}${member ? ` · ${member}` : ""}`;
}

/** The top line of a list entry's block: its toggle, and what moves or removes it. */
function EntryLine({ line, data }: { line: Extract<SlotLine, { kind: "entry" }>; data: GraphBoxData }) {
  const move = data.onMoveEntry;
  const badge = useBlockDiagnostics(line.item);
  return (
    <div
      className="flex h-5 items-center gap-1 text-[10px]"
      style={{
        paddingLeft: line.block.left + (line.block.grip ? GRIP_WIDTH : STEP_PAD),
        paddingRight: line.block.right + STEP_PAD,
      }}
      data-no-open
    >
      {!line.picker && (
        <button
          type="button"
          data-no-open
          data-tooltip={line.open ? "Collapse" : "Expand"}
          aria-label={line.open ? "Collapse" : "Expand"}
          aria-expanded={line.open}
          className="nodrag nopan shrink-0 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
          onClick={(e) => {
            e.stopPropagation();
            data.onToggleProperty(line.key);
          }}
        >
          {line.open ? <ChevronDown className="size-2.5" /> : <ChevronRight className="size-2.5" />}
        </button>
      )}
      {!line.open && !line.picker && <span className="truncate text-zinc-700 dark:text-zinc-200">{line.held}</span>}
      {line.picker && <SlotPicker port={line.picker.port} row={line.picker.row} data={data} label="" variant="entry" />}
      <span className="ml-auto flex shrink-0 items-center gap-0.5">
        {badge && <DiagnosticBadge summary={badge} size="sm" />}
        {line.picker?.row.target && data.onSelectRef && (
          <OpenButton name={line.picker.row.target} onOpen={() => data.onSelectRef!(line.picker!.row.target!)} />
        )}
        {move && line.prev !== undefined && (
          <RowButton title="Move up" onClick={() => move(line.item, line.prev!)}>
            <ChevronsUp className="size-2.5" />
          </RowButton>
        )}
        {move && line.next !== undefined && (
          <RowButton title="Move down" onClick={() => move(line.item, line.next!)}>
            <ChevronsDown className="size-2.5" />
          </RowButton>
        )}
        {data.onRemoveEntry && (
          <>
            <span aria-hidden className="mx-0.5 h-3 w-px bg-zinc-200 dark:bg-zinc-700" />
            <RowButton title="Remove" destructive onClick={() => data.onRemoveEntry!(line.item, line.held || line.item)}>
              <Trash2 className="size-2.5" />
            </RowButton>
          </>
        )}
      </span>
    </div>
  );
}

/** The full-width button under a reference list, with the socket a wire appends
 *  from; a dragged card dropped here is appended too. */
function AppendPort({ port, data, member }: { port: GraphPort; data: GraphBoxData; member?: string }) {
  const site = port.addPath ?? "";
  const dropRef = useDropRegion(`add:${data.node.id}:${port.slot}`, {
    type: "slot",
    holder: data.node.id,
    path: site,
    handle: site,
    filled: false,
  });
  const label = addLabel(port, data, member);
  return (
    <div className="relative h-full" ref={dropRef}>
      {data.onCreateAtSlot && <AddButton label={label} onPress={(e) => data.onCreateAtSlot!(site, pointOf(e))} />}
      <Handle
        id={handleId(site)}
        type="source"
        position={Position.Right}
        isConnectable={data.connectable ?? false}
        data-tooltip={`Drag to a resource: ${label}`}
        className="!size-1.5 !border-dashed !border-zinc-400 !bg-transparent"
      />
    </div>
  );
}

/**
 * One slot, from its row's indent to the holder's right edge, where its socket
 * is: the room a card is drawn in, or a box closed inside the holder holding
 * "empty" or the reference filling it (its name over its kind, never dragged: a
 * reference cannot leave the list it is written in). A slot that takes no
 * declaration shows its emptiness as a pill's outline.
 */
function SlotWell({ site, data }: { site: SlotSite; data: GraphBoxData }) {
  const frame = { left: site.left, right: 0 };
  const inner = { left: SLOT_INSET, right: site.step?.right ?? SLOT_MARGIN };
  // In a step's block the box starts right under the row.
  const top = site.step ? 0 : CARD_GAP;
  const dropRef = useDropRegion(`slot:${data.node.id}:${site.path}`, {
    type: "slot",
    holder: data.node.id,
    path: site.path,
    handle: site.handle,
    filled: site.state !== "empty",
  });
  // A card is its own frame; the slot only takes what is dropped on it.
  if (site.state === "card") {
    return <div ref={dropRef} className="absolute inset-y-0" style={frame} data-slot="card" data-slot-site={site.path} />;
  }
  const chevron = !site.step && data.onToggleSlot && (
    <button
      type="button"
      data-no-open
      data-tooltip={site.open ? "Shrink this slot to one line" : "Show this slot"}
      aria-label={site.open ? "Shrink this slot to one line" : "Show this slot"}
      aria-expanded={site.open}
      className="nodrag nopan shrink-0 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
      onClick={(e) => {
        e.stopPropagation();
        data.onToggleSlot!(site);
      }}
    >
      {site.open ? <ChevronDown className="size-2.5" /> : <ChevronRight className="size-2.5" />}
    </button>
  );
  const socket = (
    <Handle
      id={handleId(site.handle)}
      type="source"
      position={Position.Right}
      isConnectable={data.connectable ?? false}
      className="!size-1.5 !border-zinc-300 !bg-white dark:!border-zinc-600 dark:!bg-zinc-900"
    />
  );
  const name = site.target ?? "";
  // A step or an entry is emptied or removed from its block's own line.
  const clear =
    site.state === "reference" && !site.step && data.onClearSlot ? (
      <SlotButton kind="clear" className="ml-auto" onClick={() => data.onClearSlot!(site.path)} />
    ) : null;
  if (!site.open) {
    return (
      <div
        ref={dropRef}
        className="group absolute inset-y-0"
        style={frame}
        data-slot={site.state}
        data-slot-site={site.path}
      >
        <div
          className="absolute inset-y-px flex min-w-0 items-center gap-1 rounded border border-zinc-200 px-1.5 text-[10px] dark:border-zinc-700"
          style={inner}
        >
          {chevron}
          {site.state === "reference" ? (
            <span className="truncate text-zinc-600 dark:text-zinc-300">{name}</span>
          ) : (
            <span className="italic text-zinc-400">empty</span>
          )}
          {clear}
        </div>
        {socket}
      </div>
    );
  }
  if (site.state === "reference") {
    return (
      <div
        ref={dropRef}
        className="group absolute inset-y-0"
        style={frame}
        data-slot="reference"
        data-slot-site={site.path}
      >
        <div
          className="absolute flex min-w-0 items-center gap-1 rounded-md border border-zinc-300 bg-white px-1.5 dark:border-zinc-600 dark:bg-zinc-900"
          style={{ ...inner, top, bottom: CARD_GAP }}
          data-reference
        >
          {chevron}
          <span className="flex min-w-0 flex-1 flex-col">
            <button
              type="button"
              data-no-open
              data-tooltip={`${name} — select it`}
              className="nodrag nopan max-w-full cursor-pointer self-start truncate text-left text-[10px] font-medium leading-3 text-zinc-700 hover:text-indigo-600 dark:text-zinc-200 dark:hover:text-indigo-300"
              onClick={(e) => {
                e.stopPropagation();
                data.onSelectTarget?.(site);
              }}
            >
              {name}
            </button>
            <span className="truncate text-[9px] uppercase leading-3 tracking-wide text-zinc-400">
              {site.targetKind ?? "unresolved"}
            </span>
          </span>
          {clear}
        </div>
        {socket}
      </div>
    );
  }
  return (
    <div
      ref={dropRef}
      className="group absolute inset-y-0"
      style={frame}
      data-slot="empty"
      data-slot-site={site.path}
      {...(site.acceptsInline ? { "data-well": "" } : {})}
    >
      <div
        className={`absolute flex min-w-0 items-center gap-1 border border-dashed border-zinc-300 px-1.5 text-[10px] italic text-zinc-400 dark:border-zinc-600 ${
          site.acceptsInline ? "rounded" : "rounded-full"
        }`}
        style={{ ...inner, top: site.step ? 0 : 2, bottom: site.step ? CARD_GAP : 2 }}
      >
        {chevron}
        <span className="truncate">empty</span>
        {data.onCreateAtSlot && (
          <button
            type="button"
            data-no-open
            data-tooltip="Create a resource and wire it here" aria-label="Create a resource and wire it here"
            className="nodrag nopan ml-auto rounded p-0.5 not-italic text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200"
            onClick={(e) => {
              e.stopPropagation();
              data.onCreateAtSlot!(site.path, pointOf(e));
            }}
          >
            <Plus className="size-2.5" />
          </button>
        )}
      </div>
      {socket}
    </div>
  );
}

/**
 * A declaration drawn in the slot holding it: its kind, the note "inline", and
 * its own slots. The header selects it, and is where it will be dragged out
 * from; shut, the card is its header and every edge inside it docks there.
 */
function CardBox({
  data,
  layout,
  dropRef,
}: {
  data: GraphBoxData;
  layout: SlotLayout;
  dropRef: (element: HTMLElement | null) => void;
}) {
  const node = data.node;
  const card = data.card!;
  const drag = useCardDrag(node.id, !!data.cardDrag);
  const diagState = useDiagnosticsState();
  const filePaths = useActiveFilePaths();
  const host = data.diagnosticsHost;
  const summary = host ? summarizeResource(diagState, filePaths, host.name) : null;
  const drawn = drawnBlockPaths(layout).map((path) => joinConcretePath(host?.prefix ?? "", path));
  const badge = host ? diagnosticsOfBlock(summary, host.prefix, drawn) : null;
  const header = (
    <div
      {...drag}
      className={`flex h-full cursor-pointer items-center gap-1 px-1.5 text-[10px] ${
        data.cardDrag ? "nodrag nopan touch-none" : ""
      }`}
      data-tooltip="Drag out to give it a name of its own"
      data-card-header
      data-node-header
    >
      <button
        type="button"
        data-no-open
        data-tooltip={card.open ? "Show only its header" : "Show what it holds"}
        aria-label={card.open ? "Show only its header" : "Show what it holds"}
        aria-expanded={card.open}
        className="nodrag nopan shrink-0 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
        onClick={(e) => {
          e.stopPropagation();
          card.onToggle();
        }}
      >
        {card.open ? <ChevronDown className="size-2.5" /> : <ChevronRight className="size-2.5" />}
      </button>
      <Braces className="size-2.5 shrink-0 text-zinc-400" />
      <span className="min-w-0 truncate font-medium text-zinc-700 dark:text-zinc-200">
        {node.unknownKind ? `${node.kind} (unresolved kind)` : (data.kindLabel ?? node.kind)}
      </span>
      <span className="shrink-0 rounded bg-zinc-100 px-1 text-[9px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
        inline
      </span>
      {badge && (
        <span data-no-open className="ml-auto flex shrink-0">
          <DiagnosticBadge summary={badge} size="sm" />
        </span>
      )}
      {(data.onExtract || data.onRemoveCard) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-no-open
              data-tooltip="More"
              aria-label={`More for this ${node.kind}`}
              className={`nodrag nopan mr-1 shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 dark:hover:bg-zinc-700 dark:hover:text-zinc-200 ${
                badge ? "" : "ml-auto"
              }`}
              onClick={(e) => e.stopPropagation()}
            >
              <MoreHorizontal className="size-2.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent data-no-open className="w-56" onClick={(e) => e.stopPropagation()}>
            {data.onExtract && (
              <DropdownMenuItem className="text-xs" onSelect={data.onExtract}>
                <FilePlus2 />
                Extract to a resource…
              </DropdownMenuItem>
            )}
            {data.onRemoveCard && (
              <DropdownMenuItem className="text-xs" variant="destructive" onSelect={data.onRemoveCard}>
                <Trash2 />
                Remove
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <Handle
        id={handleId(HEADER_SOCKET)}
        type="source"
        position={Position.Right}
        isConnectable={false}
        className="!size-1.5 !border-zinc-300 !bg-white dark:!border-zinc-600 dark:!bg-zinc-900"
      />
    </div>
  );
  return (
    <div
      className={`h-full w-full rounded-md border bg-white text-left shadow-sm dark:bg-zinc-900 [&_[data-handlepos=right]]:!right-[var(--socket-out)] ${
        node.unknownKind ? "border-amber-400 dark:border-amber-500" : "border-zinc-300 dark:border-zinc-600"
      } ${data.selected ? "ring-2 ring-indigo-400 ring-offset-1 dark:ring-offset-zinc-900" : ""}`}
      // Every socket in a card is drawn on the laid-out box's edge, where its edge starts.
      style={{ minHeight: CARD_HEADER_HEIGHT, "--socket-out": `${-layout.toEdge}px` } as React.CSSProperties}
      data-card={node.id}
      ref={dropRef}
    >
      <BlockDiagnostics.Provider value={{ summary, drawn, prefix: host?.prefix ?? "" }}>
        <SlotBody layout={layout} data={data} header={header} />
      </BlockDiagnostics.Provider>
    </div>
  );
}

/** A box draws its data alone, so a box React Flow merely moved, or re-rendered
 *  for another node's sake, is not drawn again. */
export const moduleGraphNodeTypes = {
  box: memo(GraphBox, (before, after) => before.data === after.data),
};
