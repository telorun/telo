import type { RuntimeResource } from "@telorun/sdk";
import { together } from "./delivery-deferred.js";
import { destinationAt } from "./destination.js";
import { deliveredWhen, elementController, preparedElement, withoutAbsent, type PlacedFields, type PreparationSite } from "./element-controller.js";
import { gridSpans, type GridCellSpans } from "./grid-spans.js";
import { prepareElements, type PreparedElements } from "./prepared-elements.js";
import type { PressConfig } from "./press.js";
import { sourceKeys } from "./source-keys.js";

type ContainerResource = RuntimeResource & PlacedFields & { children: unknown[]; press?: PressConfig | null };

/** A region of nodes, pressed as a whole where it says so. */
const container = (type: "box" | "stack" | "columns" | "card") => async (resource: ContainerResource, { ctx, roots, where }: PreparationSite) =>
  preparedElement(resource, ctx, async () => {
    const { press } = resource;
    const to = press == null ? undefined : await destinationAt(press.to, ctx, () => `'press.to' of the element at ${where}`);
    const children = await prepareElements(resource.children, { at: "/children", roots, where: `${where}.children` }, ctx);
    return {
      fields: { label: press?.label },
      holds: [children],
      node: async ({ label }, bindings, context) => ({ type, children: await children.deliver(bindings, context), press: to === undefined ? null : { to, label } }),
    };
  });

export const BoxController = elementController("Box", container("box"));
export const StackController = elementController("Stack", container("stack"));
export const ColumnsController = elementController("Columns", container("columns"));
export const CardController = elementController("Card", container("card"));

type GridResource = RuntimeResource & PlacedFields & { cells: (GridCellSpans & { content: unknown })[] };

export const GridController = elementController<GridResource>("Grid", async (resource, { ctx, roots, where }) =>
  preparedElement(resource, ctx, async () => {
    const cells: { spans: ReturnType<typeof gridSpans>; content: PreparedElements }[] = [];
    for (const [index, cell] of resource.cells.entries()) {
      const content = await prepareElements(cell.content, { at: `/cells/${index}/content`, roots, where: `${where}.cells[${index}].content` }, ctx);
      cells.push({ spans: gridSpans(cell), content });
    }
    return {
      fields: {},
      holds: cells.map(({ content }) => content),
      node: async (own, bindings, context) => {
        const delivered = await together(cells.map(({ content }) => content.deliver(bindings, context)));
        const drawn = cells.flatMap(({ spans }, index) => delivered[index]!.map((content) => ({ ...spans, content })));
        // A grid with no cell delivered is left out, like an element switched off.
        return drawn.length === 0 ? undefined : { type: "grid", cells: drawn };
      },
    };
  }),
);

type BarResource = RuntimeResource & PlacedFields & { start?: unknown[] | null; center?: unknown[] | null; end?: unknown[] | null };

export const BarController = elementController<BarResource>("Bar", async (resource, { ctx, roots, where }) =>
  preparedElement(resource, ctx, async () => {
    const region = (name: "start" | "center" | "end") => prepareElements(resource[name], { at: `/${name}`, roots, where: `${where}.${name}` }, ctx);
    const [start, center, end] = [await region("start"), await region("center"), await region("end")];
    return {
      fields: {},
      holds: [start, center, end],
      node: async (own, bindings, context) => ({
        type: "bar",
        start: await start.deliver(bindings, context),
        center: await center.deliver(bindings, context),
        end: await end.deliver(bindings, context),
      }),
    };
  }),
);

type TabsResource = RuntimeResource &
  Omit<PlacedFields, "style"> & {
    tabs: { text: unknown; children: unknown[]; when?: boolean | null }[];
    address?: { name: string } | null;
    size?: string | null;
  };

export const TabsController = elementController<TabsResource>("Tabs", async (resource, { ctx, roots, where }) =>
  preparedElement(resource, ctx, async () => {
    const contents: PreparedElements[] = [];
    for (const [index, { children }] of resource.tabs.entries()) {
      contents.push(await prepareElements(children, { at: `/tabs/${index}/children`, roots, where: `${where}.tabs[${index}].children` }, ctx));
    }
    return {
      fields: { tabs: resource.tabs.map(({ text, when }) => ({ text, when })), address: resource.address, size: resource.size },
      holds: contents,
      node: async ({ tabs: written, address, size }, bindings, context) => {
        // Every tab is keyed, whatever its `when`, so a tab keeps its key where another is left out.
        const keys = sourceKeys(written.map(({ text }) => text), "tab");
        const tabs: Record<string, unknown>[] = [];
        for (const [index, { text, when }] of written.entries()) {
          if (when !== false) tabs.push({ key: keys[index], text, children: await contents[index]!.deliver(bindings, context) });
        }
        // A row of tabs with none delivered is left out, like an element switched off.
        return tabs.length === 0 ? undefined : { type: "tabs", tabs, ...withoutAbsent({ address }), size: size ?? null };
      },
    };
  }),
);

type CollapsibleResource = RuntimeResource & Omit<PlacedFields, "style"> & { text: unknown; open?: boolean | null; children: unknown[] };

export const CollapsibleController = elementController<CollapsibleResource>("Collapsible", async (resource, { ctx, roots, where }) =>
  preparedElement(resource, ctx, async () => {
    const children = await prepareElements(resource.children, { at: "/children", roots, where: `${where}.children` }, ctx);
    return {
      fields: { text: resource.text },
      holds: [children],
      node: async ({ text }, bindings, context) => ({ type: "collapsible", text, open: resource.open ?? false, children: await children.deliver(bindings, context) }),
    };
  }),
);

type PlacementResource = RuntimeResource & PlacedFields & { element: unknown };

/** An element under the keys it does not take itself. */
export const PlacementController = elementController<PlacementResource>("Placement", async ({ when, style, visible, fill, element: written }, { ctx, roots, where }) =>
  deliveredWhen(when, ctx, async () => {
    const element = await prepareElements(written, { at: "/element", roots, where }, ctx);
    return {
      fields: { style, visible, fill },
      holds: [element],
      node: (keys, bindings, context) => element.deliverPlaced(bindings, keys, context),
      ...(element.title === undefined ? {} : { title: element.title }),
    };
  }),
);
