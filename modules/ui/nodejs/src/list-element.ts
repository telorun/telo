import type { ResourceContext, RuntimeResource } from "@telorun/sdk";
import type { RootSchemas } from "./element.js";
import { elementController, preparedElement, withoutAbsent, type PlacedFields } from "./element-controller.js";
import { itemsOf, mergedSchema, standaloneItems, type JsonSchema } from "./model-schema.js";
import { deliveredCall, preparedCall, type MutationCallConfig, type PreparedCall } from "./mutation-calls.js";
import { prepareElements, type PreparedElements } from "./prepared-elements.js";
import { chainOf, type Binding, type StyleRule } from "./row-binding.js";
import { schemaText } from "./spec-texts.js";
import { shapeAt } from "./value-node.js";

interface ColumnConfig {
  header?: unknown;
  content: unknown;
  visible?: Binding | null;
  style?: StyleRule | null;
}

type ListResource = RuntimeResource &
  PlacedFields & {
    heading?: unknown;
    rows: Binding;
    columns: ColumnConfig[];
    rowStyle?: StyleRule | null;
    rowActions?: MutationCallConfig[] | null;
    rowActionsDisplay?: string | null;
    size?: string | null;
  };

/** What the elements of a list named by `rows` are: the root `row` binds, and the
 *  self-contained schema a renderer reads each by, where the list's own root says. */
export function rowOf(rows: Binding, roots: RootSchemas, ctx: ResourceContext, where: string): { roots: RootSchemas; schema: JsonSchema | undefined } {
  const reader = { ctx, owner: where };
  const list = shapeAt(chainOf(rows), roots, reader, where);
  const { row: around, ...outer } = roots;
  const row = list && standaloneItems(list);
  return { roots: row === undefined ? outer : { ...outer, row }, schema: list && mergedSchema(itemsOf(list, reader, where), reader) };
}

export const ListController = elementController<ListResource>("List", async (resource, { ctx, roots, where }) =>
  preparedElement(resource, ctx, async () => {
    const row = rowOf(resource.rows, roots, ctx, `${where}.rows`);
    const cells: PreparedElements[] = [];
    for (const [index, { content }] of resource.columns.entries()) {
      cells.push(await prepareElements(content, { at: `/columns/${index}/content`, roots: row.roots, where: `${where}.columns[${index}].content` }, ctx));
    }
    const actions: PreparedCall[] = [];
    for (const [index, entry] of (resource.rowActions ?? []).entries()) {
      actions.push(await preparedCall(entry, { owner: where, where: `rowActions[${index}]`, at: `/rowActions/${index}`, roots: row.roots }, "call", ctx));
    }
    const { heading, rows, rowStyle, rowActionsDisplay, size } = resource;
    return {
      fields: {
        placed: { heading, rows, rowStyle },
        columns: resource.columns.map(({ header, visible, style }) => ({ header, visible, style })),
        actions: actions.map(({ written }) => written),
        defaulted: { rowActionsDisplay, size },
      },
      holds: cells,
      assets: actions.flatMap(({ assets }) => assets),
      node: async (own, bindings, context) => {
        const columns: Record<string, unknown>[] = [];
        for (const [index, { header, ...kept }] of own.columns.entries()) {
          const [content] = await cells[index]!.deliver(bindings, context);
          // A cell with nothing to show leaves its column out.
          if (content !== undefined) columns.push({ header: header ?? cells[index]!.title ?? schemaText("", null), content, ...withoutAbsent(kept) });
        }
        return {
          type: "list",
          ...withoutAbsent(own.placed),
          ...(row.schema === undefined ? {} : { row: row.schema }),
          columns,
          ...(resource.rowActions == null ? {} : { rowActions: own.actions.map((written, index) => deliveredCall(written, actions[index]!.answer)) }),
          rowActionsDisplay: own.defaulted.rowActionsDisplay ?? null,
          size: own.defaulted.size ?? null,
        };
      },
    };
  }),
);
