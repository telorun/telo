import { isUrlValue, Stream, type UrlValue } from "@telorun/sdk";
import { parseSitemap } from "./sitemap-reader.js";
import { sitemapError } from "./sitemap-error.js";

export function create() {
  return {
    async invoke({ content, location }: { content: unknown; location: unknown }) {
      if (!isUrlValue(location)) throw sitemapError("ERR_INPUT_INVALID", "`location` must be a URL.");
      const { type, entries } = await parseSitemap(content, location as UrlValue);
      return { type, entries: new Stream(entries) };
    },
  };
}
