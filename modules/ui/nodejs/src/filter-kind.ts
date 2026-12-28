import type { ResourceContext, ResourceInstance, RuntimeResource } from "@telorun/sdk";
import type { Operator } from "./collection-endpoint.js";
import { dateRangeEntryProblems, dateRangeEntrySpec, type DateRangeEntryConfig, type DateRangeEntrySpec } from "./date-range-presets.js";
import type { FieldProblem } from "./field-answer.js";
import { fragmentSchema, labelOf, type JsonSchema } from "./model-schema.js";
import type { SpecText } from "./spec-texts.js";

/** One property and operator a filter sends. */
export interface FilterSend {
  property: string;
  operator: Operator;
}

/** A range of days as a renderer receives it: the `dateRange` entry of a bar. */
export type DateRangeFilterSpec = {
  type: "dateRange";
  property: string;
  label: SpecText;
  schema: JsonSchema;
  format: "date" | "date-time";
  pinned: boolean;
} & DateRangeEntrySpec;

/** An entry of a bar a filter kind answers: one `Ui.SpecNode` `KindFilter` branch. */
export type KindFilterSpec = DateRangeFilterSpec;

/** What a `Ui.Filter` answers for a model: `spec` exactly when `problems` is empty. */
export interface FilterAnswer {
  property: string;
  sends: FilterSend[];
  problems: FieldProblem[];
  spec?: KindFilterSpec;
}

/** What a bar hands a filter kind: its model, and every value its presets set
 *  on the kind's property through an entry without `operator`, in preset order. */
export interface FilterInputs {
  model: JsonSchema;
  presetValues: (string | number | boolean)[];
}

/** Anything a bar's `fields` entry that is not a property and operator holds. */
export interface FilterInstance {
  invoke(inputs: FilterInputs): Promise<FilterAnswer>;
}

export function isFilter(candidate: unknown): candidate is FilterInstance {
  return typeof (candidate as FilterInstance | null)?.invoke === "function";
}

type DateRangeFilterResource = RuntimeResource & DateRangeEntryConfig & { property: string; pinned?: boolean | null };

/** The format a range of days is sent in over a property, or nothing when it filters none. */
const rangeFormat = (property: JsonSchema | undefined): "date" | "date-time" | undefined =>
  property?.format === "date" || property?.format === "date-time" ? property.format : undefined;

export const DateRangeFilterController = {
  async create(resource: DateRangeFilterResource, ctx: ResourceContext): Promise<ResourceInstance> {
    const name = resource.property;
    return {
      async invoke({ model, presetValues }: FilterInputs): Promise<FilterAnswer> {
        const properties = (model?.properties ?? {}) as Record<string, JsonSchema>;
        const property = Object.hasOwn(properties, name) ? properties[name] : undefined;
        const format = rangeFormat(property);
        const entry = await dateRangeEntrySpec(resource, ctx, `Ui.DateRangeFilter '${resource.metadata.name}'`);
        const problems: FieldProblem[] = [];
        if (!format) {
          problems.push({
            code: "UI_DATE_RANGE_PROPERTY_INVALID",
            message: `filters a property that is neither a 'date' nor a 'date-time' ('${name}'): a range of days filters a property declaring one of those formats.`,
          });
        }
        problems.push(...dateRangeEntryProblems(entry, format));
        const unnamed = presetValues.find((value) => typeof value !== "string" || !entry.presets?.items.some((item) => item.name === value));
        if (unnamed !== undefined) {
          problems.push({
            code: "UI_FILTER_PRESET_VALUE_INVALID",
            message: `is set by a preset of the bar to a value its presets lack ('${String(unnamed)}'): a range is set to the name of one of its presets' items, and one with no presets is set by no preset. Name an item of its 'presets', or remove the preset's value.`,
          });
        }
        if (!format || problems.length > 0) return { property: name, sends: [], problems };
        return {
          property: name,
          sends: [
            { property: name, operator: "gte" },
            { property: name, operator: format === "date" ? "lte" : "lt" },
          ],
          problems,
          spec: {
            type: "dateRange",
            property: name,
            label: labelOf(name, property),
            schema: fragmentSchema(property!, model),
            format,
            pinned: resource.pinned === true,
            ...entry,
          },
        };
      },
    };
  },
};
