import { SpecWalker, type SpecSchemas } from "./spec-translation.js";
import { dialogSpec, drawerSpec } from "./surface-spec.js";

/** A control step, as `Ui.Size` spells it. */
export type SizeStep = "xs" | "sm" | "md" | "lg" | "xl";

/** How wide content is drawn, as `Ui.PageWidth` spells it. */
export type PageWidth = "contained" | "full";

type Frame = "framed" | "flush";
type RowActionsDisplay = "auto" | "inline" | "menu";
type Side = "start" | "end";
type SurfaceWidth = "sm" | "md" | "lg" | "full";
type Width = "sm" | "md" | "lg";

interface Sized {
  size?: SizeStep | null;
}

/** The application's `defaults`, as the `Ui.Defaults` shape writes it. */
export interface ApplicationDefaults {
  size?: SizeStep | null;
  elements?: {
    button?: Sized;
    badge?: Sized;
    menu?: Sized;
    tabs?: Sized;
    markdown?: Sized;
    form?: Sized;
    prompt?: Sized;
    filters?: Sized;
    chat?: Sized;
    navigationPane?: Sized;
    listing?: Sized & { rowActionsDisplay?: RowActionsDisplay | null; show?: { count?: boolean | null } | null };
    list?: Sized & { rowActionsDisplay?: RowActionsDisplay | null };
    listLayout?: { frame?: Frame | null };
    cardLayout?: { size?: Width | null };
    dialog?: { size?: SurfaceWidth | null };
    drawer?: { side?: "start" | "end" | "top" | "bottom" | null; size?: SurfaceWidth | null };
    panel?: { side?: Side | null; size?: Width | null };
    popover?: { side?: "top" | "bottom" | "start" | "end" | null; align?: "start" | "center" | "end" | null };
    aside?: { side?: Side | null; size?: Width | null; frame?: Frame | null };
    time?: { relative?: boolean | null };
    page?: { width?: PageWidth | null };
  } | null;
}

/** The elements whose `size` is a control step, by the name `Ui.Defaults` gives each. */
export const SIZED_ELEMENTS = [
  "button",
  "badge",
  "menu",
  "tabs",
  "markdown",
  "form",
  "prompt",
  "filters",
  "chat",
  "navigationPane",
  "listing",
  "list",
] as const;

export type SizedElement = (typeof SIZED_ELEMENTS)[number];

/** Where every size chain ends. */
export const DEFAULT_SIZE: SizeStep = "md";

/** Where the page width chain ends. */
export const DEFAULT_PAGE_WIDTH: PageWidth = "full";

/**
 * What a member of an element's entry takes when neither the element nor the
 * application says: the `default:` the `Ui.Defaults` shape documents, which a
 * test holds equal.
 */
export const ELEMENT_DEFAULTS = {
  listing: { rowActionsDisplay: "auto", show: { count: true } },
  list: { rowActionsDisplay: "auto" },
  listLayout: { frame: "framed" },
  cardLayout: { size: "md" },
  dialog: { size: "md" },
  drawer: { side: "end", size: "md" },
  panel: { side: "end", size: "md" },
  popover: { side: "bottom", align: "start" },
  aside: { side: "start", size: "md", frame: "flush" },
  time: { relative: false },
  page: { width: DEFAULT_PAGE_WIDTH },
} as const;

type ElementDefaults = typeof ELEMENT_DEFAULTS;

const read = (from: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((value, key) => (value == null ? undefined : (value as Record<string, unknown>)[key]), from);

/**
 * The one reading of a control step: the element's own `size`, else the step
 * of the holder drawing it as a part (a listing's toolbar, a chat's button
 * displays), else `defaults.elements.<element>.size`, else `defaults.size`,
 * else `md`. A value holding nothing counts as omitted.
 */
export function resolvedSize(
  own: SizeStep | null | undefined,
  holder: SizeStep | null | undefined,
  element: SizedElement,
  defaults: ApplicationDefaults | null | undefined,
): SizeStep {
  return own ?? holder ?? defaults?.elements?.[element]?.size ?? defaults?.size ?? DEFAULT_SIZE;
}

/**
 * The one reading of every other member: its own value, else
 * `defaults.elements.<element>.<member>`, else the documented default. `member`
 * is the element's own key path (`show.count`).
 */
export function resolvedMember<E extends keyof ElementDefaults>(
  element: E,
  member: string,
  own: unknown,
  defaults: ApplicationDefaults | null | undefined,
): unknown {
  return own ?? read(defaults?.elements?.[element], member) ?? read(ELEMENT_DEFAULTS[element], member);
}

/** The width of a page or a layout: its own, else `defaults.elements.page.width`, else `full`. */
export function resolvedPageWidth(own: PageWidth | null | undefined, defaults: ApplicationDefaults | null | undefined): PageWidth {
  return resolvedMember("page", "width", own, defaults) as PageWidth;
}

/** The dialog an opened page falls back on when nothing names a surface, resolved against `defaults`. */
export function fallbackSurface(defaults: ApplicationDefaults | null | undefined): Record<string, unknown> {
  return filled(dialogSpec(), defaults);
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isStep = (value: unknown): value is SizeStep => typeof value === "string" && ["xs", "sm", "md", "lg", "xl"].includes(value);

/** A member of a spec holding nothing, as a controller leaves it for the application to fill. */
const unset = (value: unknown): boolean => value === null || value === undefined;

/** The element a node's `type` names, where its `size` is a control step. */
const SIZED_NODES: Readonly<Record<string, SizedElement>> = {
  badge: "badge",
  menu: "menu",
  tabs: "tabs",
  markdown: "markdown",
  list: "list",
  listing: "listing",
  form: "form",
  filters: "filters",
  chat: "chat",
  navbar: "navigationPane",
  "navigation-column": "navigationPane",
};

/**
 * `value`, a page's or layout's document or any part of one, with every
 * member a controller left `null` for the application filled from `defaults`:
 * each sized element's `size` along its chain, a surface's, an aside's and a
 * layout's placement and width, a listing's row actions and count, a time's
 * `relative`, and the drawer an aside without a `compact` becomes. A document
 * with nothing left `null` is returned equal.
 *
 * The document is read as the shape `Ui.SpecNode` declares at `shape` (the
 * node itself by default; `/$defs/Aside` for an aside), so only a position the
 * schema types as a spec is filled: a component's props, a binding's value, a
 * model, a row and a label are author data and are never entered.
 */
export function resolved(
  value: unknown,
  defaults: ApplicationDefaults | null | undefined,
  schemas: SpecSchemas,
  shape = "",
): unknown {
  const walker = new SpecWalker(schemas, { before: (spec) => filled(spec, defaults) });
  return Array.isArray(value) ? value.map((item) => walker.node(item, shape)) : walker.node(value, shape);
}

/** A button display: its own step, else the holder's when the holder draws it, else the button element's chain. */
function buttonWalk(button: unknown, defaults: ApplicationDefaults | null | undefined, holder: SizeStep | undefined): unknown {
  if (!isObject(button) || !unset(button.size)) return button;
  return { ...button, size: resolvedSize(null, holder, "button", defaults) };
}

/** `spec` with the members of its own kind that hold nothing filled, its parts left to the walk. */
function filled(spec: Json, defaults: ApplicationDefaults | null | undefined): Json {
  const type = spec.type;
  const out: Json = { ...spec };
  const fill = (member: string, element: keyof ElementDefaults, path = member) => {
    if (unset(out[member])) out[member] = resolvedMember(element, path, null, defaults);
  };
  // A surface: found by the dismissal every one of them carries.
  if (typeof type === "string" && isObject(spec.dismiss) && ["dialog", "drawer", "popover", "panel"].includes(type)) {
    const element = type as "dialog" | "drawer" | "popover" | "panel";
    for (const member of Object.keys(ELEMENT_DEFAULTS[element])) if (member in spec) fill(member, element);
    return out;
  }
  // A layout drawing records: found by its read plan.
  if (typeof type === "string" && isObject(spec.reads) && (type === "list" || type === "cards")) {
    if (type === "list") fill("frame", "listLayout");
    else fill("size", "cardLayout");
    return out;
  }
  // An aside: found by its toggle and frame.
  if ("toggle" in spec && "frame" in spec && "side" in spec && "compact" in spec) {
    fill("side", "aside");
    fill("size", "aside");
    fill("frame", "aside");
    if (spec.compact === null || spec.compact === undefined) {
      out.compact = drawerSpec({ side: out.side as string, size: resolvedMember("drawer", "size", null, defaults) as string });
    }
    return withButtons(out, defaults);
  }
  // A prompt: found by its entries.
  if (!("type" in spec) && "schema" in spec && "fields" in spec && "groups" in spec) {
    if (unset(out.size)) out.size = resolvedSize(null, null, "prompt", defaults);
    return out;
  }
  // A node.
  if (typeof type !== "string" || typeof spec.fill !== "boolean") return out;
  const element = SIZED_NODES[type];
  if (element !== undefined && unset(out.size)) out.size = resolvedSize(null, null, element, defaults);
  if (type === "listing") {
    fill("rowActionsDisplay", "listing");
    const show = isObject(out.show) ? { ...out.show } : {};
    if (unset(show.count)) show.count = resolvedMember("listing", "show.count", null, defaults);
    out.show = show;
  } else if (type === "list") {
    fill("rowActionsDisplay", "list");
    if (Array.isArray(out.columns)) {
      out.columns = out.columns.map((column: unknown) =>
        isObject(column) && column.type === "time" && unset(column.relative)
          ? { ...column, relative: resolvedMember("time", "relative", null, defaults) }
          : column,
      );
    }
  } else if (type === "time") fill("relative", "time");
  else if (type === "chat" && isObject(out.buttons)) {
    // A chat draws its button displays itself, so they follow its step.
    const step = isStep(out.size) ? out.size : undefined;
    out.buttons = Object.fromEntries(Object.entries(out.buttons).map(([name, button]) => [name, buttonWalk(button, defaults, step)]));
  }
  return withButtons(out, defaults);
}

/** The button displays a node or an aside draws itself, which take the button element's chain. */
function withButtons(spec: Json, defaults: ApplicationDefaults | null | undefined): Json {
  for (const key of ["button", "toggle"]) {
    const member = spec[key];
    if (isObject(member) && (member.type === "text" || member.type === "icon")) spec[key] = buttonWalk(member, defaults, undefined);
  }
  return spec;
}
