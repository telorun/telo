import {
  getRefIdentity,
  refSentinelTarget,
  RuntimeError,
  type ResourceContext,
  type ResourceInstance,
  type RuntimeResource,
} from "@telorun/sdk";
import type { JsonSchema } from "./model-schema.js";
import type { Binding } from "./row-binding.js";

export type Operator = "eq" | "contains" | "gt" | "gte" | "lt" | "lte" | "in" | "absent";

/** What a collection's list request accepts. */
export interface AcceptedQuery {
  filters: { property: string; operator: Operator }[];
  sort: { property: string }[];
  facets: { property: string }[];
  /** Present when the collection declares a search: the properties it reads. */
  search?: { properties: string[] };
}

/** Which declaration a collection is: its name in the module declaring it. */
export interface CollectionIdentity {
  name: string;
  module?: string;
}

/** A collection as a screen reads it: its record shape, key and accepted query
 *  as it publishes them, and the target of each relation it declares — unknown
 *  where the relation names it through an import the reader cannot follow. */
export interface CollectionFacts {
  identity?: CollectionIdentity;
  model: JsonSchema;
  key: string;
  /** The property naming a record, when the collection declares one. */
  label?: string;
  query: AcceptedQuery;
  relations: Record<string, { target?: CollectionIdentity }>;
  /** The bodies the collection's writes accept; a write left out is one it does not accept. */
  schemas: { create?: JsonSchema; update?: JsonSchema };
}

/** Where a collection's list endpoint is: a literal path, or a template whose
 *  `{name}` segments `pathParams` fills, each a binding the browser resolves. */
export type BasePath = string | { path: string; pathParams: Record<string, Binding> };

export interface CollectionEndpointInstance {
  readonly basePath: BasePath;
  collection(): CollectionFacts;
}

export function isCollectionEndpoint(candidate: unknown): candidate is CollectionEndpointInstance {
  const endpoint = candidate as CollectionEndpointInstance | null;
  const basePath = endpoint?.basePath as unknown;
  return (typeof basePath === "string" || (typeof basePath === "object" && basePath !== null)) && typeof endpoint?.collection === "function";
}

export const sameCollection = (a: CollectionIdentity, b: CollectionIdentity): boolean => a.name === b.name && a.module === b.module;

export type Reference = { name: string; alias?: string };

/** The name a reference value carries: a resolved reference or a `!ref` sentinel. */
export function referenceOf(value: unknown): Reference | undefined {
  const written = value as { __ref?: unknown; name?: unknown; alias?: unknown } | null;
  if (written && typeof written === "object" && written.__ref === true && typeof written.name === "string") {
    return { name: written.name, ...(typeof written.alias === "string" ? { alias: written.alias } : {}) };
  }
  return refSentinelTarget(value);
}

type Declaration = RuntimeResource & { relations?: Record<string, { collection?: unknown }> };

/** What a collection publishes: `model`, `key` and `query`. */
interface CollectionReading {
  model: { schema: JsonSchema };
  key: string;
  label?: string;
  query: Partial<AcceptedQuery>;
  schemas?: { create?: { schema: JsonSchema }; update?: { schema: JsonSchema } };
}

interface PublishingInstance {
  snapshot(): unknown;
}

const isPublishing = (candidate: unknown): candidate is PublishingInstance =>
  typeof (candidate as PublishingInstance | null)?.snapshot === "function";

function isReading(value: unknown): value is CollectionReading {
  const reading = value as CollectionReading | null;
  return (
    typeof reading?.key === "string" &&
    reading.model !== null &&
    typeof reading.model?.schema === "object" &&
    Array.isArray(reading.query?.filters)
  );
}

type CollectionEndpointResource = RuntimeResource & {
  collection: unknown;
  basePath: string | { path: string; pathParams?: Record<string, Binding> | null };
};

/** Reads the collection a `collection` slot names: its facts, and the declaration they were read from. */
export class CollectionReader {
  private facts?: CollectionFacts;

  constructor(
    private readonly collection: unknown,
    private readonly ctx: ResourceContext,
    private readonly owner: string,
    /** The reference as written, read before injection replaces it. */
    private readonly written: Reference | undefined = referenceOf(collection),
  ) {}

  /** The declarations lookup, which the relation checks a collection feeds need. */
  private lookup(): NonNullable<ResourceContext["resolveDeclaredManifest"]> {
    const lookup = this.ctx.resolveDeclaredManifest?.bind(this.ctx);
    if (!lookup) {
      throw new RuntimeError(
        "ERR_CONTROLLER_HOST_INCOMPATIBLE",
        `${this.owner}: this host cannot read declarations, which reading the collection's relations needs.`,
      );
    }
    return lookup;
  }

  private declaration(instance: object): Declaration | undefined {
    const reference = this.written ?? (getRefIdentity(instance) ? { name: getRefIdentity(instance)!.name } : undefined);
    if (!reference) return undefined;
    return this.lookup()(reference.name, reference.alias) as Declaration | undefined;
  }

  read(): CollectionFacts {
    if (this.facts) return this.facts;
    const { owner } = this;
    const instance = this.ctx.resolveRef(this.collection, isPublishing, () => `'collection' of ${owner}`, "DataModel.Collection");
    const reading = instance.snapshot();
    if (!isReading(reading)) {
      throw new RuntimeError(
        "ERR_REF_UNRESOLVED",
        `${owner}: 'collection' publishes no record model, key and accepted query. Point it at a collection.`,
      );
    }
    const declared = this.declaration(instance as object);
    const module = declared?.metadata?.module as string | undefined;
    // A relation's reference is written in the collection's module, so an alias
    // is that module's import, resolved where the collection was declared.
    const targetOf = (value: unknown): CollectionIdentity | undefined => {
      const reference = referenceOf(value);
      if (!reference) return undefined;
      if (reference.alias === undefined || reference.alias === "Self") return { name: reference.name, module };
      const target = this.lookup()(reference.name, reference.alias, declared);
      return target ? { name: target.metadata.name, module: target.metadata.module as string | undefined } : undefined;
    };
    return (this.facts = {
      ...(declared ? { identity: { name: declared.metadata.name, module } } : {}),
      model: reading.model.schema,
      key: reading.key,
      ...(typeof reading.label === "string" ? { label: reading.label } : {}),
      query: {
        filters: reading.query.filters ?? [],
        sort: reading.query.sort ?? [],
        facets: reading.query.facets ?? [],
        ...(reading.query.search ? { search: reading.query.search } : {}),
      },
      schemas: {
        ...(reading.schemas?.create ? { create: reading.schemas.create.schema } : {}),
        ...(reading.schemas?.update ? { update: reading.schemas.update.schema } : {}),
      },
      relations: Object.fromEntries(
        Object.entries(declared?.relations ?? {}).map(([property, entry]) => {
          const target = targetOf(entry?.collection);
          return [property, target ? { target } : {}];
        }),
      ),
    });
  }
}

class CollectionEndpoint implements ResourceInstance, CollectionEndpointInstance {
  readonly basePath: BasePath;
  private readonly reader: CollectionReader;

  constructor(
    private readonly resource: CollectionEndpointResource,
    ctx: ResourceContext,
  ) {
    const { basePath } = resource;
    this.basePath = typeof basePath === "string" ? basePath : { path: basePath.path, pathParams: { ...(basePath.pathParams ?? {}) } };
    this.reader = new CollectionReader(resource.collection, ctx, `Ui.CollectionEndpoint '${resource.metadata.name}'`);
  }

  collection(): CollectionFacts {
    return this.reader.read();
  }

  init(): void {
    this.collection();
  }

  snapshot(): Record<string, unknown> {
    return { basePath: this.basePath };
  }
}

export async function create(resource: CollectionEndpointResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new CollectionEndpoint(resource, ctx);
}
