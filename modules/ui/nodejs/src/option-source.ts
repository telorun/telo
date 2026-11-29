import { RuntimeError, type ResourceContext, type ResourceInstance, type RuntimeResource } from "@telorun/sdk";
import { isCollectionSource, type Operator } from "./collection-source.js";
import { destinationAt, type DestinationSpec } from "./destination.js";
import { modelSchema, type JsonSchema } from "./model-schema.js";
import { isChain, type Binding, type PathBinding } from "./row-binding.js";

/** Where a field's options come from, as a renderer receives it. */
export interface OptionSourceSpec {
  type: string;
  schema: JsonSchema;
  value: PathBinding;
  label: Binding;
  hint?: Binding;
  to?: DestinationSpec;
  [key: string]: unknown;
}

export interface OptionSourceInstance {
  provide(): Promise<OptionSourceSpec>;
}

export function isOptionSource(candidate: unknown): candidate is OptionSourceInstance {
  return typeof (candidate as OptionSourceInstance | null)?.provide === "function";
}

type CollectionOptionsResource = RuntimeResource & {
  model: unknown;
  value: PathBinding;
  label: Binding;
  hint?: Binding | null;
  to?: unknown;
  source: unknown;
  filters?: Record<string, Binding> | null;
  search?: { property: string; operator: Operator } | null;
  pageSize?: number | bigint | null;
};

class CollectionOptions implements ResourceInstance, OptionSourceInstance {
  constructor(
    private readonly resource: CollectionOptionsResource,
    private readonly ctx: ResourceContext,
  ) {}

  async provide(): Promise<OptionSourceSpec> {
    const resource = this.resource;
    const owner = `Ui.CollectionOptions '${resource.metadata.name}'`;
    const schema = modelSchema(resource.model, this.ctx, owner);
    const source = this.ctx.resolveRef(resource.source, isCollectionSource, () => `'source' of ${owner}`, "Ui.CollectionSource");
    const { query } = source.collection();
    const accepts = (property: string, operator: Operator) =>
      query.filters.some((filter) => filter.property === property && filter.operator === operator);
    const filters = resource.filters ?? {};
    for (const property of Object.keys(filters)) {
      if (!Object.hasOwn(schema.properties ?? {}, property)) {
        throw new RuntimeError(
          "ERR_UI_SOURCE_FILTER_UNKNOWN_PROPERTY",
          `${owner}: 'filters.${property}' filters its source by a property the option model does not declare. Use a property of 'model', or add this one to it.`,
        );
      }
      if (!accepts(property, "eq")) {
        throw new RuntimeError(
          "ERR_UI_SOURCE_FILTER_NOT_ACCEPTED",
          `${owner}: 'filters.${property}' filters its source by a property the collection does not accept an equality on. Declare it with operator 'eq' under the collection's 'query.filters', or remove this filter.`,
        );
      }
    }
    const search = resource.search ?? undefined;
    if (search && !accepts(search.property, search.operator)) {
      throw new RuntimeError(
        "ERR_UI_OPTION_SEARCH_NOT_ACCEPTED",
        `${owner}: 'search' searches with a property and operator the collection does not accept ('${search.operator}' on '${search.property}'). Declare the pair under the collection's 'query.filters', or change 'search'.`,
      );
    }
    const value = resource.value;
    if (!isChain(value) || value.root !== "row" || value.path.length !== 1 || !accepts(value.path[0], "in")) {
      throw new RuntimeError(
        "ERR_UI_OPTION_VALUE_NOT_FILTERABLE",
        `${owner}: 'value' yields a value no request can look options up by: 'value' must be a property of the record, read as 'row.<property>', that the collection accepts with operator 'in', so a chosen value is labelled by one request.`,
      );
    }
    return {
      type: "collection",
      schema,
      value,
      label: resource.label,
      ...(resource.hint != null ? { hint: resource.hint } : {}),
      ...(resource.to != null ? { to: await destinationAt(resource.to, this.ctx, () => `'to' of ${owner}`) } : {}),
      basePath: source.basePath,
      filters,
      pageSize: Number(resource.pageSize ?? 25),
      ...(search ? { search } : {}),
    };
  }
}

export async function create(resource: CollectionOptionsResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new CollectionOptions(resource, ctx);
}
