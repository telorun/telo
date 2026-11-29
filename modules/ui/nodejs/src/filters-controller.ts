import { RuntimeError, type ResourceContext, type ResourceInstance, type RuntimeResource, type TextRecord } from "@telorun/sdk";
import { labelsOf, quotedText, sameWritten, type ValueLabel } from "./spec-texts.js";
import type { Provided, SpecNode } from "./composite.js";
import { presentationAt } from "./collection-presentation.js";
import type { AcceptedQuery, Operator } from "./collection-source.js";
import { optionValueMismatch } from "./field-answer.js";
import { abovePlacement, isFilterPlacement } from "./filter-placement.js";
import { fragmentSchema, labelOf, type JsonSchema } from "./model-schema.js";
import { isOptionSource, type OptionSourceSpec } from "./option-source.js";
import { resolveNode, type AuthoredNode } from "./node-resolution.js";
import { controlFits, type Control } from "./control-fit.js";
import { stateSpec, type StateConfig } from "./state-record.js";
import { filledProvided } from "./fill-marking.js";

type Scalar = string | number | boolean;

/** Now moved by `offset` units in the viewer's time zone, resolved in the browser. */
export interface RelativeValue {
  unit: "minute" | "hour" | "day" | "week" | "month" | "year";
  offset: number;
}

/** One value a filter holds. */
export type FilterValue = Scalar | RelativeValue;

/** One filter as listed. A member holding nothing is one left out. */
interface FieldConfig {
  property: string;
  operator: Operator;
  pinned?: boolean;
  control?: Control;
  values?: "all" | "present";
  options?: unknown;
  default?: unknown;
}

interface PresetConfig {
  label: TextRecord;
  search?: string;
  values: { property: string; operator: Operator; value: unknown }[];
}

/** The bar's policy as written. A member holding nothing is one left out. */
interface PolicyConfig {
  placement?: unknown;
  apply?: string;
  state?: StateConfig;
}

/** The bar's search as written. A member holding nothing is one left out. */
interface SearchConfig {
  pinned?: boolean;
  default?: string;
}

type FiltersResource = RuntimeResource & {
  presentation: unknown;
  search?: SearchConfig;
  fields?: FieldConfig[];
  presets?: PresetConfig[];
  policy?: PolicyConfig;
  content: AuthoredNode;
};

export interface FilterField {
  property: string;
  operator: Operator;
  label: TextRecord;
  labels: ValueLabel[];
  schema: JsonSchema;
  pinned: boolean;
  control: Control;
  values: "all" | "present";
  options?: OptionSourceSpec;
  default?: FilterValue[];
}

export interface FilterPreset {
  label: TextRecord;
  search?: string;
  values: { property: string; operator: Operator; value: FilterValue[] }[];
}

/** A declared value as plain data: an integer an expression computed arrives wide. */
const plain = (value: unknown): unknown => (typeof value === "bigint" ? Number(value) : value);

/** Whether one value is of a property's type and one of its `enum`. The type is
 *  judged where the property declares one plain type, as an operator is. */
function valueFits(property: JsonSchema, value: unknown): boolean {
  if (Array.isArray(property.enum) && !property.enum.some((allowed: unknown) => plain(allowed) === value)) return false;
  switch (property.type) {
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return Number.isInteger(value);
    case "number":
      return typeof value === "number";
    default:
      return true;
  }
}

const isRelative = (declared: unknown): declared is RelativeValue =>
  typeof declared === "object" && declared !== null && !Array.isArray(declared);

/** The operators a relative value is compared with. */
const RELATIVE_OPERATORS: readonly Operator[] = ["eq", "gt", "gte", "lt", "lte"];

/** Whether a relative value fits the filter: a `date` or `date-time` property under a comparison. */
const relativeFits = (property: JsonSchema | undefined, operator: Operator): boolean =>
  RELATIVE_OPERATORS.includes(operator) && (property?.format === "date" || property?.format === "date-time");

/** Why a relative value does not fit the filter, in the words a refusal uses. */
const relativeMisfit = (property: string, operator: Operator): string =>
  `a relative value fits a date or date-time filter with eq, gt, gte, lt or lte, not ${property} with ${operator}`;

/** What a filter holds for a declared value — always a list — or nothing when
 *  the filter cannot hold it: a list without `in`, one value with it, a value
 *  its property refuses, or a relative value on a filter that is not a date or
 *  date-time comparison. */
export function heldValues(property: JsonSchema, operator: Operator, declared: unknown): FilterValue[] | undefined {
  if (isRelative(declared)) {
    if (!relativeFits(property, operator)) return undefined;
    return [{ unit: declared.unit, offset: Number(plain(declared.offset)) }];
  }
  if (operator === "absent") return typeof declared === "boolean" ? [declared] : undefined;
  if (Array.isArray(declared) !== (operator === "in")) return undefined;
  const values = [declared].flat().map(plain);
  return values.every((value) => valueFits(property, value)) ? (values as Scalar[]) : undefined;
}

/** Whether a value asks a switch to be off: it is on, or it holds nothing.
 *  A filter under `absent` is entered with a switch whatever its control. */
const switchedOff = (control: Control, operator: Operator, held: FilterValue[]): boolean =>
  (control === "toggle" || operator === "absent") && held.includes(false);

/** Where a field's choices come from, when they are records: its own option
 *  source by field index, else the property's relation. */
export interface FieldChoices {
  overrides: ReadonlyMap<number, OptionSourceSpec>;
  relations: Readonly<Record<string, OptionSourceSpec>>;
}

const NO_CHOICES: FieldChoices = { overrides: new Map(), relations: {} };

/** The filters a bar shows: the ones listed, or every one the collection
 *  accepts, in the order it declares them. The collection's own guards hold
 *  every accepted filter to its model, so a filter it accepts names a declared
 *  property with an operator that fits it. */
export function filterFields(
  schema: JsonSchema,
  query: AcceptedQuery,
  listed: FieldConfig[] | undefined | null,
  owner: string,
  choices: FieldChoices = NO_CHOICES,
): FilterField[] {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const field = ({ property, operator, pinned, control, values }: FieldConfig, index: number | undefined, held?: FilterValue[]): FilterField => {
    const options = (index === undefined ? undefined : choices.overrides.get(index)) ?? choices.relations[property];
    return {
      property,
      operator,
      label: labelOf(property, properties[property]),
      labels: labelsOf(properties[property]),
      schema: properties[property] === undefined ? properties[property] : fragmentSchema(properties[property], schema),
      pinned: pinned === true,
      control: control ?? "auto",
      values: values ?? "all",
      ...(options ? { options } : {}),
      ...(held === undefined ? {} : { default: held }),
    };
  };
  if (!listed) return query.filters.map((filter) => field(filter, undefined));
  return listed.map((config, index) => {
    const { property, operator } = config;
    if (listed.findIndex((other) => other.property === property && other.operator === operator) !== index) {
      throw new RuntimeError(
        "ERR_UI_FILTER_DUPLICATE",
        `${owner}: 'fields[${index}]' lists a property and operator another field already has ('${operator}' on '${property}'). A filter is one property with one operator: remove one of the two.`,
      );
    }
    if (!query.filters.some((filter) => filter.property === property && filter.operator === operator)) {
      throw new RuntimeError(
        "ERR_UI_FILTER_NOT_ACCEPTED",
        `${owner}: 'fields[${index}]' filters by a property and operator the collection does not accept ('${operator}' on '${property}'). Declare the pair under the collection's 'query.filters', or remove this field.`,
      );
    }
    if (config.values === "present" && !query.facets.some((facet) => facet.property === property)) {
      throw new RuntimeError(
        "ERR_UI_FILTER_VALUES_NOT_FACETED",
        `${owner}: 'fields[${index}]' offers only the values present for a property the collection does not facet ('${property}'). Add the property to the collection's 'query.facets', or offer 'all' values.`,
      );
    }
    const override = choices.overrides.get(index);
    if (override && properties[property] && optionValueMismatch(properties[property], override)) {
      throw new RuntimeError(
        "ERR_UI_FILTER_OPTION_VALUE_MISMATCH",
        `${owner}: 'fields[${index}]' offers options whose value is of another type than the property holds ('${property}'). Make the source's 'value' read a property of the property's type, or filter another property.`,
      );
    }
    const control = config.control ?? "auto";
    if (control !== "auto" && control !== "none" && !controlFits(control, properties[property], operator)) {
      throw new RuntimeError(
        "ERR_UI_FILTER_CONTROL_UNSUPPORTED",
        `${owner}: 'fields[${index}]' asks for a control its filter cannot be entered with ('${control}' for '${operator}' on '${property}'): 'select' and 'options' need an 'enum' or a boolean, 'toggle' a boolean with 'eq' or any property under 'absent', 'slider' a number or integer declaring 'minimum' and 'maximum' with 'eq' or a comparison, and 'tags' the 'in' operator.`,
      );
    }
    if (config.default == null) return field(config, index);
    const held = heldValues(properties[property], operator, config.default);
    if (!held && isRelative(config.default)) {
      throw new RuntimeError(
        "ERR_UI_FILTER_DEFAULT_INVALID",
        `${owner}: 'fields[${index}].default' declares a default its filter cannot hold: ${relativeMisfit(property, operator)}.`,
      );
    }
    if (!held || switchedOff(control, operator, held)) {
      throw new RuntimeError(
        "ERR_UI_FILTER_DEFAULT_INVALID",
        `${owner}: 'fields[${index}]' declares a default its filter cannot hold ('${operator}' on '${property}'): a value that is not of the property's type or not one of its 'enum', a list without the 'in' operator, a single value with it, anything but 'true' under 'absent', or 'false' for a filter entered with a 'toggle', which holds true or nothing.`,
      );
    }
    return field(config, index, held);
  });
}

/** Whether the bar has a search: it wrote one, or it left `fields` and
 *  `search` out over a collection declaring one. */
export const barSearches = (search: SearchConfig | undefined | null, listed: FieldConfig[] | undefined | null, query: AcceptedQuery): boolean =>
  search != null || (!listed && query.search !== undefined);

/** The presets as a renderer receives them, each value a list. */
export function filterPresets(
  fields: FilterField[],
  declared: PresetConfig[] | undefined,
  owner: string,
  searches = false,
): FilterPreset[] {
  return (declared ?? []).map((preset, index) => {
    if (preset.search != null && !searches) {
      throw new RuntimeError(
        "ERR_UI_FILTER_SEARCH_UNDECLARED",
        `${owner}: 'presets[${index}]' sets a search, but the bar has none. Write 'search' on the bar, or remove the preset's 'search'.`,
      );
    }
    if (declared?.findIndex((other) => sameWritten(other.label, preset.label)) !== index) {
      throw new RuntimeError(
        "ERR_UI_FILTER_PRESET_LABEL_DUPLICATE",
        `${owner}: 'presets[${index}]' has the label of another preset (${quotedText(preset.label)}). A preset is chosen by its label: give each its own.`,
      );
    }
    const values = preset.values.map(({ property, operator, value }, at) => {
      const shown = fields.find((field) => field.property === property && field.operator === operator);
      if (!shown) {
        throw new RuntimeError(
          "ERR_UI_FILTER_PRESET_UNKNOWN_FILTER",
          `${owner}: 'presets[${index}]' sets a property and operator the bar does not show ('${operator}' on '${property}'). Name a pair listed under 'fields', or one the collection accepts when 'fields' is left out.`,
        );
      }
      const held = heldValues(shown.schema, operator, value);
      if (!held && isRelative(value)) {
        throw new RuntimeError(
          "ERR_UI_FILTER_PRESET_VALUE_INVALID",
          `${owner}: 'presets[${index}].values[${at}].value' sets a value its filter cannot hold: ${relativeMisfit(property, operator)}.`,
        );
      }
      if (!held || switchedOff(shown.control, operator, held)) {
        throw new RuntimeError(
          "ERR_UI_FILTER_PRESET_VALUE_INVALID",
          `${owner}: 'presets[${index}]' sets a value its filter cannot hold ('${operator}' on '${property}'): one that is not of the property's type or not one of its 'enum', a list without the 'in' operator, a single value with it, anything but 'true' under 'absent', or 'false' for a filter entered with a 'toggle', which holds true or nothing.`,
        );
      }
      return { property, operator, value: held };
    });
    return { label: preset.label, ...(preset.search != null ? { search: preset.search } : {}), values };
  });
}

class Filters implements ResourceInstance {
  constructor(
    private readonly resource: FiltersResource,
    private readonly ctx: ResourceContext,
  ) {}

  async provide(): Promise<Provided> {
    const owner = `Ui.Filters '${this.resource.metadata.name}'`;
    const { basePath, collection, relations } = await presentationAt(this.resource.presentation, this.ctx, owner);
    const schema = collection.model;
    const overrides = new Map<number, OptionSourceSpec>();
    for (const [index, config] of (this.resource.fields ?? []).entries()) {
      if (config.options == null) continue;
      const source = this.ctx.resolveRef(config.options, isOptionSource, () => `'fields[${index}].options' of ${owner}`, "Ui.OptionSource");
      overrides.set(index, await source.provide());
    }
    const fields = filterFields(schema, collection.query, this.resource.fields, owner, { overrides, relations });
    if (this.resource.search != null && collection.query.search === undefined) {
      throw new RuntimeError(
        "ERR_UI_FILTER_SEARCH_UNDECLARED",
        `${owner}: 'search' searches, but the collection declares no 'query.search'. Declare the properties a search reads under the collection's 'query.search', or remove 'search'.`,
      );
    }
    const searches = barSearches(this.resource.search, this.resource.fields, collection.query);
    const presets = filterPresets(fields, this.resource.presets, owner, searches);
    const content = await resolveNode(this.resource.content, this.ctx, `${owner} content`);
    // Filters over nothing are nothing.
    if (!content?.node) return { assets: [] };
    const policy = this.resource.policy ?? {};
    const placement =
      policy.placement === undefined
        ? abovePlacement()
        : await this.ctx
            .resolveRef(policy.placement, isFilterPlacement, () => `'policy.placement' of ${owner}`, "Ui.FilterPlacement")
            .provide();
    const shown = fields.map((field) => field.property);
    const state = await stateSpec(policy.state, searches ? ["search", ...shown] : shown, schema, this.ctx, owner, "policy.state", "filter");
    const node: SpecNode = {
      type: "filters",
      basePath,
      fields,
      content: content.node,
      ...(searches ? { search: { pinned: this.resource.search?.pinned ?? false, default: this.resource.search?.default ?? null } } : {}),
      placement,
      apply: policy.apply ?? "commit",
      state,
      presets,
    };
    return filledProvided({ node, assets: content.assets });
  }
}

export async function create(resource: FiltersResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new Filters(resource, ctx);
}
