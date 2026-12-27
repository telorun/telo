import { RuntimeError, type ResourceContext, type ResourceInstance, type RuntimeResource } from "@telorun/sdk";
import { mergeAssets, ResolvedOnce, type AssetFile, type Resolved, type SpecNode } from "./composite.js";
import type { RootSchemas } from "./element.js";
import { namedForm } from "./query-controller.js";
import { sourceAt } from "./collection-source.js";
import { closeSchema, modelSchema, type JsonSchema } from "./model-schema.js";
import { resolveElements } from "./prepared-elements.js";
import type { Binding, StyleRule } from "./row-binding.js";
import { resolvedCalls, type MutationCallConfig } from "./mutation-calls.js";
import { uiText } from "./spec-texts.js";
import { isLayout, type LayoutAnswer, type LayoutInputs } from "./listing-layout.js";
import { tableLayout } from "./table-layout.js";
import { effectsAt, type EffectSpec } from "./effect.js";
import { reloadEveryOf } from "./timed-reload.js";
import { defaultedPressSpec, pressSpec, type PressConfig } from "./press.js";

type ListingResource = RuntimeResource & {
  source: unknown;
  model: unknown;
  form?: unknown;
  filters?: Record<string, Binding> | null;
  query?: Record<string, JsonSchema> | null;
  pageSize?: number | bigint | null;
  paging?: string | null;
  sort?: { by?: { property: string; direction?: string | null } | null; choosable?: boolean | null } | null;
  show?: { count?: boolean | null } | null;
  rowActionsDisplay?: string | null;
  size?: string | null;
  rowStyle?: StyleRule | null;
  create?: { to: unknown; label?: unknown } | null;
  edit?: { to: unknown; label?: unknown } | null;
  delete?: boolean | { onSuccess?: unknown[] | null; onFailure?: unknown[] | null } | null;
  rowActions?: MutationCallConfig[] | null;
  press?: PressConfig | null;
  empty?: unknown;
  layout?: unknown;
  compact?: unknown;
  /** A `Telo.Duration`, decoded by the kernel. */
  reloadEvery?: unknown;
};

class Listing extends ResolvedOnce {
  constructor(
    private readonly resource: ListingResource,
    private readonly ctx: ResourceContext,
  ) {
    super();
  }

  /** The layout at a slot, called with the listing's inputs; an omitted
   *  `layout` is the table with every default, as `{ kind: Ui.TableLayout }`. */
  private async layout(slot: "layout" | "compact", inputs: LayoutInputs, owner: string): Promise<LayoutAnswer | undefined> {
    const value = this.resource[slot];
    if (value == null) return slot === "layout" ? tableLayout(undefined, inputs, this.ctx, owner) : undefined;
    const answer = await this.ctx.resolveRef(value, isLayout, () => `'${slot}' of ${owner}`, "Ui.ListingLayout").invoke(inputs);
    const [problem] = answer.problems;
    if (problem) throw new RuntimeError(`ERR_${problem.code}`, `${owner}: '${slot}' ${problem.message}`);
    if (!answer.spec) {
      throw new RuntimeError(
        "ERR_OUTPUT_INVALID",
        `${owner}: '${slot}' answered no layout and named no problem. A layout answers a spec whenever it can draw the listing.`,
      );
    }
    return answer;
  }

  protected async resolve(roots: RootSchemas): Promise<Resolved> {
    const resource = this.resource;
    const owner = `Ui.Listing '${resource.metadata.name}'`;
    const schema = modelSchema(resource.model, this.ctx, owner);
    const { basePath, collection, relations } = await sourceAt(resource.source, this.ctx, owner);
    for (const property of Object.keys(resource.filters ?? {})) {
      if (!Object.hasOwn(schema.properties ?? {}, property)) {
        throw new RuntimeError(
          "ERR_UI_SOURCE_FILTER_UNKNOWN_PROPERTY",
          `${owner}: 'filters.${property}' filters its source by a property the row model does not declare. Use a property of 'model', or add this one to it.`,
        );
      }
      if (!collection.query.filters.some((filter) => filter.property === property && filter.operator === "eq")) {
        throw new RuntimeError(
          "ERR_UI_SOURCE_FILTER_NOT_ACCEPTED",
          `${owner}: 'filters.${property}' filters its source by a property the collection does not accept an equality on. Declare it with operator 'eq' under the collection's 'query.filters', or remove this filter.`,
        );
      }
    }
    const by = resource.sort?.by;
    if (by && !collection.query.sort.some((sort) => sort.property === by.property)) {
      throw new RuntimeError(
        "ERR_UI_LISTING_SORT_NOT_ACCEPTED",
        `${owner}: 'sort.by' starts sorted by '${by.property}', which the collection does not accept a sort on. Declare it under the collection's 'query.sort', or change 'sort.by'.`,
      );
    }
    const choosable = resource.sort?.choosable !== false;
    const inputs: LayoutInputs = {
      model: schema,
      collection: {
        model: collection.model,
        key: collection.key,
        query: collection.query,
        ...(collection.identity ? { identity: collection.identity } : {}),
        schemas: collection.schemas,
        relations: collection.relations,
      },
      relations,
    };
    const assets: AssetFile[][] = [];
    const layout = (await this.layout("layout", inputs, owner))!;
    const compact = await this.layout("compact", inputs, owner);
    assets.push(layout.assets, compact?.assets ?? []);
    const query: JsonSchema = { type: "object", properties: resource.query ?? {}, additionalProperties: false };
    const place = { owner, where: "rowActions", at: "/rowActions", roots: { ...roots, query, row: schema } };
    const { entries: rowActions, assets: actionAssets } = await resolvedCalls(resource.rowActions ?? [], place, this.ctx);
    assets.push(...actionAssets);
    const create = await defaultedPressSpec(resource.create, "create", this.ctx, owner, "create");
    const edit = await defaultedPressSpec(resource.edit, "edit", this.ctx, owner, "edit");
    const press = (await pressSpec(resource.press, this.ctx, owner)) ?? edit;
    const deletion = resource.delete;
    const deleted: false | { onSuccess: EffectSpec[]; onFailure: EffectSpec[] } =
      deletion == null || deletion === false
        ? false
        : {
            onSuccess: await effectsAt(deletion === true ? [] : deletion.onSuccess, "success", this.ctx, owner, "delete.onSuccess"),
            onFailure: await effectsAt(deletion === true ? [] : deletion.onFailure, "danger", this.ctx, owner, "delete.onFailure"),
          };
    const empty = await resolveElements(resource.empty, { at: "/empty", roots, where: `${owner} empty` }, this.ctx);
    assets.push(empty.assets);
    const node: SpecNode = {
      type: "listing",
      schema,
      ...(collection.schemas.update ? { update: closeSchema(collection.schemas.update, collection.schemas.update, this.ctx) } : {}),
      basePath,
      key: collection.key,
      query: resource.query ?? {},
      form: namedForm(resource.form, this.ctx, owner)?.id ?? null,
      ...(resource.filters ? { filters: resource.filters } : {}),
      pageSize: Number(resource.pageSize ?? 25),
      paging: resource.paging ?? "pages",
      sort: {
        sortable: choosable ? collection.query.sort.map((sort) => sort.property) : [],
        initial: by ? `${by.direction === "descending" ? "-" : ""}${by.property}` : null,
      },
      show: { count: resource.show?.count ?? null },
      ...(resource.rowStyle ? { rowStyle: resource.rowStyle } : {}),
      create,
      edit,
      delete: deleted,
      rowActions,
      rowActionsDisplay: resource.rowActionsDisplay ?? null,
      relations,
      empty: empty.nodes[0] ?? { type: "text", text: uiText("noRows") },
      layout: layout.spec!,
      ...(compact ? { compact: compact.spec! } : {}),
      press,
      size: resource.size ?? null,
      ...reloadEveryOf(resource.reloadEvery),
    };
    return { node, assets: mergeAssets(...assets) };
  }
}

export async function create(resource: ListingResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new Listing(resource, ctx);
}
