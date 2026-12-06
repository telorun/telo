import { celDurationFromNanos, durationNanosFromText, isCelDuration, type CelDuration } from "@telorun/sdk";
import type { RobotsGroup, Rules } from "./rules.js";

const UNRESERVED = /[A-Za-z0-9\-._~]/;

/** What the WHATWG path and query encoders escape beyond controls and non-ASCII; a rule is spelled like the URL it is matched against. */
const URL_ENCODED = new Set(['"', "<", ">", "`", "^", "{", "}"]);

/**
 * RFC 9309 §2.2.2: every octet outside the visible ASCII range is percent-encoded
 * as UTF-8, as are the characters a URL parser escapes in a path or query; an
 * escape of an unreserved character is the character itself, and the hex digits
 * of every other escape are upper-case — so both sides of a comparison have one
 * spelling.
 */
export function normalizeOctets(text: string): string {
  let out = "";
  for (const unit of text.replace(/%([0-9A-Fa-f]{2})/g, (escape) => {
    const char = String.fromCharCode(parseInt(escape.slice(1), 16));
    return UNRESERVED.test(char) ? char : escape.toUpperCase();
  })) {
    const code = unit.codePointAt(0)!;
    if (code > 0x20 && code < 0x7f && !URL_ENCODED.has(unit)) out += unit;
    else for (const byte of new TextEncoder().encode(unit)) out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** Whether `pattern` (`*` any run, a trailing `$` the end) matches a prefix of `path`. */
export function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const pieces = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(pieces[0])) return false;
  if (pieces.length === 1) return !anchored || path === pieces[0];
  let position = pieces[0].length;
  for (let i = 1; i < pieces.length - 1; i++) {
    const found = path.indexOf(pieces[i], position);
    if (found < 0) return false;
    position = found + pieces[i].length;
  }
  const last = pieces[pieces.length - 1];
  return anchored
    ? path.length - last.length >= position && path.endsWith(last)
    : path.indexOf(last, position) >= 0;
}

/** The product token of a user agent: its leading ALPHA, `-` and `_` run, lower-cased. */
export function productToken(userAgent: string): string {
  return /^[A-Za-z_-]*/.exec(userAgent.trim())![0].toLowerCase();
}

/** Every group naming the crawler's token, merged; the `*` groups when none does. */
function selectGroups(rules: Rules, token: string): RobotsGroup[] {
  const named = rules.groups.filter((group) => group.userAgents.some((line) => productToken(line) === token));
  if (named.length > 0 && token !== "") return named;
  return rules.groups.filter((group) => group.userAgents.some((line) => line.trim() === "*"));
}

/** Whether the rules let `token` fetch `target` (a path with its query, as the WHATWG parser wrote it). */
export function isAllowed(rules: Rules, token: string, target: string): boolean {
  const path = normalizeOctets(target);
  if (path.split("?")[0] === "/robots.txt") return true;
  if (rules.availability === "unavailable") return true;
  if (rules.availability === "unreachable") return false;
  let best = -1;
  let allowed = true;
  for (const group of selectGroups(rules, token)) {
    for (const [patterns, verdict] of [[group.allow, true], [group.disallow, false]] as const) {
      for (const raw of patterns) {
        const pattern = normalizeOctets(raw);
        if (!patternMatches(pattern, path)) continue;
        // The longest pattern wins; at equal length allow does.
        if (pattern.length > best || (pattern.length === best && verdict)) {
          best = pattern.length;
          allowed = verdict;
        }
      }
    }
  }
  return allowed;
}

/** A group's delay, as the duration it was parsed to or the text it was cached as. */
function asDuration(value: CelDuration | string): CelDuration | null {
  if (isCelDuration(value)) return value;
  const nanos = durationNanosFromText(value);
  if (typeof nanos !== "bigint") return null;
  const duration = celDurationFromNanos(nanos);
  return "seconds" in duration ? duration : null;
}

export function delayFor(rules: Rules, token: string): CelDuration | null {
  if (rules.availability !== "available") return null;
  for (const group of selectGroups(rules, token)) {
    if (group.crawlDelay !== null) return asDuration(group.crawlDelay);
  }
  return null;
}
