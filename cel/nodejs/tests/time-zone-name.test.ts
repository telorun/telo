/**
 * What `timeZoneNameRefusal` answers. `cel/rust/tests/time_zone_name.rs` holds the Rust twin
 * to the same table, and the catalog's use of it is pinned by the conformance rows.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { CelEnvironment, registerFunctionCatalog, timeZoneNameRefusal } from "../src/index.js";

const ADMITTED = [
  "UTC",
  "Etc/UTC",
  "Etc/GMT+5",
  "Etc/GMT-14",
  "Asia/Calcutta",
  "US/Pacific",
  "Europe/Warsaw",
  "America/Argentina/Buenos_Aires",
  "America/Argentina/ComodRivadavia",
];

const REFUSED: [string, ReturnType<typeof timeZoneNameRefusal>][] = [
  ["CET", { reason: "single-segment" }],
  ["cet", { reason: "single-segment" }],
  ["GMT", { reason: "single-segment" }],
  ["EST", { reason: "single-segment" }],
  ["EST5EDT", { reason: "single-segment" }],
  ["Japan", { reason: "single-segment" }],
  ["Factory", { reason: "single-segment" }],
  ["Zulu", { reason: "single-segment" }],
  ["Z", { reason: "single-segment" }],
  ["", { reason: "single-segment" }],
  [" UTC", { reason: "single-segment" }],
  ["+", { reason: "single-segment" }],
  ["x".repeat(65), { reason: "single-segment" }],
  ["+02:00", { reason: "offset" }],
  ["-05", { reason: "offset" }],
  ["+0530", { reason: "offset" }],
  ["-23:59", { reason: "offset" }],
  ["europe/warsaw", { reason: "case", suggestion: "Europe/Warsaw" }],
  ["EUROPE/WARSAW", { reason: "case", suggestion: "Europe/Warsaw" }],
  ["utc", { reason: "case", suggestion: "UTC" }],
  ["etc/gmt+5", { reason: "case", suggestion: "Etc/GMT+5" }],
  ["us/pacific", { reason: "case", suggestion: "US/Pacific" }],
  ["Europe/Nowhere", { reason: "unknown" }],
  ["Mars/Olympus", { reason: "unknown" }],
  ["Etc/GMT+15", { reason: "unknown" }],
  ["US/Pacific-New", { reason: "unknown" }],
  ["Europe/Warsaw ", { reason: "unknown" }],
  ["/UTC", { reason: "unknown" }],
  ["+ab/cd", { reason: "unknown" }],
  ["Europe/Wаrsaw", { reason: "unknown" }],
];

describe("timeZoneNameRefusal", () => {
  it("admits a listed name spelled as listed", () => {
    expect(ADMITTED.filter((name) => timeZoneNameRefusal(name) !== undefined)).toEqual([]);
  });

  it("refuses every other text with its reason", () => {
    expect(REFUSED.map(([text]) => [text, timeZoneNameRefusal(text)])).toEqual(REFUSED);
  });
});

describe("a listed zone the host's Intl lacks", () => {
  afterEach(() => vi.restoreAllMocks());

  it("fails as the host fails, never as the catalog's refusal", () => {
    const environment = new CelEnvironment();
    registerFunctionCatalog(environment);
    const hostFormat = Intl.DateTimeFormat;
    vi.spyOn(Intl, "DateTimeFormat").mockImplementation(((locale, options) => {
      if (options?.timeZone === "Europe/Warsaw") throw new RangeError("Invalid time zone specified: Europe/Warsaw");
      return hostFormat(locale, options);
    }) as typeof Intl.DateTimeFormat);
    const evaluated = () => environment.evaluate("dateIn(timestamp('2026-03-01T03:00:00Z'), 'Europe/Warsaw')");
    expect(evaluated).toThrow(RangeError);
    expect(evaluated).toThrow("Invalid time zone specified: Europe/Warsaw");
  });
});
