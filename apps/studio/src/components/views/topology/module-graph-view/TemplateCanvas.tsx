import { builtinDocumentSchema, entryPointOf, templateBodyKeysOf } from "@telorun/analyzer";
import { ArrowLeft, ChevronRight, Lock } from "lucide-react";
import { useCallback, useMemo } from "react";
import { toast } from "sonner";
import type { AvailableKind, ParsedResource, Selection } from "../../../../model";
import { suggestedResourceName } from "../../../../resource-naming";
import { celEvalModeAtPointer } from "../../../resource-schema-form/cel-utils";
import type { JsonSchemaProperty } from "../../../resource-schema-form/types";
import { Button } from "../../../ui/button";
import type { RefWrite } from "../ref-write";
import type { TopologyViewProps } from "../topology-view";
import { ModuleGraphView } from "./ModuleGraphView";
import { dispatchRow } from "./module-root";
import {
  bodyPointer,
  entryAddress,
  entryAt,
  entryPointer,
  entryRefWrites,
  extractedEntries,
  isBootRoot,
  rootPointer,
  templateBody,
  TemplateWriteRefused,
  withBootSequence,
  withCreatedEntries,
  withEntryFields,
  withExtractedAt,
  withExtractedEntry,
  isBodyPointer,
  writesFields,
  type RootTest,
  type TemplateBody,
} from "./template-body";
import type { TemplateGraph } from "./template-graph";
import { newDeclarationMembers } from "../../../../new-declaration";

/**
 * A templated kind's body, as a canvas of its own.
 *
 * It is the module canvas, drawn over the body: each entry is a box, a
 * reference between entries is an edge, and the definition's boot sequence
 * marks the entries it starts. What differs is where a write lands — every
 * entry lives inside the definition's `resources:`, so each edit the canvas
 * makes against an entry is re-addressed into that one document (see
 * `template-body.ts`), and a selection opens the entry in the detail panel at
 * its place in the definition.
 *
 * A module resource the body references is drawn too, read-only: selecting it
 * opens the resource itself, and no write reaches it from here. A write the
 * body cannot take — to a name it declares twice — is refused and reported.
 * A card extracted here becomes an entry of the body, never a module document.
 */
export function TemplateCanvas({
  canvas,
  template,
  editable,
  moduleName,
  state,
  onStateChange,
  onBack,
}: {
  /** The module canvas's own props — the host this body sits in. */
  canvas: TopologyViewProps;
  template: TemplateGraph;
  /** The definition is this module's own and its file can be written. */
  editable: boolean;
  moduleName: string;
  state: unknown;
  onStateChange: (next: unknown) => void;
  onBack: () => void;
}) {
  const {
    viewData,
    selection,
    viewportFor,
    onViewportChange,
    onSelect,
    onSelectResource,
    onUpdateResource,
    onMoveField,
    onRelocateField,
    onRemoveField,
    onWriteRef,
  } = canvas;

  const body = useMemo<TemplateBody>(
    () => bodyOf(template, editable, viewData.manifest.resources),
    [editable, viewData, template],
  );

  const definitionRef = useMemo(
    () => ({ kind: body.definition.kind, name: body.definition.name }),
    [body],
  );

  /** The root, by the identity the canvas writes it under: the definition, or
   *  the boot root the projection drew it as. */
  const graphRoot = template.graph.root;
  const isRoot = useCallback<RootTest>(
    (source) => isRootOf(body, template, source),
    [body, template],
  );

  /** The module's resources the body reaches — drawn here, owned elsewhere. */
  const enclosing = useMemo(
    () =>
      new Set(
        template.graph.nodes
          .filter((node) => node.ownership === "enclosing")
          .map((node) => `${node.kind}\0${node.name}`),
      ),
    [template],
  );
  const isEnclosing = useCallback(
    (resource: { kind: string; name: string }) =>
      enclosing.has(`${resource.kind}\0${resource.name}`),
    [enclosing],
  );
  /** Names an entry may not take: a new one would shadow what the body reads. */
  const shadowed = useMemo(() => shadowedBy(template), [template]);

  const schemaOf = useCallback(
    (kind: string) => viewData.kinds.get(kind)?.schema as JsonSchemaProperty | undefined,
    [viewData],
  );

  /** The entry the panel has open, when the open selection is inside this body
   *  — or the module resource it has open, when that is one the body reaches. */
  const selectedEntry = useMemo(() => {
    if (!selection) return null;
    if (
      selection.resource.kind === definitionRef.kind &&
      selection.resource.name === definitionRef.name
    ) {
      return entryAt(body, selection.pointer) ?? null;
    }
    return isEnclosing(selection.resource) ? selection.resource : null;
  }, [selection, definitionRef, body, isEnclosing]);

  const selectEntry = useCallback(
    (kind: string, name: string) => {
      if (isEnclosing({ kind, name })) {
        onSelectResource(kind, name);
        return;
      }
      refusing(() =>
        onSelect({
          resource: definitionRef,
          pointer: entryPointer(entryAddress(body, name), ""),
          schema: (schemaOf(kind) as Record<string, unknown> | undefined) ?? {
            type: "object",
            additionalProperties: true,
          },
        }),
      );
    },
    [isEnclosing, onSelectResource, onSelect, definitionRef, body, schemaOf],
  );

  const selectInEntry = useCallback(
    (inner: Selection) => {
      if (isEnclosing(inner.resource)) {
        onSelect(inner);
        return;
      }
      if (isRoot(inner.resource)) {
        const pointer = rootPointer(body, inner.pointer);
        const field = pointer.split("/")[1];
        onSelect({
          ...inner,
          resource: definitionRef,
          pointer,
          // A lone `run:` is drawn as the sequence; its own field is what opens.
          ...(pointer !== inner.pointer && field ? { schema: definitionField(field) } : {}),
        });
        return;
      }
      refusing(() => {
        const address = entryAddress(body, inner.resource.name);
        const entry = body.entries.find((e) => e.name === inner.resource.name);
        const celEval =
          inner.celEval ??
          (entry ? celEvalModeAtPointer(schemaOf(entry.kind), inner.pointer) : null) ??
          undefined;
        onSelect({
          ...inner,
          resource: definitionRef,
          pointer: entryPointer(address, inner.pointer),
          ...(celEval ? { celEval } : {}),
        });
      });
    },
    [isEnclosing, isRoot, body, onSelect, definitionRef, schemaOf],
  );

  const updateResource = useCallback(
    (kind: string, name: string, fields: Record<string, unknown>) =>
      refusing(() => {
        const next = isRoot({ kind, name })
          ? withBootSequence(body, bootSequenceOf(fields))
          : withEntryFields(body, entryAddress(body, name), fields);
        onUpdateResource(definitionRef.kind, definitionRef.name, next);
      }),
    [body, isRoot, onUpdateResource, definitionRef],
  );

  const moveField = useMemo(
    () =>
      onMoveField
        ? (target: { kind: string; name: string }, pointer: string, toIndex: number) =>
            refusing(() => onMoveField(definitionRef, bodyPointer(body, target, pointer, isRoot), toIndex))
        : undefined,
    [onMoveField, body, isRoot, definitionRef],
  );

  const relocateField = useMemo(
    () =>
      onRelocateField
        ? (target: { kind: string; name: string }, pointer: string, toPointer: string, toIndex: number) =>
            refusing(() =>
              onRelocateField(
                definitionRef,
                bodyPointer(body, target, pointer, isRoot),
                bodyPointer(body, target, toPointer, isRoot),
                toIndex,
              ),
            )
        : undefined,
    [onRelocateField, body, isRoot, definitionRef],
  );

  const extractInline = useCallback(
    (host: { kind: string; name: string }, pointer: string, name: string, fill?: RefWrite) =>
      refusing(() => {
        const extraction = withExtractedEntry(body, host, pointer, name, isRoot, shadowed, fill);
        onUpdateResource(definitionRef.kind, definitionRef.name, extraction.fields, extraction.place);
      }),
    [body, isRoot, shadowed, onUpdateResource, definitionRef],
  );

  const removeField = useMemo(
    () =>
      onRemoveField
        ? (target: { kind: string; name: string }, pointer: string) =>
            refusing(() => {
              if (!isRoot(target)) {
                onRemoveField(definitionRef, bodyPointer(body, target, pointer, isRoot));
                return;
              }
              // A lone `run:` has no sequence to splice: taking its one entry
              // out removes the field.
              if (body.bootFrom === "run") {
                onUpdateResource(definitionRef.kind, definitionRef.name, withBootSequence(body, []));
                return;
              }
              onRemoveField(definitionRef, pointer);
            })
        : undefined,
    [onRemoveField, onUpdateResource, body, isRoot, definitionRef],
  );

  const writeRef = useMemo(
    () =>
      onWriteRef
        ? (writes: RefWrite[]) =>
            refusing(() => {
              if (!writesFields(body, writes, isRoot)) {
                onWriteRef(entryRefWrites(body, writes, isRoot));
                return;
              }
              onUpdateResource(
                definitionRef.kind,
                definitionRef.name,
                withCreatedEntries(
                  body,
                  writes,
                  (kind, taken) => suggestedResourceName(kind, viewData.kinds.get(kind)?.role, taken),
                  (kind) => newDeclarationMembers(viewData.kinds, kind),
                  isRoot,
                ),
              );
            })
        : undefined,
    [onWriteRef, onUpdateResource, body, isRoot, definitionRef, viewData],
  );

  const innerViewData = useMemo(() => {
    // The body's entries, and the module resources it reaches, which a row of
    // theirs is still read from. The kind's own schema is in hand even for an
    // imported kind the module knows only by alias: a forwarded field is
    // titled from it.
    const kinds = new Map(viewData.kinds);
    if (!kinds.has(template.kindId)) kinds.set(template.kindId, templateKind(template));
    return {
      ...viewData,
      kinds,
      manifest: {
        ...viewData.manifest,
        resources: [
          ...body.entries,
          ...viewData.manifest.resources.filter((resource) => isEnclosing(resource)),
        ],
      },
    };
  }, [viewData, body, template, isEnclosing]);

  // What the body names — its entries and the module resources it reads — so a
  // name the extract dialog takes is neither.
  const resolvedResources = useMemo(
    () =>
      innerViewData.manifest.resources.map((resource) => ({
        kind: resource.kind,
        name: resource.name,
        role: viewData.kinds.get(resource.kind)?.role || undefined,
        config: resource.fields,
      })),
    [innerViewData, viewData],
  );

  // The body's candidates are its own entries, so an output verdict about one
  // is the body's, never that of a module resource sharing its name. Its root
  // is the definition, so the root's schema is the definition document's.
  const structuredModel = useMemo(() => {
    const scoped = canvas.structuredModel?.forTemplate(template.kindId);
    return scoped ? { ...scoped, moduleRootSchema: () => DEFINITION_SCHEMA } : null;
  }, [canvas.structuredModel, template.kindId]);

  /** The root is drawn where the engine says what it stands for — an engine
   *  that does not would title it as an Application — and only as the list
   *  the kind has: its `targets:` when its instance runs, else its dispatch slot. */
  const drawsModuleRoot =
    !!graphRoot?.display &&
    (!!dispatchRow(template.graph) || startsTargets(template.role));

  const outerIsEditable = canvas.isEditableModule;
  const isEditableModule = useCallback(
    (module: string) => editable && outerIsEditable(module),
    [editable, outerIsEditable],
  );

  const bodyViewportFor = useCallback(
    (key: string) => viewportFor(`template:${template.kindId}#${key}`),
    [viewportFor, template.kindId],
  );
  const bodyViewportChange = useCallback<TopologyViewProps["onViewportChange"]>(
    (key, viewport) => onViewportChange(`template:${template.kindId}#${key}`, viewport),
    [onViewportChange, template.kindId],
  );

  const inner: TopologyViewProps = {
    ...canvas,
    moduleGraph: template.graph,
    viewData: innerViewData,
    structuredModel,
    refResolver: structuredModel ?? canvas.refResolver,
    resource: body.bootRoot,
    resolvedResources,
    selectedResource: selectedEntry,
    state,
    onStateChange,
    viewportFor: bodyViewportFor,
    onViewportChange: bodyViewportChange,
    isEditableModule,
    onSelectResource: selectEntry,
    onSelect: selectInEntry,
    onUpdateResource: updateResource,
    onMoveField: editable ? moveField : undefined,
    onRemoveField: editable ? removeField : undefined,
    onWriteRef: editable ? writeRef : undefined,
    onRelocateField: editable ? relocateField : undefined,
    onExtractInline: editable ? extractInline : undefined,
    // Each of these writes a module document, which a body entry is not.
    onDeleteResource: undefined,
    onCreateResource: undefined,
    onRequestAddImport: undefined,
    onFindModule: undefined,
    onOpenTemplate: undefined,
    bootWritable:
      editable && startsTargets(template.role),
    drawsModuleRoot,
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-zinc-200 bg-white px-2 py-1 text-xs dark:border-zinc-800 dark:bg-zinc-900">
        <Button variant="ghost" size="xs" onClick={onBack} data-tooltip="Back to the module">
          <ArrowLeft />
          {moduleName}
        </Button>
        <ChevronRight className="size-3 shrink-0 text-zinc-400" />
        <span className="font-semibold text-zinc-800 dark:text-zinc-100">{template.name}</span>
        <span className="rounded bg-zinc-100 px-1 text-[9px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
          template
        </span>
        {!editable && (
          <span className="ml-auto flex items-center gap-1 text-[10px] text-zinc-400">
            <Lock className="size-3" />
            read-only
          </span>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1">
        <ModuleGraphView key={template.kindId} {...inner} />
      </div>
    </div>
  );
}

/**
 * Run a write the body may refuse, reporting the refusal where the reader is.
 *
 * A refusal is the body saying the write has no single place to land; any
 * other failure is not one, and is rethrown as it came.
 */
function refusing(write: () => void): void {
  try {
    write();
  } catch (error) {
    if (!(error instanceof TemplateWriteRefused)) throw error;
    toast.error("Edit not applied", { description: error.message });
  }
}

/** Whether a kind of `role` writes a `targets:` list its instance starts. */
function startsTargets(role: string | undefined): boolean {
  return templateBodyKeysOf(entryPointOf(role)).includes("targets");
}

/** The `Telo.Definition` document's own schema — the template root's. */
const DEFINITION_SCHEMA = builtinDocumentSchema("Definition");

/** One field of the definition document's schema, in its document. */
function definitionField(field: string): Record<string, unknown> {
  const properties = DEFINITION_SCHEMA.properties as Record<string, Record<string, unknown>> | undefined;
  return properties?.[field] ?? { type: "object", additionalProperties: true };
}

/** The boot sequence a boot-root write carries. */
function bootSequenceOf(fields: Record<string, unknown>): unknown[] {
  const targets = fields.targets;
  return Array.isArray(targets) ? targets : [];
}

/** The analyzed definition as a resource — the read-only body's source, where
 *  the workspace holds no document for it. */
function analyzedResource(template: TemplateGraph): ParsedResource {
  const { kind, metadata, ...fields } = template.definition as unknown as Record<string, unknown>;
  return { kind: kind as string, name: template.name, fields };
}

/** The templated kind itself, under its canonical id. */
function templateKind(template: TemplateGraph): AvailableKind {
  const schema = (template.definition as unknown as { schema?: unknown }).schema;
  return {
    fullKind: template.kindId,
    alias: template.module ?? template.name,
    kindName: template.name,
    role: template.role ?? "",
    schema: (schema && typeof schema === "object" ? schema : {}) as Record<string, unknown>,
    categories: [],
  };
}

/** The body of `template`, read from the module's own document when it can be
 *  edited. */
function bodyOf(
  template: TemplateGraph,
  editable: boolean,
  resources: readonly ParsedResource[],
): TemplateBody {
  const declared = editable
    ? resources.find((r) => r.kind === template.definition.kind && r.name === template.name)
    : undefined;
  return templateBody(declared ?? analyzedResource(template), extractedEntries(template.graph));
}

function isRootOf(
  body: TemplateBody,
  template: TemplateGraph,
  source: { kind: string; name: string },
): boolean {
  const root = template.graph.root;
  return (
    isBootRoot(body, source.kind, source.name) ||
    (!!root && source.kind === root.kind && source.name === root.name)
  );
}

/** Names an entry may not take: a new one would shadow what the body reads. */
function shadowedBy(template: TemplateGraph): string[] {
  return template.graph.nodes.filter((node) => node.ownership === "enclosing").map((node) => node.name);
}

/**
 * The detail panel's extract for a declaration open inside a template body:
 * the same write the canvas makes. Answers false when the host is no such
 * body, so the caller writes the module-level document.
 */
export function extractFromDetailPanel(
  template: TemplateGraph,
  editable: boolean,
  viewData: { manifest: { resources: readonly ParsedResource[] } },
  host: { kind: string; name: string },
  pointer: string,
  name: string,
  onUpdateResource: TopologyViewProps["onUpdateResource"],
): boolean {
  if (host.kind !== template.definition.kind || host.name !== template.name) return false;
  if (!isBodyPointer(pointer)) return false;
  refusing(() => {
    const body = bodyOf(template, editable, viewData.manifest.resources);
    const extraction = withExtractedAt(
      body,
      pointer,
      name,
      (source) => isRootOf(body, template, source),
      shadowedBy(template),
    );
    onUpdateResource(host.kind, host.name, extraction.fields, extraction.place);
  });
  return true;
}
