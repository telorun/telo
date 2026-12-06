/** The document base URL rule, and resolving a URL against it. */

import { readUrlText, resolveUrl as resolveAgainst, writeUrlText, type UrlValue } from "@telorun/sdk";
import { isHtmlElement, walkElements, type HtmlNode } from "./html-node.js";

/** `reference` against `base`; with no base, only an absolute reference gives a URL. */
export function resolveReference(reference: string, base: UrlValue | undefined): UrlValue | undefined {
  if (base !== undefined) return resolveAgainst(base, reference);
  const read = readUrlText(reference);
  return "value" in read ? read.value : undefined;
}

/**
 * The effective base: the first `<base href>` resolved against the page URL, or
 * the page URL when there is none. With no page URL, only an absolute `href`
 * gives one; nothing is inferred.
 */
export function effectiveBaseUrl(
  nodes: readonly HtmlNode[],
  pageUrl: UrlValue | undefined,
): UrlValue | undefined {
  for (const element of walkElements(nodes)) {
    if (!isHtmlElement(element, "base") || !("href" in element.attrs)) continue;
    return resolveReference(element.attrs.href!.trim(), pageUrl) ?? pageUrl;
  }
  return pageUrl;
}

/** `value` resolved against `base`; unchanged with no base or when it does not
 *  resolve. */
export function resolveUrl(value: string, base: UrlValue | undefined): string {
  if (base === undefined) return value;
  const resolved = resolveAgainst(base, value.trim());
  return resolved === undefined ? value : writeUrlText(resolved);
}
