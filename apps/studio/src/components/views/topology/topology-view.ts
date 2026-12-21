import type { ModuleGraph } from "@telorun/analyzer";
import type { ComponentType } from "react";
import type { StructuredModel } from "../../../language/structured-model";
import type { CanvasViewport, ModuleViewData, ParsedResource, Selection } from "../../../model";
import type { DetailSection } from "../../detail-fields";
import type { RefResolver } from "../../resource-schema-form/ref-candidates";
import type { ResolvedResourceOption, TypeKindOption } from "../../resource-schema-form/types";
import type { RefWrite } from "./ref-write";

/**
 * The contract a canvas is handed — the module graph on the topology tab, and
 * the kind-declared body editors (Routes, Steps, Entries, Fields) the detail
 * panel renders for whatever is selected.
 *
 * **There is no navigation in it.** A canvas used to be resolved per FOCUS, so
 * selecting a route re-rooted the whole surface onto that route's own editor and
 * the graph vanished. Selecting a thing is a request to SEE it, which the panel
 * answers beside the canvas — so a focus path, a containment tree and a
 * "can I focus this" predicate are all gone, and with them the only way the
 * canvas could be replaced by something the reader did not ask for.
 *
 * `state` / `onStateChange` are an opaque bag the host persists per view id and
 * never reads.
 */
export interface TopologyViewProps {
  /** The module graph the canvas draws — see `ViewProps.moduleGraph`. */
  moduleGraph: ModuleGraph | null;
  /** Whether that module's files can be edited here — see `ViewProps`. */
  isEditableModule: (moduleName: string) => boolean;

  viewData: ModuleViewData;
  /** The module's kinds and contracts — see `ViewProps.structuredModel`. */
  structuredModel: StructuredModel | null;
  /** Ref-candidate resolver — the narrow slice the schema form needs. */
  refResolver: RefResolver | null;

  /** The resource whose canvas this is. */
  resource: ParsedResource;
  /** `resource`'s kind schema. */
  schema: Record<string, unknown>;
  /** Every resource in the module, for pickers. */
  resolvedResources: ResolvedResourceOption[];
  /** Imported `Telo.Type` kinds offered for inline type fields. */
  typeKinds: TypeKindOption[];

  /** Opaque per-view state, persisted by the host under this view's id. */
  state: unknown;
  onStateChange: (next: unknown) => void;

  /** Pan/zoom, keyed by whatever further key the view needs (its expansion
   *  signature, say). */
  viewportFor: (key: string) => CanvasViewport | null;
  onViewportChange: (key: string, viewport: CanvasViewport) => void;

  selectedResource: { kind: string; name: string } | null;
  selection: Selection | null;

  onSelectResource: (kind: string, name: string) => void;
  onSelect: (selection: Selection) => void;
  /** Writes a resource's fields. `place` moves the sequence item the write
   *  appended at its pointer to `toIndex`, in the same mutation: a field diff
   *  inserts only by rewriting every item after the insertion. */
  onUpdateResource: (
    kind: string,
    name: string,
    fields: Record<string, unknown>,
    place?: { pointer: string; toIndex: number },
  ) => void | Promise<unknown>;
  /** Creates a resource of `createKind` and writes `buildFields(newName)` back
   *  to `target` in one workspace mutation — what a ref slot offers when its
   *  kind has no instance yet. Required: a picker offers its create entries from
   *  the structured model alone, so a host without a handler would let the marker value
   *  reach the manifest. */
  onCreateAndLink: (
    target: { kind: string; name: string },
    createKind: string,
    buildFields: (newName: string) => Record<string, unknown>,
  ) => void;
  onDeleteResource?: (kind: string, name: string) => void;
  /** Node ids of resources just deleted, not to be drawn while the model catches up. */
  justDeleted?: ReadonlySet<string>;
  onWriteRef?: (writes: RefWrite[]) => void | Promise<unknown>;
  /** Reorders one item of a sequence field on a resource. Optional for the same
   *  reason `onWriteRef` is: it is an operation only some views can perform, not
   *  a fact every view is owed. */
  onMoveField?: (
    target: { kind: string; name: string },
    pointer: string,
    toIndex: number,
  ) => void;
  /** Moves one item of a sequence field into a different sequence — a step
   *  dragged between branches. Optional with `onMoveField`. */
  onRelocateField?: (
    target: { kind: string; name: string },
    pointer: string,
    toPointer: string,
    toIndex: number,
  ) => void | Promise<unknown>;
  /** Removes one item of a sequence field. Optional with `onMoveField`; `label`
   *  names what went, for the notice that offers its undo. */
  onRemoveField?: (target: { kind: string; name: string }, pointer: string, label?: string) => void;
  /** Moves the resource declared INLINE at `pointer` into its own document under
   *  `name`, leaving a reference behind. Its own operation, not a field write —
   *  it adds a document and rewrites a slot in ONE mutation, and a half-applied
   *  one is either a resource declared twice or a slot pointing at nothing.
   *  `fill`, when given, is a site the new name is also written to, in that
   *  same mutation. */
  onExtractInline?: (
    host: { kind: string; name: string },
    pointer: string,
    name: string,
    fill?: RefWrite,
  ) => void | Promise<unknown>;
  /** The inverse: folds the resource referenced at `pointer` back into that
   *  slot and removes its document. Absent on a canvas that cannot write it. */
  onInlineReference?: (
    host: { kind: string; name: string },
    pointer: string,
    /** Asked from the canvas: nothing is selected or opened by the move. */
    options?: { keepSelection?: boolean },
  ) => void | Promise<unknown>;
  onCreateResource?: () => void;
  /** Opens the add-import dialog, from the empty canvas. Absent with `onCreateResource`. */
  onRequestAddImport?: () => void;
  /** Opens the add-import dialog searching for `query` — what a slot with nothing to fill it offers. */
  onFindModule?: (query: string) => void;
  onBackgroundClick: () => void;
  /** Whether the engine's model was read from the documents the editor holds;
   *  absent where there is no engine to wait for. */
  modelIsCurrent?: () => boolean;
  /** False where the root's boot sequence cannot be written from this canvas —
   *  a template body whose kind starts nothing. Defaults to true. */
  bootWritable?: boolean;
  /** Draw the module root as the node of its list (Targets, on an Application).
   *  Only the module's own canvas asks: a Library and a template body do not
   *  draw it yet. Defaults to false. */
  drawsModuleRoot?: boolean;
  /** Opens a templated kind's body as a canvas of its own, by kind id. Absent
   *  where the host offers no drill-in. */
  onOpenTemplate?: (kindId: string) => void;
  /** Suppresses a view's own resource header where the host already renders one
   *  (the detail panel). The view still draws its add action, under
   *  `sectionTitle` when given. */
  hideHeader?: boolean;
  /** The heading the host draws the view's field under, which the view's
   *  add action sits beside and its empty state names. */
  sectionTitle?: string;
  /** Fields of the resource drawn by another editor beside this one, which the
   *  ordinary form leaves out. */
  excludeFields?: readonly string[];
  /** How the ordinary form groups its fields under headings. */
  sections?: readonly DetailSection[];
}

/**
 * What a descriptor's `supports` is asked about — always the node the focus path
 * designates, never a second navigation axis.
 *
 * The focus resolving the view is what makes the kind-declared canvases (Routes,
 * Steps) reachable at depth: descending onto a `Run.Sequence` offers ITS view
 * with the breadcrumb still above it, instead of leaving the topology session to
 * re-root the canvas somewhere else.
 */
export interface TopologyViewContext {
  /** The focused resource's kind, or null when its definition is unresolved. */
  kind: { fullKind: string; role?: string; topology?: string } | null;
  /**
   * The focused kind carries a step body — it declares a field annotated
   * `x-telo-topology-role: steps`.
   *
   * A derived FACT rather than the schema itself, so `supports` stays a cheap
   * predicate over plain data and no descriptor learns to walk a schema. It is
   * on the context rather than read off `kind.topology` because a step body is a
   * shared manifest fragment now: ANY kind may carry one (`Sql.Transaction`, a
   * durable workflow), while `topology: Sequence` is a per-kind opt-in that only
   * the kinds written before the fragment existed declare.
   */
  hasSteps: boolean;
  /**
   * The focused kind carries an ORDERED attachment list — a field annotated
   * `x-telo-topology-role: entries`.
   *
   * Beside {@link hasSteps} rather than folded into it: both are ordered arrays
   * the containment views would otherwise draw as unordered nodes, but a step
   * has a grammar (a closed set of control-flow variants) and an entry has only
   * whatever the kind declared its items to be, so they are read by different
   * models and rendered by different views.
   */
  hasEntries: boolean;
  /** True at the tree root — the synthesized module root. */
  isModuleRoot: boolean;
}

/**
 * One topology view. Views are separate components, never modes of one: a mode
 * flag makes the seventh view an edit to a shared union, and every view's
 * peculiarities accumulate in one file.
 *
 * `supports` is also what replaced the kind-topology `if` chain the canvas
 * picker used to be. That chain was already "candidate set → pick one" with a
 * candidate set of size one; making it a filter means there is ONE dispatcher
 * rather than a kind-declared canvas beside a user-chosen view with nothing to
 * say which wins.
 */
export interface TopologyViewDescriptor {
  /** Stable — keys the remembered choice, the per-view state bag and the
   *  viewport. Never derive it from the label. */
  id: string;
  label: string;
  /** One-line explanation, shown on the view picker. */
  description: string;
  Component: ComponentType<TopologyViewProps>;
  supports: (ctx: TopologyViewContext) => boolean;
  /**
   * Which of the focused kind's own properties this view RENDERS.
   *
   * The detail panel draws these as a section of the view and every other field
   * in the ordinary resource form, so this is what keeps one field from being
   * edited in two places — and from being editable in neither.
   *
   * Declared by the view because the view is what knows. Absent means "renders
   * none of them by name".
   */
  consumes?: (schema: Record<string, unknown>) => readonly string[];
}

/**
 * The navigation + persistence state the host owns on behalf of whichever view
 * is active. Bundled into one prop because it is one concern — where the user is
 * and what they picked — and because spreading eight fields across `ViewProps`
 * would put topology detail in front of every other view in the editor.
 *
 * The view choice lives in settings rather than per module: a preference is an
 * answer to "which of these views do I want", and answering it once per module
 * is a chore, not a feature. Focus path and per-view state are per module and
 * in-memory, matching `viewportByModule` — they describe where you were, which
 * is worth keeping across a tab switch and not worth restoring across a reload
 * of a workspace that may have changed underneath it.
 */
export interface TopologyHostState {
  /** Retained so the host can clear a pending request; the canvas no longer
   *  navigates, so nothing else reads it. */
  focusPath: string[];
  onFocusPath: (path: string[]) => void;
  /**
   * A resource another tab asked to show, still unhandled.
   *
   * It is a request to LOOK at that resource, which the host turns into a
   * selection — the graph draws every resource, so there is nowhere to navigate
   * to. Cleared on the next pass, or it re-fires and drags the reader back here
   * after they have moved on.
   */
  focusRequest: string | null;
  /** Remembered view per candidate-set key — see `viewChoiceKey`. */
  viewIdByChoiceKey: Record<string, string>;
  onPickView: (choiceKey: string, viewId: string) => void;
  /** Opaque per-view state, keyed by view id. */
  viewState: Record<string, unknown>;
  onViewState: (viewId: string, next: unknown) => void;
  viewportFor: (key: string) => CanvasViewport | null;
  onViewportChange: (key: string, viewport: CanvasViewport) => void;
}
