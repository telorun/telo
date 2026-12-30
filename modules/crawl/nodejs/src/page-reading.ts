import {
  InvokeError,
  isCancellationError,
  isSuspension,
  isUrlValue,
  resolveUrl,
  toPlainJson,
  writeUrlText,
  type InvokeContext,
  type UrlValue,
} from "@telorun/sdk";
import type { ExtractionOutcome } from "@telorun/codec";
import { extractFields, type Field, type Parsed } from "@telorun/html";
import { requestKeyOf, type CrawlRequest } from "./crawl-identity.js";
import type { PreparedPageType, PreparedSite } from "./declared-site.js";
import { causeCodeOf, cut, FOREIGN_TEXT_MAX, recordedUrl } from "./failure-records.js";
import { acceptOf, HTML_ACCEPT, isHtml, isHtmlOnly, readsType } from "./media-types.js";
import type { PageCost } from "./page-cost.js";
import { requestContent, type RequestContent } from "./request-body.js";

/**
 * What a site's rules read of a page — whether it is one, its page type, its
 * record and the links its cheap tiers keep — shared by a crawl's visit and a
 * preview.
 */

/** A link's text is kept to this length. */
export const LINK_TEXT_MAX = 500;

export interface Link {
  url: UrlValue;
  text: string;
  rel: string[];
  nofollow: boolean;
}

/** A link a page offers, and the request following it makes; `written` is its body as `links` wrote it. */
export interface OfferedLink {
  readonly link: Link;
  readonly request: CrawlRequest;
  readonly written?: unknown;
}

/** Whether a response of `mediaType` at `urlText` is a page: HTML always, another when a page type of the address reads its type. */
export function readsPage(site: PreparedSite, urlText: string, mediaType: string): boolean {
  return isHtml(mediaType) || site.pageTypes.some((type) => type.matchesUrl(urlText) && readsType(type.mediaTypes, mediaType));
}

/**
 * The `Accept` header a page at `urlText` is asked for with: the types of the
 * page types whose written `match.urls` match it and that read something other
 * than HTML, else HTML first.
 */
export function acceptFor(site: PreparedSite, urlText: string): string {
  const asking = site.pageTypes.filter((type) => type.asksForTypes && !isHtmlOnly(type.mediaTypes) && type.matchesUrl(urlText));
  return asking.length === 0 ? HTML_ACCEPT : acceptOf(asking.flatMap((type) => type.mediaTypes));
}

function matchesSelector(selector: string, document: Parsed): boolean {
  const found = extractFields({ match: { selector, type: "text", many: true } as Field }, document).match;
  return Array.isArray(found) && found.length > 0;
}

/** The first of the site's page types the page matches: its URL patterns, media types, selector and `match.when`, all of them. */
export function pageTypeOf(
  site: PreparedSite,
  urlText: string,
  document: Parsed,
  page: Record<string, unknown>,
  cost: PageCost,
): PreparedPageType | undefined {
  return site.pageTypes.find(
    (candidate) =>
      candidate.matchesUrl(urlText) &&
      readsType(candidate.mediaTypes, page.mediaType as string) &&
      (candidate.selector === undefined || matchesSelector(candidate.selector, document)) &&
      candidate.when(page, cost),
  );
}

/** What a page type's extraction reads of a page's body; undefined when it extracts nothing. */
export async function readRecord(
  pageType: PreparedPageType | undefined,
  response: { readonly charset: string | undefined; readonly baseUrl: UrlValue },
  content: Uint8Array,
  invokeCtx?: InvokeContext,
): Promise<ExtractionOutcome | undefined> {
  return pageType?.extraction?.extract({ content, charset: response.charset ?? null, baseUrl: response.baseUrl }, invokeCtx);
}

/** Why a page type's `links` gave no links: the error the expression, or reading an item, failed with. */
export class LinksFailure {
  readonly causeCode: string;
  readonly reason: string;

  constructor(readonly cause: unknown) {
    // A failing expression carries no code of its own unless what it called did.
    this.causeCode = typeof (cause as { code?: unknown } | null)?.code === "string" ? causeCodeOf(cause) : "ERR_EVALUATION_FAILED";
    this.reason = cause instanceof Error ? cut(cause.message, FOREIGN_TEXT_MAX) : String(cause);
  }
}

/** The links a page type's `links` builds, and the items that name no http(s) address. */
export interface BuiltLinks {
  readonly links: readonly OfferedLink[];
  readonly refused: readonly string[];
}

const NO_LINKS: BuiltLinks = { links: [], refused: [] };

interface BuiltItem {
  readonly url: string;
  readonly text: string;
  readonly content?: RequestContent;
  readonly written?: unknown;
}

const invalid = (message: string) => new InvokeError("ERR_OUTPUT_INVALID", message);

/** One item of `links`: text or a URL, or a `Crawl.Request`. */
function builtItem(item: unknown, index: number): BuiltItem {
  if (isUrlValue(item)) return { url: writeUrlText(item), text: "" };
  if (typeof item === "string") return { url: item, text: "" };
  const plain = toPlainJson(item);
  if (plain !== null && typeof plain === "object" && !Array.isArray(plain)) {
    const { url, text = "", body, contentType, ...others } = plain as Record<string, unknown>;
    const unknown = Object.keys(others);
    if (unknown.length > 0) throw invalid(`Item ${index} of 'links' holds '${unknown[0]}', which a request has not.`);
    if (typeof url === "string" && typeof text === "string") {
      if (body === undefined) {
        if (contentType !== undefined) throw invalid(`Item ${index} of 'links' has a 'contentType' and no 'body'.`);
        return { url, text };
      }
      const content = requestContent(body, contentType);
      if ("refusal" in content) throw invalid(`Item ${index} of 'links' cannot be sent: ${content.refusal}.`);
      return { url, text, content, written: body };
    }
  }
  throw invalid(`Item ${index} of 'links' is no text, URL or request with a 'url'.`);
}

/**
 * The links `pageType.links` builds from the page and its record, each resolved
 * against `base` as an `href` is and normalized; a failing expression, an item
 * of another shape, or a body the site may not send to its address, is a
 * {@link LinksFailure}.
 */
export function builtLinks(
  site: PreparedSite,
  pageType: PreparedPageType | undefined,
  page: Record<string, unknown>,
  record: Readonly<Record<string, unknown>> | undefined,
  base: UrlValue,
  normalize: (url: UrlValue) => UrlValue,
  cost: PageCost,
): BuiltLinks | LinksFailure {
  if (!pageType?.links) return NO_LINKS;
  const links: OfferedLink[] = [];
  const refused: string[] = [];
  try {
    const answered = pageType.links(page, record, cost);
    if (!Array.isArray(answered)) throw new InvokeError("ERR_OUTPUT_INVALID", "'links' answered no list.");
    for (const { url: address, text, content, written } of answered.map(builtItem)) {
      const resolved = resolveUrl(base, address);
      if (!resolved || !isFetched(resolved)) {
        refused.push(address);
        continue;
      }
      const url = normalize(resolved);
      if (content && !site.mayPost(url, normalize)) {
        throw invalid(`'links' sends a body to ${recordedUrl(writeUrlText(url))}, which no seed request of the site names.`);
      }
      links.push({
        link: { url, text: text.trim().slice(0, LINK_TEXT_MAX), rel: [], nofollow: false },
        request: { url, ...content },
        ...(content ? { written } : {}),
      });
    }
  } catch (error) {
    if (isCancellationError(error) || isSuspension(error)) throw error;
    return new LinksFailure(error);
  }
  return { links, refused };
}

function isFetched(url: UrlValue): boolean {
  return url.scheme === "http" || url.scheme === "https";
}

/** The links of the elements `links.selector` finds, an http(s) address each, normalized. */
function anchorLinks(site: PreparedSite, document: Parsed, base: UrlValue, normalize: (url: UrlValue) => UrlValue): { found: number; links: OfferedLink[] } {
  const found = extractFields(
    {
      links: {
        selector: site.linkSelector,
        many: true,
        fields: {
          href: { selector: ":scope", type: "attr", attr: "href", nullable: true },
          text: { selector: ":scope", type: "text" },
          rel: { selector: ":scope", type: "attr", attr: "rel", nullable: true },
        },
      },
    },
    document,
  ).links as Array<{ href: string | null; text: string; rel: string | null }>;
  const links = found.flatMap((candidate) => {
    const resolved = candidate.href === null ? undefined : resolveUrl(base, candidate.href);
    if (!resolved || !isFetched(resolved)) return [];
    const url = normalize(resolved);
    const rel = (candidate.rel ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    return [{ link: { url, text: candidate.text.trim().slice(0, LINK_TEXT_MAX), rel, nofollow: rel.includes("nofollow") }, request: { url } }];
  });
  return { found: found.length, links };
}

/** What a page's relative links resolve against. */
export function linkBase(document: Parsed, page: Record<string, unknown>): UrlValue {
  return document.baseUrl ?? (page.url as UrlValue);
}

/**
 * The page's links the cheap tiers keep: those its page type built first, then
 * those `links.selector` finds, in page order, held to `scope`, then
 * `links.follow`, at most `maxLinks`. `dropped` counts the distinct links found
 * that are not kept, the built ones naming no address included.
 */
export function offeredLinks(
  site: PreparedSite,
  document: Parsed,
  page: Record<string, unknown>,
  built: BuiltLinks,
  normalize: (url: UrlValue) => UrlValue,
  maxLinks: number,
  cost: PageCost,
): { offered: OfferedLink[]; dropped: number } {
  const anchors = anchorLinks(site, document, linkBase(document, page), normalize);
  cost.forLinks(built.links.length + anchors.found);
  const offered: OfferedLink[] = [];
  const seen = new Set<string>();
  for (const candidate of [...built.links, ...anchors.links]) {
    const key = requestKeyOf(candidate.request);
    if (seen.has(key)) continue;
    seen.add(key);
    const { url } = candidate.link;
    if (offered.length >= maxLinks || site.scope.refusal(url)) continue;
    if (!site.follow(url, page, page.pageType as string | null, cost)) continue;
    offered.push(candidate);
  }
  return { offered, dropped: seen.size - offered.length + new Set(built.refused).size };
}

/** The refused items of `links` as one log line names them. */
export function refusedLinksNote(refused: readonly string[]): string {
  const first = cut(refused[0]!, 200);
  return `${refused.length} item${refused.length === 1 ? "" : "s"} of its page type's links named no http(s) address and ${refused.length === 1 ? "was" : "were"} dropped, first '${first}'`;
}

/** The document of a page that is not HTML: no nodes, its links resolving against the page's address. */
export function noDocument(baseUrl: UrlValue): Parsed {
  return { nodes: [], baseUrl };
}
