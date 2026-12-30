/** A document's text or bytes read into the `Html.Parsed` value. */
import type { UrlValue } from "@telorun/sdk";
import { effectiveBaseUrl } from "./base-url.js";
import { decodeHtmlBytes } from "./html-bytes-decoding.js";
import type { Parsed } from "./html-node.js";
import { parseHtml } from "./parse5-tree.js";

export function parsePage(
  html: string | { bytes: Uint8Array; charset?: string },
  options: { fragment?: boolean; baseUrl?: UrlValue } = {},
): Parsed {
  const text = typeof html === "string" ? html : decodeHtmlBytes(html.bytes, html.charset);
  const nodes = parseHtml(text, options.fragment === true);
  const baseUrl = effectiveBaseUrl(nodes, options.baseUrl);
  return baseUrl === undefined ? { nodes } : { nodes, baseUrl };
}
