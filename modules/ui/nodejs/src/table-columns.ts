import type { ResourceContext, ResourceInstance, RuntimeResource, TextRecord } from "@telorun/sdk";
import { destinationAt } from "./destination.js";
import { inlineFields } from "./inline-fields.js";
import type { LayoutInputs } from "./listing-layout.js";
import { modelShape } from "./model-schema.js";
import { mintedChain, type Binding, type StyleRule } from "./row-binding.js";
import { resolveElements } from "./prepared-elements.js";
import { NOTHING } from "./request-failure.js";
import { schemaText } from "./spec-texts.js";
import { valueColumn, type TableColumnAnswer, type TableColumnInstance } from "./table-layout.js";

type ColumnResource = RuntimeResource & { header?: TextRecord | null; style?: StyleRule | null };

const styled = (resource: ColumnResource) => (resource.style ? { style: resource.style } : {});

/** A column kind's controller: called by a table with its own inputs, it answers the column spec. */
function columnController<R extends ColumnResource>(
  kind: string,
  draw: (resource: R, inputs: LayoutInputs, ctx: ResourceContext, owner: string) => Promise<Omit<TableColumnAnswer, "problems">>,
) {
  return {
    async create(resource: R, ctx: ResourceContext): Promise<ResourceInstance & TableColumnInstance> {
      const owner = `Ui.${kind} '${resource.metadata.name}'`;
      return { invoke: async (inputs: LayoutInputs) => ({ problems: [], ...(await draw(resource, inputs, ctx, owner)) }) };
    },
  };
}

export const ValueColumnController = columnController<ColumnResource & { value: Binding; to?: unknown }>(
  "ValueColumn",
  async (resource, inputs, ctx, owner) => {
    const reader = { ctx, owner };
    const destination = resource.to == null ? undefined : await destinationAt(resource.to, ctx, () => `'to' of ${owner}`);
    const column = valueColumn(modelShape(inputs.model, reader, "model"), reader, inputs, {
      ...(resource.header ? { header: resource.header } : {}),
      value: resource.value,
      ...(destination ? { to: destination } : {}),
      ...(resource.style ? { style: resource.style } : {}),
    });
    return { spec: { type: "value", ...column }, assets: [] };
  },
);

export const ComponentColumnController = columnController<ColumnResource & { cell: unknown }>(
  "ComponentColumn",
  async (resource, inputs, ctx, owner) => {
    const { nodes, assets } = await resolveElements(resource.cell, { at: "/cell", roots: { row: inputs.model }, where: `${owner} cell` }, ctx);
    return {
      spec: { type: "component", header: resource.header ?? schemaText("", null), labels: [], cell: nodes[0] ?? NOTHING, ...styled(resource) },
      assets,
    };
  },
);

export const FieldColumnController = columnController<ColumnResource & { field: unknown }>(
  "FieldColumn",
  async (resource, inputs, ctx, owner) => {
    const reader = { ctx, owner };
    const [field] = await inlineFields([{ at: "field", entry: resource.field }], inputs, ctx, owner);
    // The read-only fallback is the property's value column; `field` is the control drawn in its place.
    const column = valueColumn(modelShape(inputs.model, reader, "model"), reader, inputs, {
      ...(resource.header ? { header: resource.header } : {}),
      value: mintedChain("row", [field!.property]),
      ...(resource.style ? { style: resource.style } : {}),
    });
    return { spec: { type: "field", ...column, field }, assets: [] };
  },
);
