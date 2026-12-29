import { resolveUrl, writeUrlText, type UrlValue } from "@telorun/sdk";
import { extractFields, type Field, type Parsed } from "@telorun/html";
import type { PreparedPageType, PreparedSite } from "./declared-site.js";
import type { PageCost } from "./page-cost.js";

/**
 * What a site's rules read from a parsed page — its page type and the links its
 * cheap tiers keep — shared by a crawl's visit and a preview.
 */

/** A link's text is kept to this length. */
export const LINK_TEXT_MAX = 500;

export interface Link {
  url: UrlValue;
  text: string;
  rel: string[];
  nofollow: boolean;
}

function matchesSelector(selector: string, document: Parsed): boolean {
  const found = extractFields({ match: { selector, type: "text", many: true } as Field }, document).match;
  return Array.isArray(found) && found.length > 0;
}

/** The first of the site's page types the page matches: its URL patterns, selector and `match.when`, all of them. */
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
      (candidate.selector === undefined || matchesSelector(candidate.selector, document)) &&
      candidate.when(page, cost),
  );
}

/**
 * The page's links the cheap tiers keep, in page order: `links.selector`, an
 * http(s) address once normalized, `scope`, then `links.follow`, at most
 * `maxLinks`. `dropped` counts the distinct links found that are not kept.
 */
export function offeredLinks(
  site: PreparedSite,
  document: Parsed,
  page: Record<string, unknown>,
  normalize: (url: UrlValue) => UrlValue,
  maxLinks: number,
  cost: PageCost,
): { offered: Link[]; dropped: number } {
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
  cost.forLinks(found.length);
  const base = document.baseUrl ?? (page.url as UrlValue);
  const offered = new Map<string, Link>();
  const seen = new Set<string>();
  for (const candidate of found) {
    if (candidate.href === null) continue;
    const resolved = resolveUrl(base, candidate.href);
    if (!resolved || (resolved.scheme !== "http" && resolved.scheme !== "https")) continue;
    const url = normalize(resolved);
    const text = writeUrlText(url);
    if (seen.has(text)) continue;
    seen.add(text);
    if (offered.size >= maxLinks || site.scope.refusal(url)) continue;
    const rel = (candidate.rel ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const link: Link = { url, text: candidate.text.trim().slice(0, LINK_TEXT_MAX), rel, nofollow: rel.includes("nofollow") };
    if (!site.follow(url, page, page.pageType as string | null, cost)) continue;
    offered.set(text, link);
  }
  return { offered: [...offered.values()], dropped: seen.size - offered.size };
}
