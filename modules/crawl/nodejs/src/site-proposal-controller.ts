import {
  attachDisplayMessage,
  integerInput,
  isInvokeError,
  toPlainJson,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { isCrawler, type Crawler } from "./crawler-controller.js";
import { isPreviewer, type Previewer } from "./previewer-controller.js";
import { definitionOf } from "./site-definition.js";
import { proposeSite, type ProposalInput, type SettleProposal } from "./site-proposal.js";
import { deriveReview, readReview, reviewCatalogs } from "./site-views.js";
import { inTransaction } from "./site-store-guard.js";
import type { Actor } from "./site-store-contract.js";

const SITE_PROPOSAL = Symbol.for("telo.crawl.siteProposal");

interface SiteProposalManifest {
  kind: string;
  metadata: { name: string };
  crawler: unknown;
  previewer: unknown;
}

interface ProposeSiteInputs {
  actor: Actor;
  proposer: string;
  site: unknown;
  instructions: string;
  handlers: string[];
  samples?: unknown;
  maxExcerptLength?: unknown;
  repairs?: unknown;
}

/** A proposal's input as plain JSON, as a request stores it. */
export function proposalInputOf(inputs: ProposeSiteInputs): ProposalInput {
  const samples = integerInput(inputs.samples);
  const maxExcerptLength = integerInput(inputs.maxExcerptLength);
  const repairs = integerInput(inputs.repairs);
  return {
    actor: toPlainJson(inputs.actor) as Actor,
    proposer: inputs.proposer,
    site: definitionOf(inputs.site),
    instructions: inputs.instructions,
    handlers: [...inputs.handlers],
    ...(samples !== undefined ? { samples } : {}),
    ...(maxExcerptLength !== undefined ? { maxExcerptLength } : {}),
    ...(repairs !== undefined ? { repairs } : {}),
  };
}

/** The code behind `Crawl.ProposeSite`, and what a worker runs a proposal request through. */
export class SiteProposal implements ResourceInstance<ProposeSiteInputs, Record<string, unknown>> {
  readonly [SITE_PROPOSAL] = true as const;

  constructor(
    private readonly ctx: ResourceContext,
    private readonly crawler: Crawler,
    private readonly previewer: Previewer,
  ) {}

  snapshot(): Record<string, unknown> {
    return {};
  }

  async invoke(inputs: ProposeSiteInputs, invokeCtx?: InvokeContext): Promise<Record<string, unknown>> {
    const outcome = (await this.propose(proposalInputOf(inputs), invokeCtx))!;
    const crawler = this.crawler;
    const reading = await inTransaction(
      crawler.sites,
      async (tx) => {
        const row = await tx.site({ crawler: crawler.registryName, name: outcome.name });
        return row ? readReview(tx, crawler, row) : undefined;
      },
      invokeCtx,
    );
    const review = reading ? (await deriveReview(crawler, reading, await reviewCatalogs(crawler, invokeCtx))).review : [];
    return { name: outcome.name, revision: outcome.revision, review, verification: outcome.verification };
  }

  /**
   * Runs the proposal loop on an input held as plain JSON, `settle` joined to the
   * save. A failure the kind declares carries its display message, so a request
   * records it as a call through the kind would answer it.
   */
  async propose(input: ProposalInput, invokeCtx?: InvokeContext, settle?: SettleProposal) {
    try {
      return await proposeSite(this.crawler, (preview, ctx) => this.previewer.preview(preview, ctx), input, this.ctx.log, invokeCtx, settle);
    } catch (err) {
      if (isInvokeError(err) && err.displayMessage === undefined) {
        const record = this.ctx.declaredDisplayMessage(err.code, err.data);
        if (record) attachDisplayMessage(err, record);
      }
      throw err;
    }
  }
}

export function isSiteProposal(value: unknown): value is SiteProposal {
  return !!value && typeof value === "object" && (value as Record<symbol, unknown>)[SITE_PROPOSAL] === true;
}

/** Crawl.SiteProposal. */
export async function create(resource: SiteProposalManifest, ctx: ResourceContext): Promise<SiteProposal> {
  const describe = `${resource.kind} "${resource.metadata.name}"`;
  return new SiteProposal(
    ctx,
    ctx.resolveRef(resource.crawler, isCrawler, () => `${describe}: 'crawler'`, "Crawl.Crawler"),
    ctx.resolveRef(resource.previewer, isPreviewer, () => `${describe}: 'previewer'`, "Crawl.Previewer"),
  );
}
