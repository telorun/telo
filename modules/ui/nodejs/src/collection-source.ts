import { RuntimeError, type ResourceContext, type ResourceInstance, type RuntimeResource } from "@telorun/sdk";
import {
  CollectionReader,
  isCollectionEndpoint,
  sameCollection,
  type BasePath,
  type CollectionEndpointInstance,
  type CollectionFacts,
  type Operator,
} from "./collection-endpoint.js";
import { destinationAt } from "./destination.js";
import type { OptionSourceSpec } from "./option-source.js";
import { mintedChain, type Binding } from "./row-binding.js";

/** One relation entry as written. A member holding nothing is one left out. */
interface RelationConfig {
  endpoint: unknown;
  label?: Binding | null;
  hint?: Binding | null;
  to?: unknown;
  search?: { property: string; operator: Operator } | null;
  pageSize?: number | bigint | null;
}

type CollectionSourceResource = RuntimeResource & {
  collection: unknown;
  basePath: string | { path: string; pathParams?: Record<string, Binding> | null } | CollectionEndpointInstance;
  relations?: Record<string, RelationConfig> | null;
};

/** A collection as a screen works on it: where it is read from, what it is, and
 *  where each related record is read and labelled from, by property. */
export interface SourceReading {
  basePath: BasePath;
  collection: CollectionFacts;
  relations: Record<string, OptionSourceSpec>;
}

export interface CollectionSourceInstance {
  reading(): Promise<SourceReading>;
}

export function isCollectionSource(candidate: unknown): candidate is CollectionSourceInstance {
  return typeof (candidate as CollectionSourceInstance | null)?.reading === "function";
}

/** Reads the source a `source` slot names. */
export function sourceAt(value: unknown, ctx: ResourceContext, owner: string, slot = "source"): Promise<SourceReading> {
  return ctx.resolveRef(value, isCollectionSource, () => `'${slot}' of ${owner}`, "Ui.CollectionSource").reading();
}

/** Whether `basePath` was written as a template rather than naming an endpoint. */
function isTemplate(basePath: unknown): basePath is { path: string; pathParams?: Record<string, Binding> | null } {
  return typeof (basePath as { path?: unknown } | null)?.path === "string";
}

class CollectionSource implements ResourceInstance, CollectionSourceInstance {
  private read?: Promise<SourceReading>;
  private published: Record<string, unknown> = {};
  private readonly reader: CollectionReader;

  constructor(
    private readonly resource: CollectionSourceResource,
    private readonly ctx: ResourceContext,
  ) {
    this.reader = new CollectionReader(resource.collection, ctx, this.owner);
  }

  private get owner(): string {
    return `Ui.CollectionSource '${this.resource.metadata.name}'`;
  }

  /** Read once: the first call's answer, or refusal, is every call's. */
  reading(): Promise<SourceReading> {
    return (this.read ??= this.resolved());
  }

  private endpointOf(value: unknown, slot: string): CollectionEndpointInstance {
    return this.ctx.resolveRef(value, isCollectionEndpoint, () => `'${slot}' of ${this.owner}`, "Ui.CollectionEndpoint");
  }

  private basePath(collection: CollectionFacts): BasePath {
    const { basePath } = this.resource;
    if (typeof basePath === "string") return basePath;
    if (isTemplate(basePath)) return { path: basePath.path, pathParams: { ...(basePath.pathParams ?? {}) } };
    const endpoint = this.endpointOf(basePath, "basePath");
    const target = endpoint.collection();
    if (collection.identity && target.identity && !sameCollection(collection.identity, target.identity)) {
      throw new RuntimeError(
        "ERR_UI_SOURCE_ENDPOINT_MISMATCH",
        `${this.owner}: 'basePath' reads its records through an endpoint of another collection ('${target.identity.name}', not '${collection.identity.name}'). Point 'basePath' at an endpoint of this source's 'collection'.`,
      );
    }
    return endpoint.basePath;
  }

  private async resolved(): Promise<SourceReading> {
    const { owner } = this;
    const collection = this.reader.read();
    const basePath = this.basePath(collection);
    const relations: Record<string, OptionSourceSpec> = {};
    for (const [property, entry] of Object.entries(this.resource.relations ?? {})) {
      const at = `${owner}: 'relations.${property}'`;
      const declared = collection.relations[property];
      if (!declared) {
        throw new RuntimeError(
          "ERR_UI_RELATION_UNDECLARED",
          `${at} presents a relation the collection does not declare. Declare it under the collection's 'relations', or remove this entry.`,
        );
      }
      const related = this.endpointOf(entry.endpoint, `relations.${property}.endpoint`);
      const target = related.collection();
      if (declared.target && target.identity && !sameCollection(declared.target, target.identity)) {
        throw new RuntimeError(
          "ERR_UI_RELATION_TARGET_MISMATCH",
          `${at} reads related records from an endpoint whose collection ('${target.identity.name}') is not the relation's target ('${declared.target.name}'). Point 'endpoint' at an endpoint of the collection the relation names.`,
        );
      }
      const search = entry.search ?? undefined;
      if (search && !target.query.filters.some((f) => f.property === search.property && f.operator === search.operator)) {
        throw new RuntimeError(
          "ERR_UI_RELATION_SEARCH_NOT_ACCEPTED",
          `${at} searches related records with a property and operator their collection does not accept ('${search.operator}' on '${search.property}'). Declare the pair under that collection's 'query.filters', or change 'search'.`,
        );
      }
      if (entry.label == null && target.label === undefined) {
        throw new RuntimeError(
          "ERR_UI_RELATION_LABEL_UNDECLARED",
          `${at} shows related records with no label: it writes none and the related collection declares none. Write 'label', or declare 'label' on the collection.`,
        );
      }
      relations[property] = {
        type: "collection",
        schema: target.model,
        value: { root: "row", path: [target.key] },
        label: entry.label ?? mintedChain("row", [target.label!]),
        ...(entry.hint != null ? { hint: entry.hint } : {}),
        ...(entry.to != null ? { to: await destinationAt(entry.to, this.ctx, () => `${at}.to`) } : {}),
        basePath: related.basePath,
        filters: {},
        pageSize: Number(entry.pageSize ?? 25),
        ...(search ? { search: { type: "filter", ...search } } : target.query.search ? { search: { type: "text" } } : {}),
      };
    }
    return { basePath, collection, relations };
  }

  async init(): Promise<void> {
    this.published = { basePath: (await this.reading()).basePath };
  }

  snapshot(): Record<string, unknown> {
    return this.published;
  }
}

export async function create(resource: CollectionSourceResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new CollectionSource(resource, ctx);
}
