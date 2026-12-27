import type { InvokeContext, ResourceContext, ResourceInstance, RuntimeResource, TextRecord } from "@telorun/sdk";
import type { AssetFile, SpecNode } from "./composite.js";
import type { RootSchemas } from "./element.js";
import { prepareElements, type PreparedElements } from "./prepared-elements.js";
import { pagePathVariables } from "./page-path.js";
import { resolvedPageWidth, type ApplicationDefaults, type PageWidth } from "./application-defaults.js";
import type { HeaderReads } from "./request-header-reads.js";

type PageResource = RuntimeResource & {
  path: string;
  title?: TextRecord | null;
  query?: Record<string, unknown> | null;
  width?: PageWidth | null;
  children: unknown[];
};

/** What a page is invoked with. */
export interface PageInputs {
  request: PageRequest;
  /** The application's defaults, read for the width the page declares none of. */
  defaults?: ApplicationDefaults | null;
}

/** The request a page answers. */
export interface PageRequest {
  headers: Record<string, string>;
  ip?: string;
  lang?: string;
}

/** A page as delivered for one request. */
export interface PageDocument {
  path: string;
  /** The document title; absent when the page declares none. */
  title?: TextRecord;
  /** The query parameters its nodes read, by name; empty when none is declared. */
  query: Record<string, unknown>;
  width: PageWidth;
  children: SpecNode[];
}

/** What a page publishes: its address, its title when it has one, what it
 *  reads, and every file its nodes can name — known once it is initialized. */
export interface PageReading {
  path: string;
  title?: TextRecord;
  query: Record<string, unknown>;
  assets: AssetFile[];
}

/** A `Ui.Page`, as whoever lists it holds it. */
export interface PageInstance extends ResourceInstance {
  /** `context` is the invocation the request is handled under. */
  invoke(inputs: PageInputs, context?: InvokeContext): Promise<PageDocument>;
  snapshot(): PageReading;
  /** The request headers the page's nodes are built from; any, `*`, when it
   *  places an element handed the whole request. */
  headerReads(): HeaderReads;
}

export function isPage(candidate: unknown): candidate is PageInstance {
  const page = candidate as Partial<PageInstance> | null;
  return typeof page?.invoke === "function" && typeof page.snapshot === "function" && typeof page.headerReads === "function";
}

/** One page: its nodes prepared once, delivered per request. */
class Page implements PageInstance {
  /** Set by `init()`, which every use follows. */
  private nodes!: PreparedElements;

  constructor(
    private readonly resource: PageResource,
    private readonly ctx: ResourceContext,
  ) {}

  async init(): Promise<void> {
    const { metadata, path, query, children } = this.resource;
    const variables = pagePathVariables(path);
    // The page's browser roots: its declared query parameters, and one string per `{name}` segment of its path.
    const roots: RootSchemas = {
      query: { type: "object", properties: query ?? {}, additionalProperties: false },
      params: { type: "object", properties: Object.fromEntries(variables.map((name) => [name, { type: "string" }])), required: variables, additionalProperties: false },
    };
    this.nodes = await prepareElements(children, { at: "/children", roots, where: `Ui.Page '${metadata.name}' children` }, this.ctx);
  }

  async invoke({ request, defaults }: PageInputs, context?: InvokeContext): Promise<PageDocument> {
    const { assets, ...document } = this.snapshot();
    return {
      ...document,
      width: resolvedPageWidth(this.resource.width ?? undefined, defaults),
      children: await this.nodes.deliver({ request }, context),
    };
  }

  snapshot(): PageReading {
    const { path, title, query } = this.resource;
    return { path, ...(title == null ? {} : { title }), query: query ?? {}, assets: this.nodes.assets };
  }

  headerReads(): HeaderReads {
    return this.nodes.headerReads;
  }
}

export async function create(resource: PageResource, ctx: ResourceContext): Promise<PageInstance> {
  return new Page(resource, ctx);
}
