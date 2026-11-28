import type { FastifyReply } from "fastify";
import type { HeaderReads } from "./request-header-reads.js";

/** A header name as HTTP writes it: `accept-language` becomes `Accept-Language`. */
function headerCase(name: string): string {
  return name.replace(/(?:^|-)[a-z]/g, (start) => start.toUpperCase());
}

/** The reply's `Vary` with `tokens` and every header `reads` names added; `*` wins. */
export function varyWith(reply: FastifyReply, tokens: readonly string[], reads: HeaderReads): string {
  const existing = reply.getHeader("vary");
  const merged = new Map<string, string>();
  const add = (token: string) => merged.set(token.toLowerCase(), token);
  (Array.isArray(existing) ? existing.join(",") : String(existing ?? ""))
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean)
    .forEach(add);
  tokens.forEach(add);
  if (reads === "*") add("*");
  else for (const name of reads) add(headerCase(name));
  return merged.has("*") ? "*" : [...merged.values()].join(", ");
}
