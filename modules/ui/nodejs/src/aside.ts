import { RuntimeError, type InvokeContext, type ResourceContext } from "@telorun/sdk";
import { buttonSpec, providedButton, type ButtonDisplay, type ButtonSpec } from "./button-display.js";
import { mergeAssets, type AssetFile, type SpecNode } from "./composite.js";
import { deferredBy } from "./delivery-deferred.js";
import { destinationAt, type DestinationSpec } from "./destination.js";
import type { ElementBindings, ElementPlacement } from "./element.js";
import { withoutAbsent, type PlacedFields } from "./element-controller.js";
import { prepareElements } from "./prepared-elements.js";
import { NOTHING } from "./request-failure.js";
import { RequestValues } from "./request-values.js";
import { isStateStore, type StateStoreSpec } from "./state-store.js";
import { isSurface, type SurfaceSpec } from "./surface-spec.js";

/** A `Ui.Aside` as written. A member holding nothing is one left out. */
export interface AsideConfig {
  side?: "start" | "end" | null;
  size?: "sm" | "md" | "lg" | null;
  frame?: "framed" | "flush" | null;
  toggle?: unknown;
  label: unknown;
  collapse?: { collapsed?: boolean | null; state?: KeptStateConfig | null } | null;
  compact?: unknown;
  actions?: AsideActionConfig[] | null;
  content: unknown;
}

/** A `Ui.AsideAction` as written. */
type AsideActionConfig = Omit<PlacedFields, "fill"> & { text: unknown; to: unknown; button: unknown };

/** Where a piece of chrome keeps what the viewer chose, as written. */
export interface KeptStateConfig {
  key: string;
  store: unknown;
}

/** Where a piece of chrome keeps what the viewer chose, as a renderer
 *  receives it; null keeps it in memory. */
export type KeptState = { key: string; store: StateStoreSpec } | null;

/** Everything of an aside as a renderer receives it but what it holds. */
export interface AsideFrame {
  side: "start" | "end" | null;
  size: "sm" | "md" | "lg" | null;
  frame: "framed" | "flush" | null;
  toggle: ButtonSpec;
  label: unknown;
  collapse: { collapsed: boolean; state: KeptState } | null;
  compact: SurfaceSpec | null;
}

/** An aside as a renderer receives it, every member present. */
export interface AsideSpec extends AsideFrame {
  actions: SpecNode[];
  content: SpecNode;
}

/** A kept state as a renderer receives it: its store provided, or null. */
export async function keptState(state: KeptStateConfig | null | undefined, ctx: ResourceContext, describe: () => string): Promise<KeptState> {
  if (state == null) return null;
  return { key: state.key, store: await ctx.resolveRef(state.store, isStateStore, describe, "Ui.StateStore").provide() };
}

/**
 * The one filling of an aside, for a split view and a page layout alike: every
 * member but what it holds: the side, the width, the frame and the compact
 * surface are `null` when left out, for the application to decide; the toggle
 * is a glyph of the look's own, there is no fold, and the toggle's glyph file
 * is served. A compact surface declaring an address or a compact surface
 * of its own is refused: an aside has no address to stand in for, and one
 * level applies.
 */
export async function asideFrame(aside: AsideConfig, ctx: ResourceContext, owner: string, at: string): Promise<{ frame: AsideFrame; assets: AssetFile[] }> {
  const display: ButtonDisplay =
    aside.toggle == null ? { type: "icon", icon: null, label: "hidden", size: null } : await providedButton(aside.toggle, ctx, () => `'${at}.toggle' of ${owner}`);
  const toggle = await buttonSpec(display, owner, `${at}.toggle.icon`);
  const collapse =
    aside.collapse == null
      ? null
      : {
          collapsed: aside.collapse.collapsed ?? false,
          state: await keptState(aside.collapse.state, ctx, () => `'${at}.collapse.state.store' of ${owner}`),
        };
  return {
    frame: {
      side: aside.side ?? null,
      size: aside.size ?? null,
      frame: aside.frame ?? null,
      toggle: toggle.spec,
      label: aside.label,
      collapse,
      compact: await compactSurface(aside.compact, ctx, owner, at),
    },
    assets: toggle.assets,
  };
}

/** An aside prepared once, with everything it holds. */
export interface PreparedAside {
  assets: AssetFile[];
  /** Its content's node is judged; its actions are left to whoever judges what holds the aside. */
  deliver(bindings: ElementBindings, context?: InvokeContext): Promise<AsideSpec>;
}

/** The aside a split view and a page layout both hold, written under `aside`: its frame filled, its actions and content delivered with the holder's. */
export async function prepareAside(aside: AsideConfig, { roots, where: owner }: ElementPlacement, ctx: ResourceContext): Promise<PreparedAside> {
  const { frame, assets } = await asideFrame(aside, ctx, owner, "aside");
  const links: { to: DestinationSpec; button: ButtonSpec }[] = [];
  for (const [index, { to, button }] of (aside.actions ?? []).entries()) {
    const at = `aside.actions[${index}]`;
    const display = await buttonSpec(await providedButton(button, ctx, () => `'${at}.button' of ${owner}`), owner, `${at}.button.icon`);
    assets.push(...display.assets);
    links.push({ to: await destinationAt(to, ctx, () => `'${at}.to' of ${owner}`), button: display.spec });
  }
  const written = new RequestValues((aside.actions ?? []).map(({ to, button, ...fields }) => fields), ctx);
  const content = await prepareElements(aside.content, { at: "/aside/content", roots, where: `${owner} aside.content` }, ctx);
  const computed = ({ request }: ElementBindings) => {
    try {
      return written.for(request);
    } catch (error) {
      throw deferredBy(error, `'aside.actions' of ${owner}`);
    }
  };
  return {
    assets: mergeAssets(assets, content.assets),
    async deliver(bindings, context) {
      const actions = computed(bindings).flatMap(({ when, ...fields }, index) => (when === false ? [] : [{ type: "link", ...withoutAbsent(fields), ...links[index]!, fill: false }]));
      const [held] = await content.deliver(bindings, context);
      return { ...frame, actions, content: held ?? NOTHING };
    },
  };
}

/** The surface an aside becomes: the one written, else `null`, the drawer from the aside's resolved side. */
async function compactSurface(written: unknown, ctx: ResourceContext, owner: string, at: string): Promise<SurfaceSpec | null> {
  if (written == null) return null;
  const surface = await ctx.resolveRef(written, isSurface, () => `'${at}.compact' of ${owner}`, "Ui.ViewportOverlay").provide();
  if (surface.address !== undefined) {
    throw new RuntimeError(
      "ERR_UI_SURFACE_COMPACT_ADDRESSED",
      `${owner}: '${at}.compact' names a compact surface that declares an address. The aside has no address of its own to stand in for: remove 'address' from it.`,
    );
  }
  if (surface.compact !== undefined) {
    throw new RuntimeError(
      "ERR_UI_SURFACE_COMPACT_NESTED",
      `${owner}: '${at}.compact' names a compact surface that declares a compact surface of its own. Only one level applies: remove 'compact' from it.`,
    );
  }
  return surface;
}
