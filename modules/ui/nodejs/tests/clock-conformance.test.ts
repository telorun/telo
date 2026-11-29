import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface Site {
  id: string;
  kind: "now" | "dateIn";
  timeZone?: string;
  count: number;
  hiddenUntil?: number;
}

interface Scenario {
  name: string;
  start: string;
  seconds: number;
  documentHidden?: { from: number; until: number };
  sites: Site[];
  evaluations: number;
  batches: number;
  redraws: number;
  redrawsAt?: string[];
}

interface OffsetRow {
  name: string;
  samples: { sent: number; received: number; now: number }[];
  offset: number;
  uncertainty: number;
  applied: number;
}

const { scenarios, offsets } = JSON.parse(readFileSync(new URL("../../conformance/clock.json", import.meta.url), "utf8")) as {
  scenarios: Scenario[];
  offsets: { rows: OffsetRow[] };
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function result(site: Site, at: number): string {
  if (site.kind === "now") return new Date(at).toISOString().replace(".000Z", "Z");
  let format = formatters.get(site.timeZone!);
  if (!format) formatters.set(site.timeZone!, (format = new Intl.DateTimeFormat("en-CA", { timeZone: site.timeZone, year: "numeric", month: "2-digit", day: "2-digit" })));
  return format.format(at);
}

/** The reference reading of the cadence the file describes. */
function run(scenario: Scenario) {
  const start = Date.parse(scenario.start);
  const held = new Map<Site, string>();
  for (const site of scenario.sites) if (site.hiddenUntil === undefined) held.set(site, result(site, start));
  let evaluations = 0;
  let batches = 0;
  const redrawsAt: string[] = [];
  for (let second = 1; second <= scenario.seconds; second++) {
    const hidden = scenario.documentHidden;
    if (hidden && second >= hidden.from && second < hidden.until) continue;
    const at = start + second * 1000;
    let evaluated = 0;
    for (const site of scenario.sites) {
      if (site.hiddenUntil !== undefined && second < site.hiddenUntil) continue;
      if (!held.has(site)) {
        held.set(site, result(site, at));
        continue;
      }
      evaluated += site.count;
      const next = result(site, at);
      if (next !== held.get(site)) {
        held.set(site, next);
        for (let each = 0; each < site.count; each++) redrawsAt.push(new Date(at).toISOString().replace(".000Z", "Z"));
      }
    }
    if (evaluated > 0) batches++;
    evaluations += evaluated;
  }
  return { evaluations, batches, redraws: redrawsAt.length, redrawsAt };
}

/** The reference reading: the kept sample's estimate, and whether it is applied. */
function estimate(samples: OffsetRow["samples"]) {
  const read = (sample: OffsetRow["samples"][number]) => ({
    trip: sample.received - sample.sent,
    offset: sample.now - (sample.sent + sample.received) / 2,
    uncertainty: (sample.received - sample.sent) / 2 + 1,
  });
  let kept = read(samples[0]);
  for (const sample of samples.slice(1)) {
    const fresh = read(sample);
    if (Math.abs(kept.offset - fresh.offset) > kept.uncertainty + fresh.uncertainty || fresh.trip < kept.trip) kept = fresh;
  }
  const { offset, uncertainty } = kept;
  return { offset, uncertainty, applied: Math.abs(offset) > uncertainty ? offset : 0 };
}

describe("clock.json scenarios", () => {
  it.each(scenarios.map((scenario) => [scenario.name, scenario] as const))("%s", (_name, scenario) => {
    const answer = run(scenario);
    expect(answer.evaluations).toBe(scenario.evaluations);
    expect(answer.batches).toBe(scenario.batches);
    expect(answer.redraws).toBe(scenario.redraws);
    if (scenario.redrawsAt) expect(answer.redrawsAt).toEqual(scenario.redrawsAt);
  });
});

describe("clock.json offsets", () => {
  it.each(offsets.rows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    expect(estimate(row.samples)).toEqual({ offset: row.offset, uncertainty: row.uncertainty, applied: row.applied });
  });
});
