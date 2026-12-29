import { RuntimeError, type ResourceContext, type ResourceInstance, type RuntimeResource, type TextRecord } from "@telorun/sdk";
import { finerThanDay, presetOpenEnded, type Day, type Period, type RangeLength, type WeekStart } from "./date-ranges.js";
import { isStateStore, type StateStoreSpec } from "./state-store.js";
import { isSurface, drawerSpec, popoverSpec, type SurfaceSpec } from "./surface-spec.js";

/** A bound as a renderer receives it: a day, a period with its offset, or null for an open end. */
export type PresetBoundSpec = Day | { period: Period; offset: number } | null;

export interface DateRangePresetSpec {
  name: string;
  label: TextRecord;
  from: PresetBoundSpec;
  to: PresetBoundSpec;
}

/** `Ui.DateRangePresetsSpec`: the presets as a renderer receives them, every default filled. */
export interface DateRangePresetsSpec {
  items: DateRangePresetSpec[];
  default: string | null;
  initialPins: string[];
  weekStart: WeekStart;
  state: { key: string; store: StateStoreSpec } | null;
}

export interface DateRangePresetsInstance {
  provide(): Promise<DateRangePresetsSpec>;
}

export function isDateRangePresets(candidate: unknown): candidate is DateRangePresetsInstance {
  return typeof (candidate as DateRangePresetsInstance | null)?.provide === "function";
}

type WrittenBound = Day | { period: Period; offset?: number | bigint | null } | null | undefined;

type DateRangePresetsResource = RuntimeResource & {
  items: { name: string; label: TextRecord; from?: WrittenBound; to?: WrittenBound }[];
  default?: string | null;
  initialPins?: string[] | null;
  weekStart?: WeekStart | null;
  state?: { key: string; store: unknown } | null;
};

const boundSpec = (bound: WrittenBound): PresetBoundSpec =>
  bound == null ? null : typeof bound === "string" ? bound : { period: bound.period, offset: Number(bound.offset ?? 0) };

/** Whether a preset ends before it starts, by what its bounds say alone: two
 *  days in the wrong order, or two bounds of one period with the later offset first. */
function reversed(from: PresetBoundSpec, to: PresetBoundSpec): boolean {
  if (from === null || to === null) return false;
  if (typeof from === "string" && typeof to === "string") return from > to;
  return typeof from === "object" && typeof to === "object" && from.period === to.period && from.offset > to.offset;
}

/** What the presets are declared with that no control could use: two items of
 *  one name, an item ending before it starts, a default or a pin naming no item. */
function presetsProblems(spec: DateRangePresetsSpec, owner: string): RuntimeError | undefined {
  const names = spec.items.map((item) => item.name);
  const duplicate = names.findIndex((name, index) => names.indexOf(name) !== index);
  if (duplicate >= 0) {
    return new RuntimeError(
      "ERR_UI_DATE_RANGE_PRESET_NAME_DUPLICATE",
      `${owner}: 'items[${duplicate}]' has the name of another preset ('${names[duplicate]}'). A control holds a preset by its name: give each its own.`,
    );
  }
  const backwards = spec.items.findIndex((item) => reversed(item.from, item.to));
  if (backwards >= 0) {
    return new RuntimeError(
      "ERR_UI_DATE_RANGE_PRESET_REVERSED",
      `${owner}: 'items[${backwards}]' ends before it starts ('${names[backwards]}'): its 'from' is a later day, or a later period of the same kind, than its 'to'. Swap the two.`,
    );
  }
  const unknown = [spec.default, ...spec.initialPins].find((name) => name !== null && !names.includes(name));
  if (unknown !== undefined) {
    return new RuntimeError(
      "ERR_UI_DATE_RANGE_PRESET_UNKNOWN",
      `${owner}: starts at, or pins, a preset it does not hold ('${unknown}'). Name only its 'items' in 'default' and 'initialPins'.`,
    );
  }
  return undefined;
}

export const DateRangePresetsController = {
  async create(resource: DateRangePresetsResource, ctx: ResourceContext): Promise<ResourceInstance> {
    const owner = `Ui.DateRangePresets '${resource.metadata.name}'`;
    const items = resource.items.map(({ name, label, from, to }) => ({ name, label, from: boundSpec(from), to: boundSpec(to) }));
    const state = resource.state ?? null;
    const spec: DateRangePresetsSpec = {
      items,
      default: resource.default ?? null,
      initialPins: resource.initialPins ?? items.map((item) => item.name),
      weekStart: resource.weekStart ?? "monday",
      state:
        state === null
          ? null
          : {
              key: state.key,
              store: await ctx.resolveRef(state.store, isStateStore, () => `'state.store' of ${owner}`, "Ui.StateStore").provide(),
            },
    };
    // Refused when first read, as an option source is.
    const refused = presetsProblems(spec, owner);
    return {
      provide: async () => {
        if (refused) throw refused;
        return spec;
      },
    };
  },
};

/** The keys a date range field and a date range filter share, as declared. A
 *  member holding nothing is one left out. */
export interface DateRangeEntryConfig {
  presets?: unknown;
  default?: string | null;
  maximumLength?: RangeLength | { unit: RangeLength["unit"]; count: number | bigint } | null;
  warnLongerThan?: RangeLength | { unit: RangeLength["unit"]; count: number | bigint } | null;
  weekNumbers?: boolean | null;
  surface?: unknown;
}

/** Why a range entry cannot start where it says. */
export interface DateRangeEntryProblem {
  code: string;
  message: string;
}

/** The members a range entry's spec carries, every default filled. */
export interface DateRangeEntrySpec {
  presets: DateRangePresetsSpec | null;
  default: string | null;
  maximumLength?: RangeLength;
  warnLongerThan?: RangeLength;
  weekNumbers: boolean;
  surface: SurfaceSpec;
}

/** Where a range opens when its entry names no surface: a popover below the
 *  control, a drawer from the bottom on a narrow viewport. */
export const rangeSurface = (): SurfaceSpec => ({ ...popoverSpec(), compact: drawerSpec({ side: "bottom" }) });

const length = (written: DateRangeEntryConfig["maximumLength"]): RangeLength | undefined =>
  written == null ? undefined : { unit: written.unit, count: Number(written.count) };

/** A range entry's spec, its presets and surface provided. */
export async function dateRangeEntrySpec(entry: DateRangeEntryConfig, ctx: ResourceContext, owner: string): Promise<DateRangeEntrySpec> {
  const presets =
    entry.presets == null
      ? null
      : await ctx.resolveRef(entry.presets, isDateRangePresets, () => `'presets' of ${owner}`, "Ui.DateRangePresets").provide();
  const surface =
    entry.surface == null ? rangeSurface() : await ctx.resolveRef(entry.surface, isSurface, () => `'surface' of ${owner}`, "Ui.Overlay").provide();
  const maximumLength = length(entry.maximumLength);
  const warnLongerThan = length(entry.warnLongerThan);
  return {
    presets,
    default: entry.default ?? null,
    ...(maximumLength ? { maximumLength } : {}),
    ...(warnLongerThan ? { warnLongerThan } : {}),
    weekNumbers: entry.weekNumbers ?? false,
    surface,
  };
}

/** What a range entry cannot offer or start at: a preset finer than a day over a
 *  property holding days, a `default` its presets do not hold, or one with an
 *  open end beside `maximumLength`, never available. */
export function dateRangeEntryProblems(spec: DateRangeEntrySpec, format: "date" | "date-time" | undefined): DateRangeEntryProblem[] {
  const finer = format === "date" ? spec.presets?.items.find(finerThanDay) : undefined;
  if (finer) {
    return [
      {
        code: "UI_DATE_RANGE_PRESET_FINER_THAN_DAY",
        message: `offers a preset counted in minutes or hours ('${finer.name}') over a property that holds days. Give the property 'format: date-time', or name presets of days.`,
      },
    ];
  }
  if (spec.default === null) return [];
  const preset = spec.presets?.items.find((item) => item.name === spec.default);
  if (!preset) {
    return [
      {
        code: "UI_DATE_RANGE_PRESET_UNKNOWN",
        message: `starts at a preset its 'presets' do not hold ('${spec.default}'). Name one of their 'items', or remove 'default'.`,
      },
    ];
  }
  if (spec.maximumLength && presetOpenEnded(preset)) {
    return [
      {
        code: "UI_DATE_RANGE_DEFAULT_UNAVAILABLE",
        message: `starts at a preset with an open end beside 'maximumLength', which is never available ('${spec.default}'). Name a preset with both ends, or remove 'default'.`,
      },
    ];
  }
  return [];
}
