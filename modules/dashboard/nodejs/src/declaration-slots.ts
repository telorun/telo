import { isMapping } from "./document-text.js";

/** What a slot of a dashboard's declaration holds: a declaration of this module's own, or what one of another module makes. */
export type SlotContent = "declaration" | "drawing" | "destination" | "presets";

const CELLS = (at: string) => [{ at: `${at}/*/panel`, holds: "declaration" }] as const;

const SLOTS: Readonly<Record<string, readonly { readonly at: string; readonly holds: SlotContent }[]>> = {
  Dashboard: [{ at: "controls/*", holds: "declaration" }, ...CELLS("cells")],
  ChartPanel: [
    { at: "chart", holds: "drawing" },
    { at: "overlays/*/marks/*", holds: "drawing" },
    { at: "to", holds: "destination" },
  ],
  SectionPanel: CELLS("cells"),
  TabsPanel: CELLS("tabs/*/cells"),
  RepeatPanel: [{ at: "panel", holds: "declaration" }],
  DateRangeControl: [{ at: "presets", holds: "presets" }],
};

/** The fields of a declaration of the kind `Dashboards.<kind>`, each slot in them holding what `read` answers for the value at a pointer. */
export async function filledSlots(
  kind: string,
  fields: Readonly<Record<string, unknown>>,
  read: (holds: SlotContent, value: unknown, pointer: string) => Promise<unknown>,
): Promise<Record<string, unknown>> {
  interface Path {
    readonly steps: readonly string[];
    readonly holds: SlotContent;
  }
  const filled = async (value: unknown, paths: readonly Path[], pointer: string): Promise<unknown> => {
    if (value === null || value === undefined || paths.length === 0) return value;
    const slot = paths.find(({ steps }) => steps.length === 0);
    if (slot) return read(slot.holds, value, pointer);
    const below = (step: string) => paths.filter(({ steps }) => steps[0] === step).map(({ steps, holds }) => ({ steps: steps.slice(1), holds }));
    if (Array.isArray(value)) return Promise.all(value.map((item, index) => filled(item, below("*"), `${pointer}/${index}`)));
    if (!isMapping(value)) return value;
    return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, member]) => [key, await filled(member, below(key), `${pointer}/${key}`)] as const)));
  };
  const paths = (SLOTS[kind] ?? []).map(({ at, holds }) => ({ steps: at.split("/"), holds }));
  return (await filled(fields, paths, "")) as Record<string, unknown>;
}
