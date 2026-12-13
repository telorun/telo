import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTaggedSentinel } from "@telorun/templating";
import type { ModuleGraph } from "@telorun/analyzer";
import type { StructuredModel } from "../language/structured-model";
import type { ModuleDocument, ModuleViewData, Selection } from "../model";
import { summarizeResource } from "../diagnostics-aggregate";
import { isRecord } from "../lib/utils";
import { resolveRef } from "../schema-utils";
import { fieldPointer, parsePointer, readPointer, writePointer } from "../lib/json-pointer";
import { useSeededFields } from "./use-seeded-fields";
import { declaredNames } from "../resource-naming";
import {
  celEvalModeAtPointer,
  getCelEvalMode,
  isInStepBody,
  type CelEvalMode,
} from "./resource-schema-form/cel-utils";
import { DiagnosticBadge } from "./diagnostics/DiagnosticBadge";
import { useActiveFilePaths, useDiagnosticsState } from "./diagnostics/DiagnosticsContext";
import { APPLICATION_KIND_ID, isModuleRootKind, moduleRootFormSchema } from "../application-adapter";
import { ModuleRootTargetsSummary } from "./ModuleRootDetailBody";
import type { RefResolver } from "./resource-schema-form/ref-candidates";
import { moduleDeclarationOptions } from "./resource-schema-form/module-declarations";
import {
  fieldDiagnosticsUnder,
  type FieldDiagnostic,
} from "./resource-schema-form/field-diagnostics";
import type { ResolvedResourceOption, TypeKindOption } from "./ResourceSchemaForm";
import { ResourceSchemaForm } from "./ResourceSchemaForm";
import {
  findPendingRefCreate,
  inlineResourceKind,
  refValueText,
  resolvePendingRefCreate,
} from "./resource-schema-form/ref-candidates";
import type { ViewProps } from "./views/types";
import { PickCanvas } from "./views/pick-canvas";
import { DetailYamlPane } from "./DetailYamlPane";
import { EditInYamlContext } from "./resource-schema-form/unsupported-field";
import { canDeleteSelection } from "./resource-delete";
import { resourceFieldsAt, selectionSchema } from "./selection-schema";
import { selectionTitle, type SelectionHeading } from "./selection-title";
import { detailLayout, drawsWholeList, type DetailLayout } from "./detail-fields";
import { ExtractInlineDialog } from "./ExtractInlineDialog";
import { RenameResourceDialog } from "./RenameResourceDialog";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import { FileOutput, Pencil, Sparkles, Trash2, X } from "lucide-react";
import { askAboutResourcePrompt, useAgentCompose } from "../agent";

type DetailMode = "form" | "yaml";

interface DetailPanelProps {
  /** Dismisses the panel. Where given, the panel covers the editor at phone
   *  width instead of sharing a row with it. */
  onClose?: () => void;
  /** Deletes the selected resource from its module. Absent where deleting is
   *  not possible (a read-only module). */
  onDelete?: () => void;
  /** Renames the selected resource through the language engine; answers the
   *  reason it was refused, null once done. Absent where no engine serves the
   *  module or it cannot be edited. */
  onRename?: (newName: string) => Promise<string | null>;
  selectedResource: { kind: string; name: string } | null;
  selection: Selection | null;
  /** True while the module cannot be edited (remote, or the agent holds it).
   *  The YAML pane is a write surface like the form, so it honours this. */
  readOnly: boolean;
  /** Commits a whole-file edit — what the YAML pane's splice produces. */
  onSourceEdit: (filePath: string, moduleDoc: ModuleDocument) => void;
  /** Moves the resource declared inline at `pointer` into its own document
   *  named `name`, leaving a reference to it behind. */
  onExtractInline: (
    host: { kind: string; name: string },
    pointer: string,
    name: string,
  ) => void;
  /** The inverse: folds the resource the slot at `pointer` references back into
   *  that slot and removes its document. Refused — with its reason — when
   *  anything else still names it, which only the host can answer. */
  onInlineReference: (host: { kind: string; name: string }, pointer: string) => void;
  /**
   * The resource the canvas beside this panel is already drawing, when one is.
   *
   * The panel's job is the SELECTION — a property from the rail, a step from
   * the canvas. With nothing selected it peeks at the resource instead, which
   * is worth having while the peek is at something else (a leaf clicked from a
   * list, a mount clicked under its server) and is pure duplication once the
   * peek and the canvas are the same resource: drilling in selects what it
   * focuses, so the panel drew the boot list a second time beside the boot
   * list, and the whole field form beside the form view.
   *
   * Told rather than derived, because only the host knows what it rendered —
   * whether a canvas resolved at all, and for which node.
   */
  canvasResource: { kind: string; name: string } | null;
  viewData: ModuleViewData | null;
  /** Narrows `x-telo-ref` candidates by kind satisfaction (abstract refs). */
  registry: RefResolver | null;
  /** What the canvas reads of the module, so a step form types its inputs the same. */
  structuredModel?: StructuredModel | null;
  moduleGraph?: ModuleGraph | null;
  /** The module kind's own schema, which answers where its document evaluates CEL. */
  moduleSchema?: Record<string, unknown>;
  onUpdateResource: (kind: string, name: string, fields: Record<string, unknown>) => void;
  onSelectResource: (kind: string, name: string) => void;
  onSelect: (selection: Selection) => void;
  /** Creates a resource of `createKind` and, in the SAME workspace mutation,
   *  writes `buildFields(newName)` back to `target`. One operation because two
   *  would race: the create re-renders this panel, which re-derives its
   *  selection context and resets the pending edit, and the second persist would
   *  read a workspace snapshot taken before the first. */
  onCreateAndLink: (
    target: { kind: string; name: string },
    createKind: string,
    buildFields: (newName: string) => Record<string, unknown>,
  ) => void;
  /** Reorder / move / remove an item of a list field in place — what a body's
   *  rows (mounts, steps) edit through. Absent where the module is read-only. */
  onMoveField?: ViewProps["onMoveField"];
  onRelocateField?: ViewProps["onRelocateField"];
  onRemoveField?: ViewProps["onRemoveField"];
}

function sanitizeFields(values: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null || value === "") continue;
    next[key] = value;
  }
  return next;
}

/**
 * The object a pointer-scoped form edits, or null when there is nothing to edit.
 *
 * An ABSENT target yields an empty object: a step's `inputs:` does not exist
 * until something is put in it, so refusing one is refusing to author it at all.
 * A target that EXISTS and is not an object yields null — a form rendered over
 * it would misrepresent it, and committing would write over something it never
 * read.
 *
 * One function because it is one rule, and it is asked twice — once to decide
 * what the form renders, once to decide what a commit writes. Stated separately
 * they drifted immediately: the commit half was taught to create an absent
 * target while the render half still bailed, so the form it was meant to open
 * silently fell back to the whole resource's.
 */
const SCALAR_TYPES = new Set(["string", "number", "integer", "boolean", "array"]);

/**
 * A selection whose pointer names a list or a scalar, as a form over its holder
 * with that property its one control; null when the pointer names an object.
 */
export function propertyAt(
  fields: Record<string, unknown>,
  selection: Pick<Selection, "pointer" | "schema" | "document">,
): { pointer: string; schema: Record<string, unknown>; values: Record<string, unknown> } | null {
  const path = parsePointer(selection.pointer);
  const key = path.at(-1);
  if (typeof key !== "string") return null;
  const value = readPointer(fields, selection.pointer);
  const declared = resolveRef(selection.schema, selection.document ?? selection.schema);
  const declaresScalar =
    isRecord(declared) &&
    ((typeof declared.type === "string" && SCALAR_TYPES.has(declared.type)) || Array.isArray(declared.enum));
  // A tagged value (`!cel`, `!interpolate`) is one leaf, drawn by its field's tag editor.
  if ((isRecord(value) && !isTaggedSentinel(value)) || (value === undefined && !declaresScalar)) return null;
  const pointer = selection.pointer.slice(0, selection.pointer.lastIndexOf("/"));
  if (!pointerTarget(fields, pointer)) return null;
  return {
    pointer,
    schema: { type: "object", properties: { [key]: selection.schema } },
    values: value === undefined ? {} : { [key]: value },
  };
}

export function pointerTarget(
  fields: Record<string, unknown>,
  pointer: string,
): Record<string, unknown> | null {
  const target = readPointer(fields, pointer);
  if (target === undefined) return {};
  return isRecord(target) ? target : null;
}

/** The header's title; the resource it sits in, where there is one, is the way
 *  back to that resource's whole form. */
function SelectionHeadingView({
  heading,
  onBack,
}: {
  heading: SelectionHeading;
  onBack: () => void;
}) {
  const text = (
    <span className="truncate text-xs font-semibold text-zinc-800 dark:text-zinc-200">
      {heading.text}
    </span>
  );
  if (!heading.resource) return text;
  return (
    <span className="flex min-w-0 items-center gap-1 text-xs font-semibold">
      <button
        type="button"
        onClick={onBack}
        data-tooltip={`Back to ${heading.resource}`}
        className="shrink-0 truncate rounded text-zinc-500 underline decoration-dotted underline-offset-2 hover:text-amber-700 dark:text-zinc-400 dark:hover:text-amber-300"
      >
        {heading.resource}
      </button>
      {heading.text && (
        <>
          <span aria-hidden className="text-zinc-400">
            ›
          </span>
          {text}
        </>
      )}
    </span>
  );
}

export function DetailPanel({
  selectedResource,
  selection,
  canvasResource,
  viewData,
  registry,
  structuredModel,
  moduleGraph,
  moduleSchema,
  readOnly,
  onSourceEdit,
  onExtractInline,
  onInlineReference,
  onUpdateResource,
  onSelectResource,
  onSelect,
  onCreateAndLink,
  onClose,
  onDelete,
  onRename,
  onMoveField,
  onRelocateField,
  onRemoveField,
}: DetailPanelProps) {
  // Sticky across selections and resources: the choice is about how the user
  // wants to work, not about what is selected, so re-deriving it per selection
  // would put them back in the form on every click.
  const [mode, setMode] = useState<DetailMode>("form");
  const editInYaml = useCallback(() => setMode("yaml"), []);
  const wantsYaml = selection?.yaml === true;
  useEffect(() => {
    if (wantsYaml) setMode("yaml");
  }, [wantsYaml, selection]);
  /** The inline resource whose extraction is being named — its kind, and the
   *  pointer it is written at — or null. Addressed by pointer rather than by
   *  the open selection, because the move is now offered from the SLOT as well
   *  as from inside the declaration, and those are different pointers. */
  const [extracting, setExtracting] = useState<{ kind: string; pointer: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const resource = useMemo(() => {
    if (!selectedResource || !viewData) return null;
    return (
      viewData.manifest.resources.find(
        (r) => r.kind === selectedResource.kind && r.name === selectedResource.name,
      ) ?? null
    );
  }, [selectedResource, viewData]);

  const resolvedResources: ResolvedResourceOption[] = useMemo(
    () => [
      ...(viewData?.manifest.resources ?? []).map((r) => ({
        kind: r.kind,
        name: r.name,
        capability: viewData?.kinds.get(r.kind)?.capability || undefined,
        config: r.fields,
      })),
      ...(viewData ? moduleDeclarationOptions(viewData.manifest) : []),
    ],
    [viewData],
  );

  const extractTaken = useMemo(
    () => [
      ...new Set([
        ...(viewData ? declaredNames(viewData.manifest) : []),
        ...resolvedResources.map((r) => r.name),
      ]),
    ],
    [viewData, resolvedResources],
  );

  // Imported `Telo.Type` kinds — the type systems available to instantiate
  // inline (JSON Schema, Cue, …). Sourced from the module's available kinds, so
  // only what the manifest actually imports is offered.
  const typeKinds: TypeKindOption[] = useMemo(
    () =>
      [...(viewData?.kinds.values() ?? [])]
        .filter((k) => k.capability === "Telo.Type")
        .map((k) => ({ kind: k.fullKind, schema: k.schema })),
    [viewData],
  );

  /** A selection the user made IN this resource — a rail property, a step, a
   *  binding entry. Distinct from a bare `selectedResource`, which is only
   *  "this is the resource in hand". */
  const hasSelection =
    !!resource &&
    !!selection &&
    selection.resource.kind === resource.kind &&
    selection.resource.name === resource.name;

  /** The canvas beside this panel is already drawing this very resource. */
  const echoesCanvas =
    !!resource &&
    !!canvasResource &&
    canvasResource.kind === resource.kind &&
    canvasResource.name === resource.name;

  const selectionContext = useMemo(() => {
    if (!resource) return null;

    // The module root (Telo.Application / Telo.Library) has no pointer-scoped
    // selection of its own. Synthesize a context rooted at the whole fields
    // object so it flows through the same schema form + debounced-commit
    // pipeline as any other resource. The form schema exposes only
    // variables/secrets; the remaining fields (metadata/targets/ports) pass
    // through untouched. A pointer-bearing selection (e.g. editing a target
    // step's `inputs`) takes the selection path below instead.
    //
    // Not while the canvas is the root's own: the module bar lists exactly
    // these bindings and opens each as an entry, so the synthesized form is a
    // second way into the same fields — and the targets summary above it a
    // second rendering of the boot list already filling the canvas.
    if (isModuleRootKind(resource.kind) && !selection?.pointer && !echoesCanvas) {
      return {
        resource: { kind: resource.kind, name: resource.name },
        pointer: "",
        schema: moduleRootFormSchema(resource.kind === APPLICATION_KIND_ID),
        document: undefined as Record<string, unknown> | undefined,
        values: resource.fields,
        inlineKind: undefined as string | undefined,
        focus: undefined as string | undefined,
      };
    }

    if (!selection) return null;
    if (
      selection.resource.kind !== resource.kind ||
      selection.resource.name !== resource.name
    ) {
      return null;
    }

    // A list or scalar is edited as the one property of its holder that it is: the form
    // edits objects, and the list's own control is reorder, add and remove.
    const list = propertyAt(resource.fields, selection);
    if (list) {
      return {
        ...selection,
        ...list,
        document: selection.document,
        focus: selection.pointer,
        inlineKind: undefined as string | undefined,
      };
    }

    const values = pointerTarget(resource.fields, selection.pointer);
    if (!values) return null;

    // A pointer landing on a resource declared INLINE is a pointer at a
    // resource, not at a slot: it is authored against its own kind's schema,
    // not against the schema of the field holding it. Resolved here rather
    // than by whoever built the selection so every route in — a slot's chip
    // today, the canvas once it draws inline children — agrees, and so the
    // schema is the kind's current one rather than one captured at click time.
    const inlineKind = inlineResourceKind(values);
    const inlineSchema = inlineKind ? viewData?.kinds.get(inlineKind)?.schema : undefined;
    if (inlineSchema) {
      return { ...selection, schema: inlineSchema, document: undefined, values, inlineKind, focus: undefined };
    }

    return {
      ...selection,
      ...selectionSchema(selection, resource.fields, values, viewData?.schemas),
      values,
      inlineKind: undefined as string | undefined,
      focus: undefined as string | undefined,
    };
  }, [resource, selection, echoesCanvas, viewData]);

  const rootCelEval: CelEvalMode | null = useMemo(() => {
    if (!resource || !viewData) return null;
    // A selection may pin its own CEL mode (an edge's `inputs` form runs at
    // runtime).
    if (selection?.celEval) return selection.celEval;

    // The module root's kind carries only the fields the bar edits; the
    // module kind's own schema is what the analyzer reads the document by.
    if (isModuleRootKind(resource.kind)) {
      return moduleSchema ? celEvalModeAtPointer(moduleSchema, selectionContext?.pointer ?? "") : null;
    }

    // A resource declared inline is authored against its OWN kind, and the
    // analyzer's eval walk stops at that boundary too — the expressions inside
    // it belong to the nested kind, so the host's regions do not reach them.
    const inlineKind = selectionContext?.inlineKind;
    if (inlineKind) {
      return getCelEvalMode(viewData.kinds.get(inlineKind)?.schema ?? {}, null);
    }

    // What the form would have inherited had it started at the resource root
    // rather than at the selection — an ancestor's region does not appear in a
    // pointer-scoped subtree.
    const atPointer = celEvalModeAtPointer(
      viewData.kinds.get(resource.kind)?.schema,
      selectionContext?.pointer ?? "",
    );
    if (atPointer) return atPointer;
    if (isInStepBody(viewData.kinds.get(resource.kind)?.schema, selectionContext?.pointer ?? "")) {
      return null;
    }

    // Otherwise Providers evaluate at compile time, others not at all.
    const capability = viewData.kinds.get(resource.kind)?.capability;
    return capability === "Telo.Provider" ? "compile" : null;
  }, [resource, viewData, selection, selectionContext, moduleSchema]);

  const [hasFormErrors, setHasFormErrors] = useState(false);
  const scopeKey = selectionContext
    ? `${selectionContext.resource.kind}/${selectionContext.resource.name}#${selectionContext.focus ?? selectionContext.pointer}`
    : null;
  const form = useSeededFields({
    scope: scopeKey,
    host: selectionContext?.values,
    comparable: sanitizeFields,
    onSeed: useCallback(() => setHasFormErrors(false), []),
  });
  const pointerFields = form.fields;

  // Refs mirroring state/props that the flush effect's cleanup needs at the
  // moment it fires. The cleanup captures the OLD selectionContext + resource
  // via closure (so it commits to the right pointer when the user navigates),
  // but must read the LATEST pointerFields, hasFormErrors, and onUpdateResource
  // — those have all advanced past the closure by the time cleanup runs.
  // Assigned during render rather than via useEffect: these refs never feed
  // back into render output, only into imperative cleanup code, so paying for
  // three scheduled effects per render would be pure overhead.
  // `handlePointerChange` is memoized on the host callback alone, so the current
  // resource / context reach it through refs rather than by re-creating it on
  // every render (which would remount the form's controls mid-edit).
  const resourceRef = useRef(resource);
  const selectionContextRef = useRef(selectionContext);
  resourceRef.current = resource;
  selectionContextRef.current = selectionContext;
  const hasFormErrorsRef = useRef(hasFormErrors);
  const onUpdateResourceRef = useRef(onUpdateResource);
  hasFormErrorsRef.current = hasFormErrors;
  onUpdateResourceRef.current = onUpdateResource;

  const viewDataRef = useRef(viewData);
  viewDataRef.current = viewData;

  const editForm = form.edit;
  const handlePointerChange = useCallback(
    (next: Record<string, unknown>) => {
      // A ref slot pointed at a kind with no instance yet reports a marker
      // instead of a value (see `pendingRefCreate`). Finding it here — in the
      // complete next values, which the form has already assembled — is what
      // lets the reference be placed without threading a concrete path through
      // every field component, and what keeps create-and-link atomic.
      const pending = findPendingRefCreate(next);
      const res = resourceRef.current;
      const ctx = selectionContextRef.current;
      if (pending && res && ctx) {
        onCreateAndLink(
          { kind: res.kind, name: res.name },
          pending.kind,
          (newName) =>
            commitValues(
              res,
              ctx,
              resolvePendingRefCreate(next, pending.path, pending.kind, newName) as Record<
                string,
                unknown
              >,
            ),
        );
        return;
      }
      editForm(next);
    },
    [onCreateAndLink, editForm],
  );

  /** The resource's next fields for a pointer-scoped edit — the whole of what
   *  a commit writes, split out so create-and-link can hand the same result to
   *  the host without performing the write itself. */
  function commitValues(
    res: NonNullable<typeof resource>,
    ctx: NonNullable<typeof selectionContext>,
    values: Record<string, unknown>,
  ): Record<string, unknown> {
    const existing = pointerTarget(res.fields, ctx.pointer);
    if (!existing) return res.fields;

    const editableKeys = new Set(
      Object.keys((ctx.schema.properties as Record<string, unknown>) ?? {}),
    );
    const preserved = Object.fromEntries(
      Object.entries(existing).filter(([k]) => !editableKeys.has(k)),
    );
    const updated = { ...preserved, ...sanitizeFields(values) };
    return writePointer(res.fields, ctx.pointer, updated) as Record<string, unknown>;
  }

  function commitFields(
    res: NonNullable<typeof resource>,
    ctx: NonNullable<typeof selectionContext>,
    values: Record<string, unknown>,
  ) {
    const next = commitValues(res, ctx, values);
    if (next === res.fields) return form.discard();
    form.wrote(values);
    onUpdateResourceRef.current(res.kind, res.name, next);
  }

  // Debounced commit. Replaces the previous blur-only commit, which dropped
  // structural edits whose triggering control (a remove button) unmounted
  // before the browser could fire blur — e.g. clicking "×" on a JSON-schema
  // property added the property to local state but never wrote the deletion
  // back to the manifest.
  useEffect(() => {
    if (!form.dirty() || hasFormErrors || !selectionContext || !resource) return;
    const handle = setTimeout(() => commitFields(resource, selectionContext, pointerFields), 250);
    return () => clearTimeout(handle);
    // commitFields reads its inputs explicitly; the deps below are exactly
    // what determines whether/when to schedule.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pointerFields, hasFormErrors, selectionContext, resource]);

  // Flush pending edit when the scope changes, or on unmount. Without this,
  // navigating away within the 250ms debounce window would clear the pending
  // timer and reset the form's copy, silently dropping the user's last edit. It goes
  // to the pointer the user was editing, over that resource's latest fields.
  useEffect(() => {
    const sc = selectionContext;
    const res = resource;
    return () => {
      const pending = form.latest(scopeKey);
      if (!form.dirty() || !pending || !sc || !res || hasFormErrorsRef.current) return;
      const latest =
        viewDataRef.current?.manifest.resources.find(
          (r) => r.kind === res.kind && r.name === res.name,
        ) ?? res;
      commitFields(latest, sc, pending);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  // Hooks must run unconditionally — keep them above the early return below.
  const diagState = useDiagnosticsState();
  const filePaths = useActiveFilePaths();
  const agentCompose = useAgentCompose();

  if (!resource) return null;

  // Nothing selected, and the canvas is already this resource: there is no
  // detail to show that is not on screen a foot to the left. Rendering NOTHING
  // rather than a header over a hint — the canvas view carries its own heading
  // and the breadcrumb says where you are, so an empty panel would cost the
  // canvas a third of the width to repeat both.
  //
  // The YAML pane is the exception, and for the rule's own reason: source is
  // not something the canvas draws, so showing it is not duplication. Hiding it
  // here would also make the pane unreachable on the most common route to a
  // resource — focusing it on the canvas.
  if (echoesCanvas && !hasSelection && mode !== "yaml") return null;
  // A whole list the canvas draws has nothing to show here either.
  if (
    selectionContext &&
    mode !== "yaml" &&
    drawsWholeList(selectionContext.schema, selectionContext.document, pointerFields)
  ) {
    return null;
  }

  const resourceKind = viewData?.kinds.get(resource.kind);
  const resourceSchema = resourceKind?.schema;
  const resourceTopology = resourceKind?.topology;
  const detailSummary = summarizeResource(diagState, filePaths, resource.name);
  const heading = selectionTitle(
    resource,
    selectionContext?.focus ?? selectionContext?.pointer ?? "",
    resourceSchema,
  );
  const resourceFile = resource.sourceFile ?? viewData?.manifest.filePath;

  // Diagnostics for the form currently shown — each analyzer path is relative
  // to the resource root, so strip the form's pointer-scope prefix and keep the
  // remainder for per-field matching. Plain const (not memoized): hooks can't
  // run past the early return above, and the diagnostic set is small.
  const formDiagnostics: FieldDiagnostic[] = selectionContext
    ? fieldDiagnosticsUnder(detailSummary?.diagnostics ?? [], selectionContext.pointer)
    : [];

  const capabilityOf = (kind: string) => viewData?.kinds.get(kind)?.capability;
  /** What a call's value names: a declaration's own kind, or the referenced resource's. */
  const calleeCapability = (value: unknown) => {
    const inline = inlineResourceKind(value);
    if (inline) return capabilityOf(inline);
    const name = refValueText(value);
    if (!name) return undefined;
    const named = resolvedResources.find((r) => r.name === name);
    return (named ?? registry?.importedInstances?.().find((r) => r.name === name))?.capability;
  };
  const selectionPath = selectionContext ? parsePointer(selectionContext.pointer) : [];
  const isEntry =
    !!selectionContext &&
    !selectionContext.inlineKind &&
    !selectionContext.focus &&
    typeof selectionPath.at(-1) === "number";
  // The canvas draws references and lists, so a form of an entry or a declaration
  // leaves them out and groups what is left; whatever the canvas does not draw stays.
  const layout: DetailLayout | undefined =
    selectionContext && (isEntry || selectionContext.inlineKind)
      ? detailLayout({
          schema: selectionContext.schema,
          document: selectionContext.document,
          values: pointerFields,
          scope: selectionContext.inlineKind ? "resource" : "entry",
          entryWord: heading.text.replace(/\s+\d+$/, "") || undefined,
          capability: selectionContext.inlineKind ? capabilityOf(selectionContext.inlineKind) : undefined,
          calleeCapability,
          canvasDraws: !!moduleGraph,
        })
      : undefined;
  /** The same split for a whole resource, which has no selection of its own. */
  const resourceLayout: DetailLayout | undefined =
    resourceSchema && !selectionContext
      ? detailLayout({
          schema: resourceSchema,
          values: resource.fields,
          scope: "resource",
          capability: capabilityOf(resource.kind),
          canvasDraws: !!moduleGraph,
        })
      : undefined;

  return (
    <div
      // Shares the row's free space with the content column instead of taking a
      // fixed 36rem off the top of it. The chrome around the canvas is four
      // fixed columns summing to ~1216px, so at a fixed width this panel made
      // the CONTENT the narrowest thing on screen on any laptop — the canvas is
      // `flex-1` over a zero basis, so it silently absorbed whatever was left
      // rather than pushing back. Growing to the same cap and no further keeps
      // the panel from ever being wider than what it annotates.
      className={`flex h-full min-w-80 max-w-xl flex-1 flex-col overflow-hidden border-l border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950 ${
        onClose
          ? "max-md:fixed max-md:inset-x-0 max-md:top-10 max-md:bottom-0 max-md:z-30 max-md:h-auto max-md:max-w-none max-md:min-w-0 max-md:border-l-0 max-md:border-t"
          : ""
      }`}
    >
      <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-y-1 border-b border-zinc-100 px-3 py-1 dark:border-zinc-800">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SelectionHeadingView
            heading={heading}
            onBack={() => onSelectResource(resource.kind, resource.name)}
          />
          {/* The kind being EDITED. For an inline declaration that is its own
              kind, not the host's — the host is already named to the left. */}
          {selection?.calledKind !== null && (
            <span className="shrink-0 rounded bg-zinc-100 px-1 text-xs text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
              {selection?.calledKind ?? selectionContext?.inlineKind ?? resource.kind}
            </span>
          )}
          {selectionContext?.inlineKind && !readOnly && (
            <button
              type="button"
              onClick={() =>
                selectionContext.inlineKind &&
                setExtracting({
                  kind: selectionContext.inlineKind,
                  pointer: selectionContext.pointer,
                })
              }
              data-tooltip="Move this declaration to its own resource and reference it here"
              className="flex shrink-0 items-center gap-1 rounded border border-zinc-200 px-1.5 py-0.5 text-xs text-zinc-600 hover:border-amber-300 hover:text-amber-700 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-amber-700 dark:hover:text-amber-300"
            >
              <FileOutput className="size-3" />
              Extract
            </button>
          )}
          <DiagnosticBadge summary={detailSummary} size="md" stopPropagation={false} />
          {agentCompose && resourceFile !== undefined && (
            <button
              type="button"
              onClick={() =>
                agentCompose.compose(
                  askAboutResourcePrompt({
                    kind: resource.kind,
                    name: resource.name,
                    file: agentCompose.workspaceFile(resourceFile),
                  }),
                )
              }
              data-tooltip="Ask the agent about this resource"
              className="flex shrink-0 items-center gap-1 rounded border border-zinc-200 px-1.5 py-0.5 text-xs text-zinc-600 hover:border-indigo-300 hover:text-indigo-700 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-indigo-700 dark:hover:text-indigo-300"
            >
              <Sparkles className="size-3" />
              Ask AI
            </button>
          )}
          {onRename &&
            !readOnly &&
            !selectionContext?.inlineKind &&
            canDeleteSelection(resource, selectionContext?.pointer ?? "") && (
              <button
                type="button"
                onClick={() => setRenaming(true)}
                data-tooltip="Rename this resource"
                aria-label="Rename"
                className="flex shrink-0 items-center rounded border border-zinc-200 p-1 text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-zinc-500 dark:hover:text-zinc-100"
              >
                <Pencil className="size-3" />
              </button>
            )}
          {onDelete &&
            !readOnly &&
            !selectionContext?.inlineKind &&
            canDeleteSelection(resource, selectionContext?.pointer ?? "") && (
            <button
              type="button"
              onClick={onDelete}
              data-tooltip="Delete this resource"
              aria-label="Delete"
              className="flex shrink-0 items-center rounded border border-zinc-200 p-1 text-zinc-600 hover:border-red-300 hover:text-red-700 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-red-700 dark:hover:text-red-300"
            >
              <Trash2 className="size-3" />
            </button>
          )}
        </div>
        <Tabs
          value={mode}
          onValueChange={(v) => setMode(v as DetailMode)}
          className="ml-2 shrink-0"
        >
          <TabsList>
            <TabsTrigger value="form" className="px-2 text-xs">
              Form
            </TabsTrigger>
            <TabsTrigger value="yaml" className="px-2 text-xs">
              YAML
            </TabsTrigger>
          </TabsList>
        </Tabs>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="ml-1 flex size-8 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-100 md:hidden dark:hover:bg-zinc-800"
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      {mode === "yaml" ? (
        <div className="min-h-0 flex-1">
          <DetailYamlPane
            sourceFiles={viewData?.sourceFiles ?? []}
            resource={{ kind: resource.kind, name: resource.name }}
            // The selection's own path when there is one, the whole resource
            // document otherwise — the same scope the form is showing.
            pointer={selectionContext?.focus ?? selectionContext?.pointer ?? ""}
            readOnly={readOnly}
            onSourceEdit={onSourceEdit}
          />
        </div>
      ) : (
      <EditInYamlContext.Provider value={editInYaml}>
      <div className="flex-1 overflow-y-auto">
        {selectionContext ? (
          <div className="flex flex-col gap-3 p-3">
            {/* A summary of the WHOLE root, so it belongs only where the root
                itself is what's open. An entry-scoped edit from the module bar
                (`/variables/dbConnection`) is about one binding, and the boot
                sequence above it is noise. */}
            {isModuleRootKind(resource.kind) && selectionContext.pointer === "" && !selectionContext.focus && (
              <ModuleRootTargetsSummary fields={resource.fields} />
            )}
            <ResourceSchemaForm
              // A field's unfinished text belongs to what it was typed for.
              key={scopeKey}
              schema={layout?.schema ?? selectionContext.schema}
              document={selectionContext.document}
              schemas={viewData?.schemas}
              resourceFields={
                selectionContext.pointer && !selectionContext.inlineKind
                  ? resourceFieldsAt(resource.fields, selectionContext.pointer)
                  : undefined
              }
              values={pointerFields}
              onChange={handlePointerChange}
              onParseStateChange={setHasFormErrors}
              resolvedResources={resolvedResources}
              rootCelEval={rootCelEval}
              onSelectResource={onSelectResource}
              onOpenInline={(fieldPath, kind) =>
                onSelect({
                  resource: { kind: resource.kind, name: resource.name },
                  // The form's path is relative to the form's own scope, so a
                  // drill-in from a scoped form composes with that scope.
                  pointer: fieldPointer(selectionContext.pointer, fieldPath),
                  // Replaced by the inline kind's own schema when the selection
                  // resolves; carried so a selection is never schema-less.
                  schema: viewData?.kinds.get(kind)?.schema ?? {},
                })
              }
              // Both directions of the same move, offered at the slot so the
              // parent's form is enough to make it — reaching either from
              // inside the declaration costs a navigation each way.
              onMoveDeclaration={
                readOnly
                  ? undefined
                  : (fieldPath, direction) => {
                      const pointer = fieldPointer(selectionContext.pointer, fieldPath);
                      if (direction === "inline") {
                        onInlineReference({ kind: resource.kind, name: resource.name }, pointer);
                        return;
                      }
                      // Read from the form's own values: they are what the slot
                      // is showing, and what a commit is about to write.
                      const kind = inlineResourceKind(
                        readPointer(pointerFields, fieldPointer("", fieldPath)),
                      );
                      if (kind) setExtracting({ kind, pointer });
                    }
              }
              celTarget={{
                resource: { kind: resource.kind, name: resource.name },
                pointer: selectionContext.pointer,
              }}
              typeKinds={typeKinds}
              registry={registry}
              flat={isModuleRootKind(resource.kind)}
              fieldDiagnostics={formDiagnostics}
              layout={layout}
            />
          </div>
        ) : !resourceSchema || !viewData ? (
          <p className="p-3 text-xs text-zinc-400 dark:text-zinc-600">
            No definition schema found for this resource kind.
          </p>
        ) : (
          <PickCanvas
            viewData={viewData}
            resource={resource}
            schema={resourceSchema}
            topology={resourceTopology}
            resolvedResources={resolvedResources}
            typeKinds={typeKinds}
            registry={registry}
            structuredModel={structuredModel}
            moduleGraph={moduleGraph}
            onUpdateResource={onUpdateResource}
            onCreateAndLink={onCreateAndLink}
            onSelectResource={onSelectResource}
            onSelect={onSelect}
            onMoveField={readOnly ? undefined : onMoveField}
            onRelocateField={readOnly ? undefined : onRelocateField}
            onRemoveField={readOnly ? undefined : onRemoveField}
            onBackgroundClick={() => undefined}
            hideHeader
            layout={resourceLayout}
          />
        )}
      </div>
      </EditInYamlContext.Provider>
      )}

      {onRename && (
        <RenameResourceDialog
          open={renaming}
          onOpenChange={setRenaming}
          name={resource.name}
          level={viewData?.kinds.get(resource.kind)?.capability === "Telo.Type" ? "type" : "value"}
          taken={resolvedResources.map((r) => r.name)}
          onRename={onRename}
        />
      )}

      {extracting && (
        <ExtractInlineDialog
          open
          onOpenChange={(open) => !open && setExtracting(null)}
          kind={extracting.kind}
          capability={viewData?.kinds.get(extracting.kind)?.capability}
          taken={extractTaken}
          onExtract={(name) => {
            setExtracting(null);
            onExtractInline(
              { kind: resource.kind, name: resource.name },
              extracting.pointer,
              name,
            );
          }}
        />
      )}
    </div>
  );
}
