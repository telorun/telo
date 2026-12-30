/** Which media types are pages, and which of them a request asks for. */

/** The types HTML is declared as; HTML is always a page. */
export const HTML_TYPES: readonly string[] = ["text/html", "application/xhtml+xml"];
/** What a page is asked for with unless a page type of the address reads something else. */
export const HTML_ACCEPT = "text/html, application/xhtml+xml, */*;q=0.8";
const ANY_TYPE = "*/*";
const ANY_TYPE_LAST = "*/*;q=0.1";

export function isHtml(mediaType: string): boolean {
  return HTML_TYPES.includes(mediaType);
}

/** Whether `mediaType` is one of `ranges`: an exact type, `image/*`, a suffix range `application/*+json`, or `*` over `*`. */
export function readsType(ranges: readonly string[], mediaType: string): boolean {
  return ranges.some((range) => {
    const star = range.indexOf("*");
    if (star === -1) return range === mediaType;
    if (range === ANY_TYPE) return true;
    const suffix = range.slice(star + 1);
    return mediaType.length > star + suffix.length && mediaType.startsWith(range.slice(0, star)) && mediaType.endsWith(suffix);
  });
}

/** Whether `types` hold nothing but HTML's. */
export function isHtmlOnly(types: readonly string[]): boolean {
  return types.every(isHtml);
}

/** Whether `types` are exactly HTML's own. */
export function isHtmlDefault(types: readonly string[]): boolean {
  return types.length === HTML_TYPES.length && HTML_TYPES.every((type) => types.includes(type));
}

/**
 * The `Accept` header asking for `types`, any other type last. A suffix range is
 * no range a request may name, so it is left out.
 */
export function acceptOf(types: readonly string[]): string {
  const asked = [...new Set(types)].filter((type) => type !== ANY_TYPE && !type.includes("*+"));
  if (asked.length === 0) return ANY_TYPE;
  return [...asked, types.includes(ANY_TYPE) ? ANY_TYPE : ANY_TYPE_LAST].join(", ");
}

const TEXT_TYPES = new Set([
  "application/ecmascript",
  "application/graphql",
  "application/javascript",
  "application/jsonl",
  "application/ndjson",
  "application/sql",
  "application/toml",
  "application/x-ndjson",
  "application/x-www-form-urlencoded",
  "application/x-yaml",
  "application/yaml",
]);

export function isJson(mediaType: string): boolean {
  return mediaType === "application/json" || mediaType.endsWith("+json");
}

/** Whether a document of `mediaType` is text a person can read. */
export function isText(mediaType: string): boolean {
  return (
    mediaType.startsWith("text/") ||
    isJson(mediaType) ||
    mediaType === "application/xml" ||
    mediaType.endsWith("+xml") ||
    TEXT_TYPES.has(mediaType)
  );
}
