import { movePointer, relocatePointer, removePointer } from "../../lib/json-pointer";
import { useSeededFields } from "../use-seeded-fields";
import { isModuleRootKind } from "../../application-adapter";
import { getStepSchema } from "../../schema-utils";
import { entryListOf } from "./topology/entry-list-model";
import type { ModuleViewData, ParsedResource, Selection } from "../../model";
import type { ModuleGraph } from "@telorun/analyzer";
import type { StructuredModel } from "../../language/structured-model";
import type { DetailLayout } from "../detail-fields";
import type { RefResolver } from "../resource-schema-form/ref-candidates";
import type { ResolvedResourceOption, TypeKindOption } from "../resource-schema-form/types";
import type { TopologyViewContext, TopologyViewProps } from "./topology/topology-view";
import { bodyViewFor, FORM_VIEW_ID, resolveView, TOPOLOGY_VIEWS } from "./topology/view-registry";

interface PickCanvasProps {
  viewData: ModuleViewData;
  resource: ParsedResource;
  schema: Record<string, unknown>;
  /** The kind's declared `topology`, which is what narrows the candidate set to
   *  a kind-specific view (Router). */
  topology?: string;
  resolvedResources: ResolvedResourceOption[];
  /** Imported `Telo.Type` kinds offered for inline type fields. */
  typeKinds?: TypeKindOption[];
  /** Narrows `x-telo-ref` candidates by kind satisfaction (abstract refs). */
  registry?: RefResolver | null;
  /** The module's contracts and graph the canvas reads; null until its view model is ready. */
  structuredModel?: StructuredModel | null;
  moduleGraph?: ModuleGraph | null;
  onUpdateResource: TopologyViewProps["onUpdateResource"];
  /** Forwarded so a ref slot with no candidates can still create one — the peek
   *  panel renders the same field controls the topology views do. Required for
   *  the same reason it is on the view contract. */
  onCreateAndLink: (
    target: { kind: string; name: string },
    createKind: string,
    buildFields: (newName: string) => Record<string, unknown>,
  ) => void;
  onSelectResource: (kind: string, name: string) => void;
  onSelect: (selection: Selection) => void;
  /** In-place structural edits of a body list; absent where the module cannot
   *  be edited, which is also what turns a body's add and remove off. */
  onMoveField?: TopologyViewProps["onMoveField"];
  onRelocateField?: TopologyViewProps["onRelocateField"];
  onRemoveField?: TopologyViewProps["onRemoveField"];
  onBackgroundClick: () => void;
  hideHeader?: boolean;
  /** Where the panel's form leaves references and lists to the canvas. With it
   *  the resource's body views are not drawn beside the form. */
  layout?: DetailLayout;
}

/**
 * The detail panel's editor for a whole resource: EVERY field of it.
 *
 * A kind with a body (an entry list, a step body, a route table) gets that
 * body drawn as a section of its own — the registry's `bodyViewFor` names the
 * view and the field it draws — followed by the ordinary resource form for the
 * remaining fields; any other kind gets the form alone. Both halves edit the
 * same resource, so writes go through one optimistic copy of its fields: an
 * edit made before the host has re-derived the resource still builds on what the
 * other half just wrote. The copy, and everything the two halves hold, is one
 * resource's.
 */
export function PickCanvas(props: PickCanvasProps) {
  return <ResourceEditor key={`${props.resource.kind}/${props.resource.name}`} {...props} />;
}

function ResourceEditor({
  viewData,
  resource,
  schema,
  topology,
  resolvedResources,
  typeKinds,
  registry,
  structuredModel,
  moduleGraph,
  onUpdateResource,
  onCreateAndLink,
  onSelectResource,
  onSelect,
  onMoveField,
  onRelocateField,
  onRemoveField,
  onBackgroundClick,
  hideHeader,
  layout,
}: PickCanvasProps) {
  const copy = useSeededFields({ scope: "", host: resource.fields, startSeeded: true });
  const live: ParsedResource = { ...resource, fields: copy.fields };

  const write = (next: Record<string, unknown>) => {
    copy.edit(next);
    copy.wrote(next);
  };

  const update: TopologyViewProps["onUpdateResource"] = (kind, name, fields, place) => {
    if (kind === resource.kind && name === resource.name) write(fields);
    if (place) onUpdateResource(kind, name, fields, place);
    else onUpdateResource(kind, name, fields);
  };

  // A structural edit goes to the host as an operation of its own, so the copy
  // has to make it too: otherwise a form edit before the host re-derives is built
  // on fields that do not have it, and undoes it.
  const structural = (
    target: { kind: string; name: string },
    change: (fields: Record<string, unknown>) => unknown,
  ) => {
    if (target.kind !== resource.kind || target.name !== resource.name) return;
    write(change(copy.latest("") ?? copy.fields) as Record<string, unknown>);
  };
  const moveField: TopologyViewProps["onMoveField"] = onMoveField
    ? (target, pointer, toIndex) => {
        structural(target, (fields) => movePointer(fields, pointer, toIndex));
        onMoveField(target, pointer, toIndex);
      }
    : undefined;
  const relocateField: TopologyViewProps["onRelocateField"] = onRelocateField
    ? (target, pointer, toPointer, toIndex) => {
        structural(target, (fields) => relocatePointer(fields, pointer, toPointer, toIndex));
        onRelocateField(target, pointer, toPointer, toIndex);
      }
    : undefined;
  const removeField: TopologyViewProps["onRemoveField"] = onRemoveField
    ? (target, pointer) => {
        structural(target, (fields) => removePointer(fields, pointer));
        onRemoveField(target, pointer);
      }
    : undefined;

  const ctx: TopologyViewContext = {
    kind: { fullKind: resource.kind, topology },
    hasSteps: !!getStepSchema(schema),
    hasEntries: !!entryListOf(schema),
    isModuleRoot: isModuleRootKind(resource.kind),
  };
  const body = bodyViewFor(ctx, schema);
  const form = TOPOLOGY_VIEWS.find((v) => v.id === FORM_VIEW_ID);
  const base: TopologyViewProps = {
    moduleGraph: moduleGraph ?? null,
    isEditableModule: () => false,
    viewData,
    structuredModel: structuredModel ?? null,
    refResolver: registry ?? null,
    resource: live,
    schema,
    resolvedResources,
    typeKinds: typeKinds ?? [],
    selectedResource: null,
    selection: null,
    state: undefined,
    onStateChange: () => undefined,
    viewportFor: () => null,
    onViewportChange: () => undefined,
    onSelectResource,
    onSelect,
    onUpdateResource: update,
    onCreateAndLink,
    onMoveField: moveField,
    onRelocateField: relocateField,
    onRemoveField: removeField,
    onBackgroundClick,
    hideHeader,
    ...(layout ? { schema: layout.schema, sections: layout.sections } : {}),
  };

  if (layout) {
    const View = TOPOLOGY_VIEWS.find((v) => v.id === FORM_VIEW_ID)?.Component;
    return View ? <View {...base} /> : null;
  }

  if (!body) {
    const View = resolveView(ctx, undefined)?.Component;
    return View ? <View {...base} /> : null;
  }

  const Body = body.view.Component;
  const Form = form?.Component;
  const props = schema.properties as Record<string, { title?: unknown }>;
  const field = body.fields[0];
  const title = typeof props[field]?.title === "string" ? props[field].title : field;

  return (
    <div className="flex flex-col">
      <section aria-label={title}>
        <Body {...base} sectionTitle={title} />
      </section>
      {Form && <Form {...base} excludeFields={body.fields} />}
    </div>
  );
}
