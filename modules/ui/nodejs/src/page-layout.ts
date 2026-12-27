import type { InvokeContext, ResourceContext, ResourceInstance, RuntimeResource } from "@telorun/sdk";
import { prepareAside, type AsideConfig, type AsideSpec, type PreparedAside } from "./aside.js";
import { mergeAssets, type SpecNode } from "./composite.js";
import { NO_ROOTS } from "./element.js";
import type { ElementRequest } from "./element.js";
import type { AssetsReading } from "./pane.js";
import { resolvedPageWidth, type ApplicationDefaults, type PageWidth } from "./application-defaults.js";
import type { NodeJudge } from "./node-judge.js";
import { nodeJudge, prepareElements, type PreparedElements } from "./prepared-elements.js";

type PageLayoutResource = RuntimeResource & {
  width?: PageWidth | null;
  header?: unknown[] | null;
  aside?: AsideConfig | null;
  footer?: unknown[] | null;
};

/** What a layout is invoked with. */
export interface PageLayoutInputs {
  request: ElementRequest;
  /** The application's defaults, read for the width the layout declares none of. */
  defaults?: ApplicationDefaults | null;
}

/** A layout as delivered for one request. */
export interface PageLayoutDocument {
  width: PageWidth;
  header: SpecNode[];
  /** Absent when the layout has none. */
  aside?: AsideSpec;
  footer: SpecNode[];
}

/** A `Ui.PageLayout`, as whoever draws pages in it holds it. */
export interface PageLayoutInstance extends ResourceInstance {
  /** `context` is the invocation the request is handled under. */
  invoke(inputs: PageLayoutInputs, context?: InvokeContext): Promise<PageLayoutDocument>;
  /** Every file the layout's regions can name. */
  snapshot(): Required<AssetsReading>;
}

export function isPageLayout(candidate: unknown): candidate is PageLayoutInstance {
  const layout = candidate as Partial<PageLayoutInstance> | null;
  return typeof layout?.invoke === "function" && typeof layout.snapshot === "function";
}

/** Three regions around a page, prepared once and delivered per request. */
class PageLayout implements PageLayoutInstance {
  /** Set by `init()`, which every use follows. */
  private header!: PreparedElements;
  private footer!: PreparedElements;
  private aside: PreparedAside | undefined;
  /** Judges the aside's actions, which no node holds. */
  private readonly actions: NodeJudge;

  constructor(
    private readonly resource: PageLayoutResource,
    private readonly ctx: ResourceContext,
  ) {
    this.actions = nodeJudge(ctx, `Ui.PageLayout '${resource.metadata.name}' aside.actions`);
  }

  async init(): Promise<void> {
    const { metadata, header, aside, footer } = this.resource;
    const owner = `Ui.PageLayout '${metadata.name}'`;
    this.header = await prepareElements(header, { at: "/header", roots: NO_ROOTS, where: `${owner} header` }, this.ctx);
    this.footer = await prepareElements(footer, { at: "/footer", roots: NO_ROOTS, where: `${owner} footer` }, this.ctx);
    if (aside != null) this.aside = await prepareAside(aside, { roots: NO_ROOTS, where: owner }, this.ctx);
  }

  async invoke({ request, defaults }: PageLayoutInputs, context?: InvokeContext): Promise<PageLayoutDocument> {
    const [header, aside, footer] = await Promise.all([
      this.header.deliver({ request }, context),
      this.aside?.deliver({ request }, context),
      this.footer.deliver({ request }, context),
    ]);
    return {
      width: resolvedPageWidth(this.resource.width ?? undefined, defaults),
      header,
      ...(aside === undefined ? {} : { aside: { ...aside, actions: aside.actions.map((action) => this.actions.settle(action)) } }),
      footer,
    };
  }

  snapshot(): Required<AssetsReading> {
    return { assets: mergeAssets(this.header.assets, this.footer.assets, this.aside?.assets ?? []) };
  }
}

export async function create(resource: PageLayoutResource, ctx: ResourceContext): Promise<PageLayoutInstance> {
  return new PageLayout(resource, ctx);
}
