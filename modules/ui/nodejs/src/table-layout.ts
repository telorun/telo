import { RuntimeError, type ResourceContext, type ResourceInstance, type RuntimeResource, type TextRecord } from "@telorun/sdk";
import { mergeAssets, type AssetFile } from "./composite.js";
import type { DestinationSpec } from "./destination.js";
import type { LayoutAnswer, LayoutInputs, LayoutInstance } from "./listing-layout.js";
import { columnHeader, modelShape, presentation, propertiesOf, schemaAt, shapeLabels, type JsonSchema, type Shape, type ShapeReader } from "./model-schema.js";
import { chainOf, mintedChain, type Binding, type StyleRule } from "./row-binding.js";
import type { ValueLabel } from "./spec-texts.js";

/** What a `Ui.TableColumn` answers for the table calling it: `spec` exactly when `problems` is empty. */
export interface TableColumnAnswer {
  problems: { code: string; message: string }[];
  spec?: Record<string, unknown>;
  assets: AssetFile[];
}

export interface TableColumnInstance {
  invoke(inputs: LayoutInputs): Promise<TableColumnAnswer>;
}

export function isTableColumn(candidate: unknown): candidate is TableColumnInstance {
  return typeof (candidate as TableColumnInstance | null)?.invoke === "function";
}

export interface ValueColumn {
  header: TextRecord;
  value: Binding;
  to?: DestinationSpec;
  sort?: string;
  relation?: string;
  present?: JsonSchema;
  labels: ValueLabel[];
  style?: StyleRule;
}

/**
 * A column showing a value. Its header and how its cells are shown come from
 * the model property the value names; it sorts where the collection lists that
 * property, and is labelled through a relation where the listing presents one
 * for it — so a column written by hand and one derived from the model are the
 * same column. Its destination arrives resolved.
 */
export function valueColumn(
  model: Shape,
  reader: ShapeReader,
  inputs: LayoutInputs,
  column: { header?: TextRecord; value: Binding; to?: DestinationSpec; style?: StyleRule },
): ValueColumn {
  const { value, style } = column;
  const to = column.to === undefined ? {} : { to: column.to };
  const chain = chainOf(value);
  if (!chain) {
    return { header: columnHeader(column.header, undefined, undefined), value, ...to, labels: [], ...(style ? { style } : {}) };
  }
  const target = schemaAt(model, chain.path, reader, "model");
  const last = chain.path[chain.path.length - 1];
  const present = presentation(target, reader, "model");
  const own = chain.path.length === 1 ? last : undefined;
  return {
    header: columnHeader(column.header, chain, target),
    value,
    ...to,
    ...(own !== undefined && inputs.collection.query.sort.some((sort) => sort.property === own) ? { sort: own } : {}),
    ...(own !== undefined && Object.hasOwn(inputs.relations, own) ? { relation: own } : {}),
    ...(present ? { present } : {}),
    labels: shapeLabels(target),
    ...(style ? { style } : {}),
  };
}

/**
 * The table a listing draws: the columns listed — a property name, shown
 * read-only, or a column kind answering its own spec — or one per model
 * property but the collection's key, in declaration order. A listing with no
 * `layout` draws exactly this with no columns listed.
 */
export async function tableLayout(
  columns: unknown[] | undefined | null,
  inputs: LayoutInputs,
  ctx: ResourceContext,
  owner: string,
): Promise<LayoutAnswer> {
  const reader = { ctx, owner };
  const model = modelShape(inputs.model, reader, "model");
  const assets: AssetFile[][] = [];
  const drawn: Record<string, unknown>[] = [];
  if (!columns) {
    for (const [name] of propertiesOf(inputs.model)) {
      if (name !== inputs.collection.key) drawn.push({ type: "value", ...valueColumn(model, reader, inputs, { value: mintedChain("row", [name]) }) });
    }
  } else {
    for (const [index, column] of columns.entries()) {
      if (typeof column === "string") {
        if (!Object.hasOwn(inputs.model.properties ?? {}, column)) {
          throw new RuntimeError(
            "ERR_UI_LAYOUT_PROPERTY_UNKNOWN",
            `${owner}: 'columns[${index}]' shows a property the listing's model does not declare ('${column}'). Use a property of the listing's 'model', or add this one to it.`,
          );
        }
        drawn.push({ type: "value", ...valueColumn(model, reader, inputs, { value: mintedChain("row", [column]) }) });
        continue;
      }
      const answer = await ctx.resolveRef(column, isTableColumn, () => `'columns[${index}]' of ${owner}`, "Ui.TableColumn").invoke(inputs);
      const problem = answer.problems[0];
      if (problem) throw new RuntimeError(`ERR_${problem.code}`, `${owner}: 'columns[${index}]' ${problem.message}`);
      if (!answer.spec) {
        throw new RuntimeError("ERR_OUTPUT_INVALID", `${owner}: 'columns[${index}]' answered no column and named no problem. A column answers a spec whenever it can be drawn.`);
      }
      drawn.push(answer.spec);
      assets.push(answer.assets);
    }
  }
  return { problems: [], spec: { type: "table", columns: drawn, reads: {} }, assets: mergeAssets(...assets) };
}

type TableLayoutResource = RuntimeResource & { columns?: unknown[] | null };

export async function create(resource: TableLayoutResource, ctx: ResourceContext): Promise<ResourceInstance & LayoutInstance> {
  const owner = `Ui.TableLayout '${resource.metadata.name}'`;
  return { invoke: (inputs: LayoutInputs) => tableLayout(resource.columns, inputs, ctx, owner) };
}
