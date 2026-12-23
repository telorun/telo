import { InvokeError, readUrlText, toPlainJson, writeUrlText, type InvokeContext, type UrlValue } from "@telorun/sdk";
import { CrawlScope } from "./crawl-scope.js";
import type { Crawler } from "./crawler-controller.js";
import { cut, FOREIGN_TEXT_MAX } from "./failure-records.js";
import { inputRefusal, storeRevision } from "./save-site-controller.js";
import { buildLabel, catalogKeys, handlerRecord, type Catalog } from "./site-catalog.js";
import { definitionOf, type Issue, type SiteDefinition } from "./site-definition.js";
import { PREVIEW_SAMPLE_LIMIT, type PreviewInput, type PreviewResult, type PreviewSample } from "./site-preview.js";
import type { SiteRegistry } from "./site-registry.js";
import { refusalError } from "./site-runs.js";
import { inTransaction } from "./site-store-guard.js";
import type { Actor, SiteStoreTransaction } from "./site-store-contract.js";

export const ERR_CRAWL_PROPOSAL_UNVERIFIED = "ERR_CRAWL_PROPOSAL_UNVERIFIED";
export const CRAWL_SEED_OUT_OF_SCOPE = "CRAWL_SEED_OUT_OF_SCOPE";
export const CRAWL_PROPOSAL_HANDLER_MISSING = "CRAWL_PROPOSAL_HANDLER_MISSING";
export const CRAWL_PAGE_TYPE_UNMATCHED = "CRAWL_PAGE_TYPE_UNMATCHED";

/** Pages sampled for the proposer when the caller asks no number. */
export const DEFAULT_PROPOSAL_SAMPLES = 5;
/** Candidates fed back to the proposer after the first when the caller asks no number. */
export const DEFAULT_REPAIRS = 2;

/** What a proposal is asked, as plain JSON. */
export interface ProposalInput {
  actor: Actor;
  proposer: string;
  /** What the caller fixes: name, seeds, `scope.hosts`, limits, pacing, schedule, keys and review. */
  site: SiteDefinition;
  instructions: string;
  handlers: string[];
  samples?: number;
  maxMarkupLength?: number;
  repairs?: number;
}

/** A passing candidate, saved as a draft. */
export interface ProposalOutcome {
  name: string;
  revision: number;
  verification: PreviewSample[];
}

/** Previews a definition held as plain JSON. */
export type PreviewOf = (input: PreviewInput, invokeCtx?: InvokeContext) => Promise<PreviewResult>;

/** A step joined to the save's transaction: false leaves nothing written. */
export type SettleProposal = (tx: SiteStoreTransaction, outcome: ProposalOutcome) => Promise<boolean>;

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** An issue's pointer read in the definition instead of a request's input. */
function inDefinition(issue: Issue): Issue {
  return { ...issue, pointer: issue.pointer.startsWith("/site") ? issue.pointer.slice("/site".length) : issue.pointer };
}

/**
 * Why a proposal cannot start, each pointer into its input: the caller's site as
 * every catalog judges it, and the proposer and handler keys every one must hold.
 */
export async function proposalInputIssues(
  registry: SiteRegistry,
  input: Pick<ProposalInput, "site" | "proposer" | "handlers">,
  catalogs: readonly Catalog[],
): Promise<Issue[]> {
  const issues = (await registry.judge.verdict(input.site, catalogs)).map((issue) => ({ ...issue, pointer: `/site${issue.pointer}` }));
  const keyIssue = (pointer: string, key: string, map: "proposers" | "handlers", noun: string): Issue | undefined => {
    for (const catalog of catalogs) {
      const keys = catalogKeys(catalog, map);
      if (keys.includes(key)) continue;
      return {
        pointer,
        code: "UNRESOLVED_REFERENCE",
        message: `(${buildLabel(catalog)}) '${key}' is not a key of the crawler's ${noun}${keys.length === 0 ? ", which has none" : ` (${keys.join(", ")})`}`,
      };
    }
    return undefined;
  };
  const proposer = keyIssue("/proposer", input.proposer, "proposers", "proposers");
  if (proposer) issues.push(proposer);
  input.handlers.forEach((key, index) => {
    const issue = keyIssue(`/handlers/${index}`, key, "handlers", "handlers");
    if (issue) issues.push(issue);
  });
  return issues;
}

/**
 * The candidate a proposer's answer stands for: its page types, `links.selector`,
 * `links.follow`, `scope.include` / `exclude` and `maxDepth`, and everything else
 * as the caller fixed it.
 */
export function candidateOf(base: SiteDefinition, proposed: SiteDefinition): SiteDefinition {
  const baseScope = record(base.scope) ?? {};
  const proposedScope = record(proposed.scope) ?? {};
  const baseLinks = record(base.links) ?? {};
  const proposedLinks = record(proposed.links) ?? {};
  const scope = { hosts: baseScope.hosts, include: proposedScope.include, exclude: proposedScope.exclude };
  const links = {
    selector: proposedLinks.selector,
    follow: proposedLinks.follow,
    filter: baseLinks.filter,
    inputs: baseLinks.inputs,
    maxFilterCalls: baseLinks.maxFilterCalls,
  };
  const present = (value: Record<string, unknown>) =>
    Object.values(value).some((member) => member !== undefined) ? Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined)) : undefined;
  const candidate: Record<string, unknown> = {
    name: base.name,
    seeds: base.seeds,
    scope: present(scope),
    maxDepth: proposed.maxDepth,
    maxPages: base.maxPages,
    politeness: base.politeness,
    links: present(links),
    credential: base.credential,
    client: base.client,
    render: base.render,
    schedule: base.schedule,
    pageTypes: proposed.pageTypes,
    review: base.review,
  };
  return Object.fromEntries(Object.entries(candidate).filter(([, member]) => member !== undefined)) as SiteDefinition;
}

/** The seeds a candidate's scope refuses. */
function seedIssues(candidate: SiteDefinition): Issue[] {
  const seeds = record(candidate.seeds) ?? {};
  const listed: Array<{ pointer: string; url: UrlValue }> = [];
  for (const list of ["urls", "sitemaps"] as const) {
    const entries = Array.isArray(seeds[list]) ? (seeds[list] as unknown[]) : [];
    entries.forEach((text, index) => {
      const reading = readUrlText(String(text));
      if ("value" in reading) listed.push({ pointer: `/seeds/${list}/${index}`, url: reading.value });
    });
  }
  const scope = CrawlScope.of(record(candidate.scope) as Parameters<typeof CrawlScope.of>[0], listed.map((seed) => seed.url));
  return listed.flatMap(({ pointer, url }) => {
    const refusal = scope.refusal(url);
    return refusal === undefined ? [] : [{ pointer, code: CRAWL_SEED_OUT_OF_SCOPE, message: `the seed ${writeUrlText(url)} is out of the proposed scope: ${refusal}` }];
  });
}

/**
 * What keeps a verified candidate from passing: the definition's own findings,
 * every sample that failed, a seed out of scope, a handler the proposal may not
 * use, no page type naming one it may, and a page type with such a handler that
 * matched none of the verified pages.
 */
export function verificationIssues(candidate: SiteDefinition, verified: PreviewResult, allowed: readonly string[]): Issue[] {
  const issues = verified.findings.map(inDefinition);
  for (const sample of verified.samples) if (sample.error) issues.push(inDefinition(sample.error));
  if (verified.findings.length === 0) issues.push(...seedIssues(candidate));
  const pageTypes = (Array.isArray(candidate.pageTypes) ? candidate.pageTypes : []).map((pageType) => record(pageType) ?? {});
  const allowedList = allowed.join(", ");
  const handled: number[] = [];
  pageTypes.forEach((pageType, index) => {
    if (typeof pageType.handler !== "string") return;
    if (allowed.includes(pageType.handler)) handled.push(index);
    else {
      issues.push({
        pointer: `/pageTypes/${index}/handler`,
        code: CRAWL_PROPOSAL_HANDLER_MISSING,
        message: `page type '${String(pageType.name)}' names the handler '${pageType.handler}', which this proposal may not use (${allowedList})`,
      });
    }
  });
  if (handled.length === 0) {
    issues.push({ pointer: "/pageTypes", code: CRAWL_PROPOSAL_HANDLER_MISSING, message: `no page type names a handler this proposal may use (${allowedList})` });
  }
  for (const index of handled) {
    const name = String(pageTypes[index]!.name);
    if (verified.samples.some((sample) => sample.pageType === name)) continue;
    issues.push({
      pointer: `/pageTypes/${index}`,
      code: CRAWL_PAGE_TYPE_UNMATCHED,
      message: `page type '${name}' matched none of ${verified.samples.length} pages`,
    });
  }
  return issues;
}

/**
 * The proposal loop: samples the caller's site, asks the proposer for a
 * candidate, verifies it with a preview of the sampled pages and the pages they
 * follow, and feeds what keeps it from passing back up to `repairs` times. A
 * passing candidate is saved as a draft under `actor`, conditional on the
 * revision the loop started from, with `settle` in the same transaction;
 * undefined when `settle` refused. No candidate passing is
 * `ERR_CRAWL_PROPOSAL_UNVERIFIED`, and nothing is saved.
 */
export async function proposeSite(
  crawler: Crawler,
  preview: PreviewOf,
  input: ProposalInput,
  invokeCtx?: InvokeContext,
  settle?: SettleProposal,
): Promise<ProposalOutcome | undefined> {
  const base = input.site;
  const name = base.name;
  const catalogs = (await crawler.judge.catalogs(invokeCtx)) ?? [];
  const refused = await proposalInputIssues(crawler, input, catalogs);
  if (refused.length > 0) throw inputRefusal(crawler, name, refused, "proposed");
  const proposer = crawler.proposerFor(input.proposer);
  if (!proposer) throw inputRefusal(crawler, name, [{ pointer: "/proposer", code: "UNRESOLVED_REFERENCE", message: `'${input.proposer}' is not a key of the crawler's proposers` }], "proposed");

  const row = await inTransaction(crawler.sites, (tx) => tx.site({ crawler: crawler.registryName, name }), invokeCtx);
  if (row?.declared && crawler.declaredSite(name)) throw refusalError(crawler, { code: "ERR_CRAWL_SITE_READ_ONLY", data: { name } });
  const startedFrom = row?.latestRevision;

  const markup = input.maxMarkupLength === undefined ? {} : { maxMarkupLength: input.maxMarkupLength };
  const sampled = await preview({ site: base, samples: input.samples ?? DEFAULT_PROPOSAL_SAMPLES, ...markup }, invokeCtx);
  const samples = toPlainJson(sampled.samples) as PreviewSample[];
  const sampledUrls = samples.map((sample) => sample.url);
  const own = crawler.ownCatalog()!;
  const handlers = Object.fromEntries(input.handlers.map((key) => [key, { record: handlerRecord(own.document.handlers[key]) }]));
  const repairs = input.repairs ?? DEFAULT_REPAIRS;

  let previous: { site: SiteDefinition; issues: Issue[] } | null = null;
  let issues: Issue[] = [];
  let verification: PreviewSample[] = [];
  for (let attempt = 0; attempt <= repairs; attempt++) {
    const answer = (await proposer(
      {
        site: crawler.typedDefinition(base),
        instructions: input.instructions,
        handlers,
        samples,
        previous: previous && { site: crawler.typedDefinition(previous.site), issues: previous.issues },
      },
      invokeCtx,
    )) as { site: unknown; issues: unknown };
    const candidate = candidateOf(base, definitionOf(answer.site));
    const verified = await preview(
      { site: candidate, urls: sampledUrls, samples: Math.min(PREVIEW_SAMPLE_LIMIT, Math.max(1, 2 * sampledUrls.length)), ...markup },
      invokeCtx,
    );
    verification = toPlainJson(verified.samples) as PreviewSample[];
    issues = verificationIssues(candidate, verified, input.handlers);
    if (issues.length === 0) {
      let outcome: ProposalOutcome | undefined;
      const saved = await storeRevision(
        crawler,
        candidate,
        input.actor,
        startedFrom,
        invokeCtx,
        settle && ((tx, revision) => settle(tx, (outcome = { name, revision: revision.revision, verification }))),
      );
      if (!saved) return undefined;
      return outcome ?? { name, revision: saved.revision, verification };
    }
    const reported = (toPlainJson(answer.issues) as Issue[] | undefined) ?? [];
    previous = { site: candidate, issues: [...issues, ...reported] };
  }
  const [first] = issues;
  throw new InvokeError(
    ERR_CRAWL_PROPOSAL_UNVERIFIED,
    `${crawler.describe}: no proposal for site '${name}' passed verification after ${repairs} repairs: ` +
      `${first!.pointer} ${first!.code}, ${cut(first!.message, FOREIGN_TEXT_MAX)}. Check that the site holds such pages, or raise samples or repairs.`,
    { name, repairs, issues, verification },
  );
}
