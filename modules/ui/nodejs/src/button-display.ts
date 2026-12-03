import type { ResourceContext, ResourceInstance, RuntimeResource } from "@telorun/sdk";
import type { AssetRef } from "./browser-entry-assets.js";
import type { AssetFile } from "./composite.js";
import { iconAsset, isIcon, type IconFile } from "./icon.js";

/** How a button is drawn, before an icon's file is addressed: by its text, or by a glyph. */
export type ButtonDisplay =
  | { type: "text"; size: string | null }
  | { type: "icon"; icon: IconFile | null; label: "shown" | "hidden"; size: string | null };

export interface ButtonDisplayInstance {
  provide(): Promise<ButtonDisplay>;
}

export const isButtonDisplay = (candidate: unknown): candidate is ButtonDisplayInstance =>
  typeof (candidate as ButtonDisplayInstance | null)?.provide === "function";

export const TextButtonController = {
  async create(resource: RuntimeResource & { size?: string | null }): Promise<ResourceInstance> {
    return { provide: async (): Promise<ButtonDisplay> => ({ type: "text", size: resource.size ?? null }) };
  },
};

type IconButtonResource = RuntimeResource & { icon?: unknown; label?: "shown" | "hidden" | null; size?: string | null };

export const IconButtonController = {
  async create(resource: IconButtonResource, ctx: ResourceContext): Promise<ResourceInstance> {
    return {
      provide: async (): Promise<ButtonDisplay> => ({
        type: "icon",
        icon:
          resource.icon == null
            ? null
            : await ctx.resolveRef(resource.icon, isIcon, () => `'icon' of Ui.IconButton '${resource.metadata.name}'`, "Ui.Icon").provide(),
        label: resource.label ?? "hidden",
        size: resource.size ?? null,
      }),
    };
  },
};

/** How a button is drawn on the wire: an icon's file addressed, not named by path. */
export type ButtonSpec =
  | { type: "text"; size: string | null }
  | { type: "icon"; icon: AssetRef | null; label: "shown" | "hidden"; size: string | null };

/** A button's display as a renderer receives it, with the icon file it is drawn from, to be served. */
export async function buttonSpec(display: ButtonDisplay, owner: string, where: string): Promise<{ spec: ButtonSpec; assets: AssetFile[] }> {
  if (display.type === "text" || display.icon === null) return { spec: display as ButtonSpec, assets: [] };
  const { ref, asset } = await iconAsset(display.icon, owner, where);
  return { spec: { type: "icon", icon: ref, label: display.label, size: display.size }, assets: [asset] };
}

/** The display a written `ButtonDisplay` reference provides. */
export const providedButton = (written: unknown, ctx: ResourceContext, describe: () => string): Promise<ButtonDisplay> =>
  ctx.resolveRef(written, isButtonDisplay, describe, "Ui.ButtonDisplay").provide();
