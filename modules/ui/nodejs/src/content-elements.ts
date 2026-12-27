import type { ResourceContext, RuntimeResource } from "@telorun/sdk";
import { buttonSpec, providedButton, type ButtonSpec } from "./button-display.js";
import { commandAt } from "./command.js";
import type { AssetFile } from "./composite.js";
import { destinationAt, type DestinationSpec } from "./destination.js";
import { elementController, preparedElement, withoutAbsent, type PlacedFields } from "./element-controller.js";
import type { Binding, PathBinding } from "./row-binding.js";
import { describedTime, describedValue } from "./value-node.js";

type Leaf<F> = RuntimeResource & PlacedFields & F;

/** An element drawing its own fields alone. */
const leaf = <F extends object>(kind: string, type: string, fieldsOf: (resource: Leaf<F>) => object) =>
  elementController<Leaf<F>>(kind, async (resource, { ctx }) => preparedElement(resource, ctx, async () => ({ fields: fieldsOf(resource), node: (fields) => ({ type, ...fields }) })));

export const TextController = leaf<{ text: unknown }>("Text", "text", ({ text }) => ({ text }));
export const BadgeController = leaf<{ text: unknown; size?: string | null }>("Badge", "badge", ({ text, size }) => ({ text, size: size ?? null }));
export const ImageController = leaf<{ src: string; alt: unknown }>("Image", "image", ({ src, alt }) => ({ src, alt }));
export const SvgController = leaf<{ markup: string; alt: unknown }>("Svg", "svg", ({ markup, alt }) => ({ markup, alt }));

/** How a written button display is drawn, with the glyph's file; nothing for none written. */
export async function writtenButton(written: unknown, ctx: ResourceContext, where: string): Promise<{ spec: ButtonSpec; assets: AssetFile[] } | undefined> {
  if (written == null) return undefined;
  const owner = `the element at ${where}`;
  return buttonSpec(await providedButton(written, ctx, () => `'button' of ${owner}`), owner, "button.icon");
}

/** A button drawn by its text, where none is written. */
export const TEXT_BUTTON: { spec: ButtonSpec; assets: AssetFile[] } = { spec: { type: "text", size: null }, assets: [] };

export const LinkController = elementController<Leaf<{ text: unknown; to: unknown; button?: unknown }>>("Link", async (resource, { ctx, where }) =>
  preparedElement(resource, ctx, async () => {
    const to = await destinationAt(resource.to, ctx, () => `'to' of the element at ${where}`);
    const button = await writtenButton(resource.button, ctx, where);
    return { fields: { text: resource.text }, assets: button?.assets ?? [], node: ({ text }) => ({ type: "link", text, to, button: button?.spec ?? null }) };
  }),
);

type ItemConfig = Omit<PlacedFields, "fill"> & { text: unknown; to: unknown };

export const MenuController = elementController<Leaf<{ text: unknown; items: ItemConfig[]; size?: string | null }>>("Menu", async (resource, { ctx, where }) =>
  preparedElement(resource, ctx, async () => {
    const destinations: DestinationSpec[] = [];
    for (const [index, { to }] of resource.items.entries()) destinations.push(await destinationAt(to, ctx, () => `'items[${index}].to' of the element at ${where}`));
    return {
      fields: { text: resource.text, size: resource.size, items: resource.items.map(({ to, ...item }) => item) },
      node: ({ text, size, items: written }) => {
        const items = written.flatMap(({ when, ...item }, index) =>
          when === false ? [] : [{ type: "link", ...withoutAbsent(item), to: destinations[index]!, button: null, fill: false }],
        );
        // A menu with nothing to choose is left out, like an element switched off.
        return items.length === 0 ? undefined : { type: "menu", text, items, size: size ?? null };
      },
    };
  }),
);

export const ValueController = elementController<Leaf<{ value: Binding; text?: unknown; to?: unknown }>>("Value", async (resource, { ctx, roots, where }) =>
  preparedElement(resource, ctx, async () => {
    const to = resource.to == null ? undefined : await destinationAt(resource.to, ctx, () => `'to' of the element at ${where}`);
    const { title, ...described } = describedValue(resource.value, roots, { ctx, owner: where }, `${where}.value`);
    return {
      fields: { value: resource.value, text: resource.text },
      title,
      node: ({ value, text }) => ({ type: "value", value, ...withoutAbsent({ text, to }), ...described }),
    };
  }),
);

export const TimeController = elementController<Leaf<{ value: Binding; timeZone?: Binding | null; relative?: boolean | null; to?: unknown }>>(
  "Time",
  async (resource, { ctx, roots, where }) =>
    preparedElement(resource, ctx, async () => {
      const to = resource.to == null ? undefined : await destinationAt(resource.to, ctx, () => `'to' of the element at ${where}`);
      const { title, present } = describedTime(resource.value, roots, { ctx, owner: where }, `${where}.value`);
      const { value, timeZone, relative } = resource;
      return {
        fields: { value, timeZone, relative },
        title,
        node: (own) => ({ type: "time", value: own.value, relative: own.relative ?? null, ...withoutAbsent({ timeZone: own.timeZone, to, present }) }),
      };
    }),
);

export const CommandButtonController = elementController<Leaf<{ command: PathBinding; text: unknown; button?: unknown }>>(
  "CommandButton",
  async (resource, { ctx, roots, where }) =>
    preparedElement(resource, ctx, async () => {
      const { command } = resource;
      commandAt(command, roots, { ctx, owner: where }, `${where}.command`);
      const { spec: button, assets } = (await writtenButton(resource.button, ctx, where)) ?? TEXT_BUTTON;
      return { fields: { text: resource.text }, assets, node: ({ text }) => ({ type: "command", command, text, button }) };
    }),
);
