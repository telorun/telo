import { canonicalDigest } from "./canonical-json.js";
import { isHtml } from "./media-types.js";
import type { Issue, SiteDefinition } from "./site-definition.js";
import type { PreviewSample } from "./site-preview.js";

/**
 * The pages a proposer is shown, which grow with what each verification reaches:
 * a model turns an API's ids into addresses only in its answer, so it sees the
 * pages behind them in the next call.
 */

export const CRAWL_PAGE_TYPE_UNSEEN = "CRAWL_PAGE_TYPE_UNSEEN";

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** Whether a response arrived and was read: not a redirect, a refusal or a failed fetch. */
const isRead = (sample: PreviewSample): boolean => sample.mediaType !== null;

const addressOf = ({ url, request }: PreviewSample): string => canonicalDigest({ url, request });

const pageOf = (sample: PreviewSample): string => canonicalDigest({ url: sample.url, request: sample.request, mediaType: sample.mediaType });

/** What a page is one of: its page type, else its media type. */
const kindOf = ({ pageType, mediaType }: PreviewSample): string => (pageType === null ? `media ${mediaType}` : `pageType ${pageType}`);

/** Whether `shown` holds a page of `sample`'s kind. */
const holdsKindOf = (shown: readonly PreviewSample[], sample: PreviewSample): boolean => shown.some((page) => kindOf(page) === kindOf(sample));

/**
 * An issue for every kind of page the verification reached and the proposer was
 * not shown: a page type of the candidate, or a media type other than HTML that
 * none matched. A page shown before counts under whatever page type matches it
 * now.
 */
export function unseenIssues(candidate: SiteDefinition, shown: readonly PreviewSample[], verified: readonly PreviewSample[]): Issue[] {
  const now = new Map(verified.filter(isRead).map((sample) => [pageOf(sample), sample]));
  const seen = shown.filter(isRead).map((sample) => now.get(pageOf(sample)) ?? sample);
  const names = (Array.isArray(candidate.pageTypes) ? candidate.pageTypes : []).map((pageType) => record(pageType)?.name);
  const issues = new Map<string, Issue>();
  for (const sample of verified) {
    if (!isRead(sample) || (sample.pageType === null && isHtml(sample.mediaType!))) continue;
    const kind = kindOf(sample);
    if (issues.has(kind) || holdsKindOf(seen, sample)) continue;
    issues.set(kind, {
      pointer: sample.pageType === null ? "/pageTypes" : `/pageTypes/${names.indexOf(sample.pageType)}`,
      code: CRAWL_PAGE_TYPE_UNSEEN,
      message:
        sample.pageType === null
          ? `the links reach ${sample.mediaType} pages no page type matches, such as ${sample.url}, and you had not seen one. It is among the samples now: add a page type for it if the instructions ask for it`
          : `the links reach pages of page type '${sample.pageType}', such as ${sample.url}, and you had not seen one. It is among the samples now: check what you wrote for it against that page`,
    });
  }
  return [...issues.values()];
}

/**
 * The pages shown in the next call: every page shown before, each as last read,
 * then one page of every page type and of every media type no page type matched
 * that they lack, and one failing page of each where they show none, at most
 * `limit` in all.
 */
export function grownSamples(shown: readonly PreviewSample[], verified: readonly PreviewSample[], limit: number): PreviewSample[] {
  const read = verified.filter(isRead);
  const samples = shown.map((sample) => {
    const last = read.find((page) => addressOf(page) === addressOf(sample) && (!isRead(sample) || page.mediaType === sample.mediaType));
    return last ?? sample;
  });
  const held = new Set(samples.map(pageOf));
  const add = (sample: PreviewSample) => {
    if (samples.length >= limit || held.has(pageOf(sample))) return;
    held.add(pageOf(sample));
    samples.push(sample);
  };
  for (const sample of read) if (!holdsKindOf(samples, sample)) add(sample);
  for (const sample of read) {
    if (sample.error && !holdsKindOf(samples.filter((page) => page.error), sample)) add(sample);
  }
  return samples;
}
