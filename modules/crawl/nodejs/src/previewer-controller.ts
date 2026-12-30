import {
  integerInput,
  resolveInvocableDispatcher,
  toPlainJson,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { isCrawler, type Crawler } from "./crawler-controller.js";
import { definitionOf } from "./site-definition.js";
import { SitePreview, type PreviewInput, type PreviewResult } from "./site-preview.js";
import { isCallable } from "./visitor-controller.js";

const PREVIEWER = Symbol.for("telo.crawl.previewer");

interface PreviewerManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
  detect: unknown;
  tree: unknown;
  allows: unknown;
  crawlDelay: unknown;
  normalize?: unknown;
  defaultNormalize: unknown;
}

interface PreviewInputs {
  site: unknown;
  samples?: unknown;
  urls?: unknown[];
  requests?: unknown[];
  maxExcerptLength?: unknown;
}

/** A preview's input as plain JSON: the definition as stored, URLs as their text. */
export function previewInputOf(inputs: PreviewInputs): PreviewInput {
  const samples = integerInput(inputs.samples);
  const maxExcerptLength = integerInput(inputs.maxExcerptLength);
  return {
    site: definitionOf(inputs.site),
    ...(samples !== undefined ? { samples } : {}),
    ...(inputs.urls !== undefined ? { urls: toPlainJson(inputs.urls) as string[] } : {}),
    ...(inputs.requests !== undefined ? { requests: toPlainJson(inputs.requests) as PreviewInput["requests"] } : {}),
    ...(maxExcerptLength !== undefined ? { maxExcerptLength } : {}),
  };
}

/** The code behind `Crawl.Preview`, and what a worker and a proposal sample and verify through. */
export class Previewer implements ResourceInstance<PreviewInputs, PreviewResult> {
  readonly [PREVIEWER] = true as const;
  private engine?: SitePreview;

  constructor(
    private readonly describe: string,
    private readonly resource: PreviewerManifest,
    private readonly ctx: ResourceContext,
    private readonly crawler: Crawler,
  ) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  invoke(inputs: PreviewInputs, invokeCtx?: InvokeContext): Promise<PreviewResult> {
    return this.preview(previewInputOf(inputs), invokeCtx);
  }

  /** Previews a definition held as plain JSON. */
  preview(input: PreviewInput, invokeCtx?: InvokeContext): Promise<PreviewResult> {
    return this.wired().run(input, invokeCtx);
  }

  private wired(): SitePreview {
    if (this.engine) return this.engine;
    const ctx = this.ctx;
    const resource = this.resource;
    const slot = (name: string) => () => `${this.describe}: '${name}'`;
    const written = resource.normalize !== undefined && resource.normalize !== null;
    this.engine = new SitePreview(this.describe, ctx, this.crawler, {
      detect: resolveInvocableDispatcher(resource.detect, ctx, slot("detect")),
      tree: resolveInvocableDispatcher(resource.tree, ctx, slot("tree")),
      allows: ctx.resolveRef(resource.allows, isCallable, slot("allows"), "Robots.Allows"),
      crawlDelay: ctx.resolveRef(resource.crawlDelay, isCallable, slot("crawlDelay"), "Robots.CrawlDelay"),
      normalize: ctx.resolveRef(written ? resource.normalize : resource.defaultNormalize, isCallable, slot("normalize"), "Url.Normalize"),
    });
    return this.engine;
  }
}

function crawlerOf(resource: PreviewerManifest, ctx: ResourceContext, describe: string): Crawler {
  return ctx.resolveRef(resource.crawler, isCrawler, () => `${describe}: 'crawler'`, "Crawl.Crawler");
}

export function isPreviewer(value: unknown): value is Previewer {
  return !!value && typeof value === "object" && (value as Record<symbol, unknown>)[PREVIEWER] === true;
}

/** Crawl.Previewer. */
export async function create(resource: PreviewerManifest, ctx: ResourceContext): Promise<Previewer> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new Previewer(describe, resource, ctx, crawlerOf(resource, ctx, describe));
}
