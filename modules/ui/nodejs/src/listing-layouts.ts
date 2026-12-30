import type { ResourceContext, ResourceInstance, RuntimeResource } from "@telorun/sdk";
import { isComponentExport } from "./component-export-controller.js";
import { componentProps } from "./component-props.js";
import { mergeAssets, type AssetFile, type SpecNode } from "./composite.js";
import { layoutProblems, type GroupingConfig, type ReadKeys, type SpanConfig } from "./layout-fit.js";
import type { LayoutInputs, LayoutInstance } from "./listing-layout.js";
import { propertiesOf } from "./model-schema.js";
import { resolveElements } from "./prepared-elements.js";
import { readPlan } from "./read-plan.js";
import { memberNode, NOTHING } from "./request-failure.js";
import type { Binding } from "./row-binding.js";
import { deliveredCall, preparedCall, type MutationCallConfig } from "./mutation-calls.js";
import { inlineFields } from "./inline-fields.js";

/** What a layout draws, `reads` aside, and the files a browser loads for it. */
interface Drawn {
  spec: SpecNode;
  assets: AssetFile[][];
}

type Draw<R> = (resource: R, inputs: LayoutInputs, ctx: ResourceContext, owner: string) => Promise<Drawn>;

/**
 * A layout kind's controller: called by a listing, it answers why it cannot
 * draw that listing's records — the twins of its `UI_LAYOUT_*` referrer rules —
 * or the spec, its read plan with every default filled.
 */
function layoutController<R extends RuntimeResource>(kind: string, keysOf: (resource: R) => ReadKeys, draw: Draw<R>) {
  return {
    async create(resource: R, ctx: ResourceContext): Promise<ResourceInstance & LayoutInstance> {
      const owner = `Ui.${kind} '${resource.metadata.name}'`;
      return {
        async invoke(inputs: LayoutInputs) {
          const keys = keysOf(resource);
          const problems = layoutProblems(keys, inputs);
          if (problems.length > 0) return { problems, assets: [] };
          const reads = readPlan(keys, inputs, { ctx, owner });
          const { spec, assets } = await draw(resource, inputs, ctx, owner);
          return { problems: [], spec: { ...spec, reads }, assets: mergeAssets(...assets) };
        },
      };
    },
  };
}

/** The node drawn per record, over `row`: the one written, else the record's
 *  values, one per model property but the collection's key. */
async function recordContent(written: unknown, inputs: LayoutInputs, ctx: ResourceContext, owner: string): Promise<{ node: SpecNode; assets: AssetFile[] }> {
  const roots = { row: inputs.model };
  if (written != null) {
    const { nodes, assets } = await resolveElements(written, { at: "/content", roots, where: `${owner} content` }, ctx);
    return { node: nodes[0] ?? NOTHING, assets };
  }
  const values = propertiesOf(inputs.model).filter(([name]) => name !== inputs.collection.key);
  return { node: { type: "stack", children: values.map(([name]) => memberNode("row", name, roots, { ctx, owner })), press: null, fill: false }, assets: [] };
}

/** A move as a renderer receives it, its mutation provided; nothing when none is declared. */
async function recordMove(move: MutationCallConfig | null | undefined, inputs: LayoutInputs, ctx: ResourceContext, owner: string) {
  if (move == null) return { assets: [] as AssetFile[][] };
  const { written, answer, assets } = await preparedCall(move, { owner, where: "move", at: "/move", roots: { row: inputs.model } }, "move", ctx);
  return { move: deliveredCall(written, answer), assets: [assets] };
}

type ContentResource = RuntimeResource & { content?: unknown; fields?: unknown[] | null };
type MovingResource = ContentResource & { move?: MutationCallConfig | null };

/** `fields`, `content` and `move`, as every layout drawing records with them carries them. */
async function drawnRecords(type: string, resource: MovingResource, inputs: LayoutInputs, ctx: ResourceContext, owner: string, own: Record<string, unknown> = {}): Promise<Drawn> {
  const fields = await inlineFields((resource.fields ?? []).map((entry, index) => ({ at: `fields[${index}]`, entry })), inputs, ctx, owner);
  const content = await recordContent(resource.content, inputs, ctx, owner);
  const { move, assets } = await recordMove(resource.move, inputs, ctx, owner);
  return { spec: { type, ...own, fields, content: content.node, ...(move ? { move } : {}) }, assets: [content.assets, ...assets] };
}

export const ListLayoutController = layoutController<ContentResource & { frame?: "framed" | "flush" | null }>(
  "ListLayout",
  () => ({}),
  (resource, inputs, ctx, owner) => drawnRecords("list", resource, inputs, ctx, owner, { frame: resource.frame ?? null }),
);

export const CardLayoutController = layoutController<ContentResource & { size?: "sm" | "md" | "lg" | null }>(
  "CardLayout",
  () => ({}),
  (resource, inputs, ctx, owner) => drawnRecords("cards", resource, inputs, ctx, owner, { size: resource.size ?? null }),
);

export const BoardLayoutController = layoutController<MovingResource & { groups: GroupingConfig }>(
  "BoardLayout",
  (resource) => ({ groups: resource.groups }),
  (resource, inputs, ctx, owner) => drawnRecords("board", resource, inputs, ctx, owner),
);

export const CalendarLayoutController = layoutController<MovingResource & { span: SpanConfig; period?: "month" | "week" | "day" | null }>(
  "CalendarLayout",
  (resource) => ({ span: resource.span }),
  (resource, inputs, ctx, owner) => drawnRecords("calendar", resource, inputs, ctx, owner, { period: resource.period ?? "month" }),
);

export const TimelineLayoutController = layoutController<
  MovingResource & { span: SpanConfig; groups?: GroupingConfig | null; scale?: "day" | "week" | "month" | "quarter" | null }
>(
  "TimelineLayout",
  (resource) => ({ span: resource.span, groups: resource.groups }),
  (resource, inputs, ctx, owner) => drawnRecords("timeline", resource, inputs, ctx, owner, { scale: resource.scale ?? "month" }),
);

export const TreeLayoutController = layoutController<MovingResource & { parent: string }>(
  "TreeLayout",
  (resource) => ({ parent: resource.parent }),
  (resource, inputs, ctx, owner) => drawnRecords("tree", resource, inputs, ctx, owner),
);

type ComponentLayoutResource = RuntimeResource &
  ReadKeys & { component: unknown; props?: Record<string, Binding> | null; move?: MutationCallConfig | null };

export const ComponentLayoutController = layoutController<ComponentLayoutResource>(
  "ComponentLayout",
  (resource) => ({ groups: resource.groups, span: resource.span, parent: resource.parent }),
  async (resource, inputs, ctx, owner) => {
    const component = ctx.resolveRef(resource.component, isComponentExport, () => `'component' of ${owner}`, "Ui.ComponentExport");
    const { assets, ...exported } = await component.provide();
    const moved = await recordMove(resource.move, inputs, ctx, owner);
    return {
      spec: { type: "component", ...exported, props: componentProps(resource.props, component.addresses()), ...(moved.move ? { move: moved.move } : {}) },
      assets: [assets, ...moved.assets],
    };
  },
);
