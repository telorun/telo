/**
 * Whether a text names a time zone: one predicate, answered from data rather than from the
 * host, so every engine and every host answers alike.
 *
 * A time zone is a name of IANA tzdata 2026c (`signatures/time-zone-names.json`, generated
 * by `scripts/generate-time-zone-names.mjs`): every `Zone` and `Link` name that is `UTC` or
 * holds a `/`, backward links included, matched byte for byte. So `Etc/GMT+5` and
 * `Asia/Calcutta` are zones, and a fixed offset (`+02:00`), an abbreviation (`CET`, `EST`), a
 * single-segment link (`Japan`, `Zulu`) and another letter case (`europe/warsaw`) are not.
 */

import data from "./signatures/time-zone-names.json" with { type: "json" };

/**
 * Why a text is not a time zone, from a closed set. `case` is a listed name in another
 * letter case and carries that name's own spelling; `offset` is a sign followed by a digit;
 * `single-segment` holds no `/`; `unknown` is anything else.
 */
export type TimeZoneNameRefusal =
  | { reason: "offset" }
  | { reason: "single-segment" }
  | { reason: "unknown" }
  | { reason: "case"; suggestion: string };

/** The tzdata release the names are of, read from the data (`2026c`). */
export const TZDATA_RELEASE: string = data.tzdata;

const LISTED: ReadonlySet<string> = new Set(data.names);

function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

const BY_LOWER_CASE: ReadonlyMap<string, string> = new Map(data.names.map((name) => [asciiLower(name), name]));

/** The longest name's length, past which no text can match one in any case. */
const LONGEST = Math.max(...data.names.map((name) => name.length));

/** Nothing for a time zone, else why the text is not one. */
export function timeZoneNameRefusal(text: string): TimeZoneNameRefusal | undefined {
  if (LISTED.has(text)) return undefined;
  const suggestion = text.length <= LONGEST ? BY_LOWER_CASE.get(asciiLower(text)) : undefined;
  if (suggestion !== undefined) return { reason: "case", suggestion };
  if (/^[+-][0-9]/.test(text)) return { reason: "offset" };
  if (!text.includes("/")) return { reason: "single-segment" };
  return { reason: "unknown" };
}
