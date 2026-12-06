import type { CelDuration, UrlValue } from "@telorun/sdk";

export type Availability = "available" | "unavailable" | "unreachable";

export interface RobotsGroup {
  userAgents: string[];
  allow: string[];
  disallow: string[];
  /** A `Telo.Duration`; plain JSON as its text (`1.5s`). */
  crawlDelay: CelDuration | string | null;
}

export type IgnoredReason = "unknown-directive" | "no-separator" | "outside-group" | "invalid-value" | "duplicate";

export interface IgnoredLine {
  line: number;
  text: string;
  reason: IgnoredReason;
}

export interface Rules {
  availability: Availability;
  groups: RobotsGroup[];
  /** `Telo.Url` values; plain JSON as their text. */
  sitemaps: Array<UrlValue | string>;
  ignored: IgnoredLine[];
  truncated: boolean;
}
