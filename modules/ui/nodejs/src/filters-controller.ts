import { getRefIdentity, RuntimeError, type ResourceContext, type ResourceInstance, type RuntimeResource, type TextRecord } from "@telorun/sdk";
import { labelsOf, quotedText, sameWritten, type ValueLabel } from "./spec-texts.js";
import { ResolvedOnce, type Resolved, type SpecNode } from "./composite.js";
import { sourceAt } from "./collection-source.js";
import type { AcceptedQuery, Operator } from "./collection-endpoint.js";
import { optionValueMismatch } from "./field-answer.js";
import { isFilter, type FilterAnswer, type KindFilterSpec } from "./filter-kind.js";
import { abovePlacement, isFilterPlacement } from "./filter-placement.js";
import { fragmentSchema, labelOf, type JsonSchema } from "./model-schema.js";
import { isOptionSource, type OptionSourceSpec } from "./option-source.js";
import type { RootSchemas } from "./element.js";
import { resolveElements } from "./prepared-elements.js";
import { controlFits, type Control } from "./control-fit.js";
import { stateSpec, type StateConfig } from "./state-record.js";
import { referenceOf } from "./address-spec.js";
import type { RelativeValue } from "./relative-values.js";

type Scalar = string | number | boolean;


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

/** The entry standing for every accepted filter no other entry covers. */
const OTHER_FILTERS = "*";

/** A `fields` entry: a property and operator, a filter kind's instance, or `*`. */
type ListedEntry = FieldConfig | unknown;

/** Whether a `fields` entry is a property and operator rather than a filter kind. */
const isPlainEntry = (entry: ListedEntry): entry is FieldConfig =>
  typeof entry === "object" && entry !== null && !getRefIdentity(entry) && typeof (entry as FieldConfig).operator === "string";

interface PresetConfig {
  label: TextRecord;
  search?: string;
  /** With `operator`, a plain filter's value; without, a filter kind's. */
  values: { property: string; operator?: Operator | null; value: unknown }[];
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
  source: unknown;
  search?: SearchConfig;
  fields?: ListedEntry[];
  presets?: PresetConfig[];
  policy?: PolicyConfig;
  content: unknown;
  size?: string | null;
};

/** A plain filter as a renderer receives it: the `value` entry of a bar. */
export interface FilterField {
  type: "value";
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

/** One entry of a bar's `fields` as a renderer receives it. */
export type BarFilterSpec = FilterField | KindFilterSpec;

export interface FilterPreset {
  label: TextRecord;
  search?: string;
  values: ({ property: string; operator: Operator; value: FilterValue[] } | { property: string; value: FilterValue[] })[];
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
 *  source by field index, else the property's relation; and what each filter
 *  kind answered, by field index. */
export interface FieldChoices {
  overrides: ReadonlyMap<number, OptionSourceSpec>;
  relations: Readonly<Record<string, OptionSourceSpec>>;
  answers?: ReadonlyMap<number, FilterAnswer>;
}

const NO_CHOICES: FieldChoices = { overrides: new Map(), relations: {} };

const COMPARISONS: readonly Operator[] = ["gt", "gte", "lt", "lte"];

/** What a listed filter claims: its property and operator, or a filter kind's property. */
type Claim = { property: string; operator?: Operator };

/** Whether two claims collide: one pair twice, two filter kinds over one
 *  property, or a filter kind beside a comparison on its property. */
const collides = (one: Claim, other: Claim): "pair" | "kind" | undefined => {
  if (one.property !== other.property) return undefined;
  if (one.operator !== undefined && other.operator !== undefined) return one.operator === other.operator ? "pair" : undefined;
  const plain = one.operator ?? other.operator;
  return plain === undefined || COMPARISONS.includes(plain) ? "kind" : undefined;
};

/** The entry a filter kind answered, held to the collection: its own problems
 *  first, then every pair it sends. */
function kindSpec(answer: FilterAnswer | undefined, query: AcceptedQuery, at: string): KindFilterSpec {
  if (!answer) throw new Error(`${at} is a filter kind no answer was asked of`);
  const problem = answer.problems[0];
  if (problem) throw new RuntimeError(`ERR_${problem.code}`, `${at} ${problem.message}`);
  const refused = answer.sends.find((sent) => !query.filters.some((filter) => filter.property === sent.property && filter.operator === sent.operator));
  if (refused) {
    throw new RuntimeError(
      "ERR_UI_FILTER_NOT_ACCEPTED",
      `${at} sends a property and operator the collection does not accept ('${refused.operator}' on '${refused.property}'). Declare the pair under the collection's 'query.filters', or remove this field.`,
    );
  }
  if (!answer.spec) {
    throw new RuntimeError(
      "ERR_OUTPUT_INVALID",
      `${at} answered no filter for '${answer.property}' and named no problem. A filter answers an entry whenever it can filter its property.`,
    );
  }
  return answer.spec;
}

/** The filters a bar shows: the ones listed — `*` standing for every other one
 *  the collection accepts — or every one, in the order it declares them. The collection's own guards hold
 *  every accepted filter to its model, so a filter it accepts names a declared
 *  property with an operator that fits it. */
export function filterFields(
  schema: JsonSchema,
  query: AcceptedQuery,
  listed: ListedEntry[] | undefined | null,
  owner: string,
  choices: FieldChoices = NO_CHOICES,
): BarFilterSpec[] {
  const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
  const field = ({ property, operator, pinned, control, values }: FieldConfig, index: number | undefined, held?: FilterValue[]): FilterField => {
    const options = (index === undefined ? undefined : choices.overrides.get(index)) ?? choices.relations[property];
    return {
      type: "value",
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
  const rest = listed.indexOf(OTHER_FILTERS);
  if (listed.lastIndexOf(OTHER_FILTERS) !== rest) {
    throw new RuntimeError(
      "ERR_UI_FILTER_DUPLICATE",
      `${owner}: 'fields[${listed.lastIndexOf(OTHER_FILTERS)}]' writes '*' a second time. It already stands for every other filter: remove one of the two.`,
    );
  }
  // A pair another entry lists is covered, and so are the comparisons of a property a filter kind filters.
  const covered = ({ property, operator }: Claim): boolean =>
    listed.some((entry, index) =>
      isPlainEntry(entry)
        ? entry.property === property && entry.operator === operator
        : entry !== OTHER_FILTERS && operator !== undefined && COMPARISONS.includes(operator) && choices.answers?.get(index)?.property === property,
    );
  const claims: Claim[] = [];
  return listed.flatMap((entry, index) => {
    if (entry === OTHER_FILTERS) return query.filters.filter((filter) => !covered(filter)).map((filter) => field(filter, undefined));
    const at = `${owner}: 'fields[${index}]'`;
    const claim: Claim = isPlainEntry(entry)
      ? { property: entry.property, operator: entry.operator }
      : { property: choices.answers?.get(index)?.property ?? "" };
    const collision = claims.map((other) => collides(claim, other)).find((found) => found !== undefined);
    if (collision === "pair") {
      throw new RuntimeError(
        "ERR_UI_FILTER_DUPLICATE",
        `${at} lists a property and operator another field already has ('${claim.operator}' on '${claim.property}'). A filter is one property with one operator: remove one of the two.`,
      );
    }
    if (collision === "kind") {
      throw new RuntimeError(
        "ERR_UI_FILTER_DUPLICATE",
        `${at} filters a property with a filter kind beside another filter kind or a 'gt', 'gte', 'lt' or 'lte' filter on it ('${claim.property}'). A filter kind owns its property's comparisons: remove one of the two.`,
      );
    }
    claims.push(claim);
    if (!isPlainEntry(entry)) return kindSpec(choices.answers?.get(index), query, at);
    const config = entry;
    const { property, operator } = config;
    if (!query.filters.some((filter) => filter.property === property && filter.operator === operator)) {
      throw new RuntimeError(
        "ERR_UI_FILTER_NOT_ACCEPTED",
        `${at} filters by a property and operator the collection does not accept ('${operator}' on '${property}'). Declare the pair under the collection's 'query.filters', or remove this field.`,
      );
    }
    if (config.values === "present" && !query.facets.some((facet) => facet.property === property)) {
      throw new RuntimeError(
        "ERR_UI_FILTER_VALUES_NOT_FACETED",
        `${at} offers only the values present for a property the collection does not facet ('${property}'). Add the property to the collection's 'query.facets', or offer 'all' values.`,
      );
    }
    const override = choices.overrides.get(index);
    if (override && properties[property] && optionValueMismatch(properties[property], override)) {
      throw new RuntimeError(
        "ERR_UI_FILTER_OPTION_VALUE_MISMATCH",
        `${at} offers options whose value is of another type than the property holds ('${property}'). Make the source's 'value' read a property of the property's type, or filter another property.`,
      );
    }
    const control = config.control ?? "auto";
    if (control !== "auto" && control !== "none" && !controlFits(control, properties[property], operator)) {
      throw new RuntimeError(
        "ERR_UI_FILTER_CONTROL_UNSUPPORTED",
        `${at} asks for a control its filter cannot be entered with ('${control}' for '${operator}' on '${property}'): 'select' and 'options' need an 'enum' or a boolean, 'toggle' a boolean with 'eq' or any property under 'absent', 'slider' a number or integer declaring 'minimum' and 'maximum' with 'eq' or a comparison, and 'tags' the 'in' operator.`,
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
        `${at} declares a default its filter cannot hold ('${operator}' on '${property}'): a value that is not of the property's type or not one of its 'enum', a list without the 'in' operator, a single value with it, anything but 'true' under 'absent', or 'false' for a filter entered with a 'toggle', which holds true or nothing.`,
      );
    }
    return field(config, index, held);
  });
}

/** Whether the bar has a search: it wrote one, or, over a collection declaring
 *  one, it left `fields` out or wrote `*` in it. */
export const barSearches = (search: SearchConfig | undefined | null, listed: ListedEntry[] | undefined | null, query: AcceptedQuery): boolean =>
  search != null || ((!listed || listed.includes(OTHER_FILTERS)) && query.search !== undefined);

/** The presets as a renderer receives them, each value a list. */
export function filterPresets(
  fields: BarFilterSpec[],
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
      if (operator == null) return { property, value: [kindValue(fields, property, value, `${owner}: 'presets[${index}].values[${at}]'`)] };
      const shown = fields.find((field): field is FilterField => field.type === "value" && field.property === property && field.operator === operator);
      if (!shown) {
        throw new RuntimeError(
          "ERR_UI_FILTER_PRESET_UNKNOWN_FILTER",
          `${owner}: 'presets[${index}]' sets a property and operator the bar does not show ('${operator}' on '${property}'). Name a pair listed under 'fields', or one the collection accepts when 'fields' is left out. A '*' entry also shows every accepted pair no other entry covers.`,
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

/** The value a preset sets on the filter kind over `property`. The kind judged
 *  it when it was handed the bar's preset values. */
function kindValue(fields: BarFilterSpec[], property: string, value: unknown, at: string): FilterValue {
  if (!fields.some((field) => field.type !== "value" && field.property === property)) {
    throw new RuntimeError(
      "ERR_UI_FILTER_PRESET_UNKNOWN_FILTER",
      `${at} sets a property no filter kind of the bar filters ('${property}'). Leave 'operator' out only for a filter kind's property, or name a pair listed under 'fields'.`,
    );
  }
  return plain(value) as Scalar;
}

/** Every value the bar's presets set on a filter kind's property, in preset
 *  order: the entries without `operator` naming it. `property` is asked only
 *  when some entry has no `operator`. */
export function kindPresetValues(presets: PresetConfig[] | undefined | null, property: () => string | undefined): Scalar[] {
  const entries = (presets ?? []).flatMap((preset) => preset.values.filter((entry) => entry.operator == null));
  if (entries.length === 0) return [];
  const name = property();
  return entries.filter((entry) => entry.property === name).map((entry) => plain(entry.value) as Scalar);
}

class Filters extends ResolvedOnce {
  constructor(
    private readonly resource: FiltersResource,
    private readonly ctx: ResourceContext,
  ) {
    super();
  }

  protected async resolve(roots: RootSchemas): Promise<Resolved> {
    const owner = `Ui.Filters '${this.resource.metadata.name}'`;
    const { basePath, collection, relations } = await sourceAt(this.resource.source, this.ctx, owner);
    const schema = collection.model;
    const overrides = new Map<number, OptionSourceSpec>();
    const answers = new Map<number, FilterAnswer>();
    for (const [index, entry] of (this.resource.fields ?? []).entries()) {
      if (entry === OTHER_FILTERS) continue;
      if (!isPlainEntry(entry)) {
        const filter = this.ctx.resolveRef(entry, isFilter, () => `'fields[${index}]' of ${owner}`, "Ui.Filter");
        const presetValues = kindPresetValues(this.resource.presets, () => this.declaredProperty(index, owner));
        answers.set(index, await filter.invoke({ model: schema, presetValues }));
        continue;
      }
      if (entry.options == null) continue;
      const source = this.ctx.resolveRef(entry.options, isOptionSource, () => `'fields[${index}].options' of ${owner}`, "Ui.OptionSource");
      overrides.set(index, await source.provide());
    }
    const fields = filterFields(schema, collection.query, this.resource.fields, owner, { overrides, relations, answers });
    if (this.resource.search != null && collection.query.search === undefined) {
      throw new RuntimeError(
        "ERR_UI_FILTER_SEARCH_UNDECLARED",
        `${owner}: 'search' searches, but the collection declares no 'query.search'. Declare the properties a search reads under the collection's 'query.search', or remove 'search'.`,
      );
    }
    const searches = barSearches(this.resource.search, this.resource.fields, collection.query);
    const presets = filterPresets(fields, this.resource.presets, owner, searches);
    const content = await resolveElements(this.resource.content, { at: "/content", roots, where: `${owner} content` }, this.ctx);
    // Filters over nothing are nothing.
    if (content.nodes.length === 0) return { assets: [] };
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
      content: content.nodes[0],
      ...(searches ? { search: { pinned: this.resource.search?.pinned ?? false, default: this.resource.search?.default ?? null } } : {}),
      placement,
      apply: policy.apply ?? "commit",
      state,
      presets,
      size: this.resource.size ?? null,
    };
    return { node, assets: content.assets };
  }

  /** The property the filter kind at `fields[index]` is declared over, read off
   *  its declaration, as the presets naming it are judged statically. */
  private declaredProperty(index: number, owner: string): string | undefined {
    const at = `${owner}: 'fields[${index}]'`;
    const lookup = this.ctx.resolveDeclaredManifest?.bind(this.ctx);
    if (!lookup) {
      throw new RuntimeError(
        "ERR_CONTROLLER_HOST_INCOMPATIBLE",
        `${at}: this host cannot read declarations, which handing a filter kind the values the bar's presets set on it needs.`,
      );
    }
    const bar = lookup(this.resource.metadata.name);
    const reference = referenceOf((bar as { fields?: unknown[] } | undefined)?.fields?.[index]);
    const filter = bar && reference ? lookup(reference.name, reference.alias, bar) : undefined;
    if (!filter) {
      throw new RuntimeError("ERR_REF_UNRESOLVED", `${at} names no filter declaration the bar can read its 'property' from.`);
    }
    const property = (filter as { property?: unknown }).property;
    return typeof property === "string" ? property : undefined;
  }
}

export async function create(resource: FiltersResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new Filters(resource, ctx);
}
