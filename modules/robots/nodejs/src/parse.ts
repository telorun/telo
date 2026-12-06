import { celDurationFromNanos, readUrlText, type CelDuration } from "@telorun/sdk";
import type { IgnoredLine, IgnoredReason, RobotsGroup, Rules } from "./rules.js";

export const DEFAULT_MAX_BYTES = 512_000;

const SECONDS = /^(\d+)(?:\.(\d+))?$/;
const NANOS_PER_SECOND = 1_000_000_000n;

/** Whole or decimal seconds as a duration; null past CEL's range or for any other text. */
function secondsToDuration(text: string): CelDuration | null {
  const match = SECONDS.exec(text);
  if (!match) return null;
  const fraction = (match[2] ?? "").slice(0, 9).padEnd(9, "0");
  const duration = celDurationFromNanos(BigInt(match[1]) * NANOS_PER_SECOND + BigInt(fraction));
  return "seconds" in duration ? duration : null;
}

/** The text cut to its first `maxBytes` UTF-8 bytes, dropping a line the cut ends inside. */
function truncate(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return { text, truncated: false };
  const next = bytes[maxBytes];
  const kept = new TextDecoder().decode(bytes.subarray(0, maxBytes));
  if (next === 0x0a || next === 0x0d) return { text: kept, truncated: true };
  const lastBreak = Math.max(kept.lastIndexOf("\n"), kept.lastIndexOf("\r"));
  return { text: lastBreak < 0 ? "" : kept.slice(0, lastBreak), truncated: true };
}

/** RFC 9309 §2: groups of user-agent lines and their rules, sitemaps, and every line it does not use. */
export function parseRobots(source: string, maxBytes: number = DEFAULT_MAX_BYTES): Rules {
  const { text, truncated } = truncate(source.charCodeAt(0) === 0xfeff ? source.slice(1) : source, maxBytes);
  const groups: RobotsGroup[] = [];
  const sitemaps: Rules["sitemaps"] = [];
  const ignored: IgnoredLine[] = [];
  let current: RobotsGroup | undefined;
  // A rule line closes the group's user-agent run: the next user-agent line opens a new group.
  let collecting = false;

  text.split(/\r\n|\n|\r/).forEach((raw, index) => {
    const hash = raw.indexOf("#");
    const line = (hash < 0 ? raw : raw.slice(0, hash)).trim();
    if (line === "") return;
    const skip = (reason: IgnoredReason) => void ignored.push({ line: index + 1, text: line, reason });
    const colon = line.indexOf(":");
    if (colon < 0) return skip("no-separator");
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    switch (key) {
      case "user-agent":
        if (value === "") return skip("invalid-value");
        if (!collecting || !current) {
          current = { userAgents: [], allow: [], disallow: [], crawlDelay: null };
          groups.push(current);
          collecting = true;
        }
        current.userAgents.push(value);
        return;
      case "allow":
      case "disallow":
        if (!current) return skip("outside-group");
        collecting = false;
        // An empty Disallow allows everything: it holds no pattern.
        if (value !== "") current[key].push(value);
        return;
      case "crawl-delay": {
        if (!current) return skip("outside-group");
        collecting = false;
        const delay = secondsToDuration(value);
        if (delay === null) return skip("invalid-value");
        if (current.crawlDelay !== null) return skip("duplicate");
        current.crawlDelay = delay;
        return;
      }
      case "sitemap": {
        const reading = readUrlText(value);
        if ("refusal" in reading || !/^https?$/.test(reading.value.scheme)) return skip("invalid-value");
        sitemaps.push(reading.value);
        return;
      }
      default:
        return skip("unknown-directive");
    }
  });

  return { availability: "available", groups, sitemaps, ignored, truncated };
}
