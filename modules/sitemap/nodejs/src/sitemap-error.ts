import { InvokeError } from "@telorun/sdk";

export const ERR_SITEMAP_MALFORMED = "ERR_SITEMAP_MALFORMED";
export const ERR_SITEMAP_LIMIT_EXCEEDED = "ERR_SITEMAP_LIMIT_EXCEEDED";
/** Code of an `error` entry of a plain-text sitemap; never thrown. */
export const ERR_SITEMAP_LOC_INVALID = "ERR_SITEMAP_LOC_INVALID";

export function sitemapError(code: string, message: string, data?: Record<string, unknown>, cause?: unknown): InvokeError {
  return new InvokeError(code, message, data, cause === undefined ? undefined : { cause });
}
