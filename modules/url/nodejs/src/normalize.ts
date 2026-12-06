import { RE2JS } from "re2js";

export interface NormalizePolicy {
  removeFragment: boolean;
  sortQuery: boolean;
  keep?: readonly RE2JS[];
  remove: readonly RE2JS[];
}

const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

/** RFC 3986 §6.2.2.1–2: a percent-encoded unreserved character is the character, any other escape has upper-case hex. */
export function normalizeEscapes(text: string): string {
  return text.replace(/%([0-9A-Fa-f]{2})/g, (escape, hex: string) => {
    const char = String.fromCharCode(parseInt(hex, 16));
    return UNRESERVED.test(char) ? char : `%${hex.toUpperCase()}`;
  });
}

/** A parameter's name as a form decodes it, for matching against the policy's patterns. */
function parameterName(raw: string): string {
  const name = raw.split("=", 1)[0]!.replace(/\+/g, " ");
  try {
    return decodeURIComponent(name);
  } catch {
    // A name that is not valid UTF-8 matches as written.
    return name;
  }
}

function keptParameters(query: string, policy: NormalizePolicy): string[] {
  const kept: string[] = [];
  for (const raw of query.split("&")) {
    if (raw === "") continue;
    const name = parameterName(raw);
    const matches = (patterns: readonly RE2JS[]) => patterns.some((pattern) => pattern.matcher(name).find());
    if (policy.keep !== undefined && !matches(policy.keep)) continue;
    if (matches(policy.remove)) continue;
    kept.push(normalizeEscapes(raw));
  }
  return kept;
}

/** The text of the normalized form of `href`, a WHATWG-serialized URL. */
export function normalizeHref(href: string, policy: NormalizePolicy): string {
  const hashAt = href.indexOf("#");
  const beforeFragment = hashAt < 0 ? href : href.slice(0, hashAt);
  const fragment = hashAt < 0 ? "" : href.slice(hashAt + 1);
  const queryAt = beforeFragment.indexOf("?");
  const head = queryAt < 0 ? beforeFragment : beforeFragment.slice(0, queryAt);
  const query = queryAt < 0 ? "" : beforeFragment.slice(queryAt + 1);

  let parameters = keptParameters(query, policy);
  if (policy.sortQuery) {
    // Stable, by name: the values of one name stay in the order read.
    parameters = parameters
      .map((raw, index) => ({ raw, name: raw.split("=", 1)[0]!, index }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.index - b.index))
      .map((entry) => entry.raw);
  }

  let out = normalizeEscapes(head);
  if (parameters.length > 0) out += `?${parameters.join("&")}`;
  if (!policy.removeFragment && fragment !== "") out += `#${normalizeEscapes(fragment)}`;
  return out;
}
