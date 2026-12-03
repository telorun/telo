import type { InvokeContext, ResourceContext, ResourceInstance, RuntimeResource, TextRecord } from "@telorun/sdk";
import type { AssetFile, SpecNode } from "./composite.js";
import { RequestNodes } from "./delivered-nodes.js";
import { modelShape } from "./model-schema.js";
import { pagePathVariables } from "./page-path.js";
import { resolvedPageWidth, type ApplicationDefaults, type PageWidth } from "./application-defaults.js";
import type { HeaderReads } from "./request-header-reads.js";

type PageResource = RuntimeResource & {
  path: string;
  title?: TextRecord | null;
  query?: Record<string, unknown> | null;
  width?: PageWidth | null;
  children: unknown;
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
 *  reads, and every file its nodes can name — known at creation. */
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
  /** The request headers the page's expressions read; any, `*`, when it
   *  places a pane, which is handed the whole request. */
  headerReads(): HeaderReads;
}

export function isPage(candidate: unknown): candidate is PageInstance {
  const page = candidate as Partial<PageInstance> | null;
  return typeof page?.invoke === "function" && typeof page.snapshot === "function" && typeof page.headerReads === "function";
}

/** One page: its nodes prepared once, delivered per request. */
class Page implements PageInstance {
  constructor(
    private readonly reading: PageReading,
    private readonly width: PageWidth | undefined,
    private readonly nodes: RequestNodes,
  ) {}

  async invoke({ request, defaults }: PageInputs, context?: InvokeContext): Promise<PageDocument> {
    const { assets, ...document } = this.reading;
    return {
      ...document,
      width: resolvedPageWidth(this.width, defaults),
      children: await this.nodes.deliver(request, context),
    };
  }

  snapshot(): PageReading {
    return this.reading;
  }

  headerReads(): HeaderReads {
    return this.nodes.headerReads;
  }
}

export async function create(resource: PageResource, ctx: ResourceContext): Promise<PageInstance> {
  const where = `Ui.Page '${resource.metadata.name}'`;
  const query = resource.query ?? {};
  // The page's own browser root: what its declared query parameters say about
  // the values its `value` and `list` nodes name.
  const queryShape = modelShape({ type: "object", properties: query, additionalProperties: false }, { ctx, owner: where }, "query");
  // And its variables: one string per `{name}` segment of its path.
  const variables = pagePathVariables(resource.path);
  const paramsShape = modelShape(
    { type: "object", properties: Object.fromEntries(variables.map((name) => [name, { type: "string" }])), required: variables, additionalProperties: false },
    { ctx, owner: where },
    "params",
  );
  const nodes = await RequestNodes.prepare(resource.children, { query: queryShape, params: paramsShape }, ctx, `${where} children`);
  return new Page(
    { path: resource.path, ...(resource.title == null ? {} : { title: resource.title }), query, assets: nodes.assets },
    resource.width ?? undefined,
    nodes,
  );
}
