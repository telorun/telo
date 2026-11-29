// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clockSeconds, setClockSource } from "../src/browser/ambient-roots.js";
import { evaluate } from "../src/browser/delegated.js";
import { pageClock } from "../src/browser/page-clock.js";
import { appliedOffset, estimateOffset, keepSample, type OffsetSample } from "../src/browser/server-clock.js";
import { expressionOf, rootsOf } from "./delegated-support.js";

const file = JSON.parse(readFileSync(join(import.meta.dirname, "../../../ui/conformance/clock.json"), "utf8")) as {
  scenarios: Scenario[];
  offsets: { rows: { name: string; samples: OffsetSample[]; offset: number; uncertainty: number; applied: number }[] };
};

interface Scenario {
  name: string;
  start: string;
  seconds: number;
  documentHidden?: { from: number; until: number };
  sites: { id: string; kind: "now" | "dateIn"; timeZone?: string; count: number; hiddenUntil?: number }[];
  evaluations: number;
  batches: number;
  redraws: number;
  redrawsAt?: string[];
}

/** Past the animation frame a second's tick is drawn in: a site is drawn at a second once that second's batch is done. */
const FRAME = 50;

let visibility: DocumentVisibilityState = "visible";
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  setClockSource(() => Date.now());
});
afterEach(() => {
  vi.useRealTimers();
  delete (document as { visibilityState?: unknown }).visibilityState;
});

/** The scenario run against the real scheduler on fake timers, every site the evaluator's own reading of `clock`. */
function run(scenario: Scenario) {
  vi.setSystemTime(new Date(scenario.start));
  const origin = Date.now();
  let evaluations = 0;
  let redraws = 0;
  const redrawsAt: string[] = [];
  const batchSeconds = new Set<number>();
  const stops: (() => void)[] = [];
  const draw = (kind: "now" | "dateIn", timeZone?: string) => {
    const binding = expressionOf(kind === "now" ? "clock.now" : `dateIn(clock.now, ${JSON.stringify(timeZone)})`);
    let registered = false;
    const stop = pageClock.register({
      evaluate: () => {
        if (registered) {
          evaluations++;
          batchSeconds.add(clockSeconds());
        }
        return JSON.stringify(evaluate(binding, rootsOf()));
      },
      redraw: () => {
        redraws++;
        redrawsAt.push(new Date(clockSeconds() * 1000).toISOString().replace(".000Z", "Z"));
      },
    });
    registered = true;
    stops.push(stop);
  };
  for (const site of scenario.sites) if (site.hiddenUntil === undefined) for (let n = 0; n < site.count; n++) draw(site.kind, site.timeZone);

  // What happens between ticks, in order, at a millisecond of the run. A site drawn then is read once, as its first reading, which counts nowhere.
  const events: [number, () => void][] = [];
  for (const site of scenario.sites) {
    if (site.hiddenUntil !== undefined) events.push([site.hiddenUntil * 1000 + FRAME, () => { for (let n = 0; n < site.count; n++) draw(site.kind, site.timeZone); }]);
  }
  if (scenario.documentHidden) {
    const { from, until } = scenario.documentHidden;
    events.push([from * 1000 - 1, () => { visibility = "hidden"; document.dispatchEvent(new Event("visibilitychange")); }]);
    events.push([until * 1000, () => { visibility = "visible"; document.dispatchEvent(new Event("visibilitychange")); }]);
  }
  events.sort((a, b) => a[0] - b[0]);
  let elapsed = 0;
  for (const [at, happen] of events) {
    vi.advanceTimersByTime(at - elapsed);
    elapsed = at;
    happen();
  }
  vi.advanceTimersByTime(scenario.seconds * 1000 + 100 - elapsed);
  const result = { evaluations, redraws, redrawsAt: [...redrawsAt], batches: batchSeconds.size };
  for (const stop of stops) stop();
  return result;
}

describe("clock.json scenarios", () => {
  it.each(file.scenarios.map((scenario) => [scenario.name, scenario] as const))("%s", (_name, scenario) => {
    const result = run(scenario);
    expect(result.evaluations).toBe(scenario.evaluations);
    expect(result.batches).toBe(scenario.batches);
    expect(result.redraws).toBe(scenario.redraws);
    if (scenario.redrawsAt !== undefined) expect(result.redrawsAt).toEqual(scenario.redrawsAt);
  }, 120_000);
});

describe("clock.json offsets", () => {
  it.each(file.offsets.rows.map((row) => [row.name, row] as const))("%s", (_name, row) => {
    const kept = row.samples.reduce<OffsetSample | undefined>((held, sample) => keepSample(held, sample), undefined)!;
    expect(estimateOffset(kept)).toEqual({ offset: row.offset, uncertainty: row.uncertainty });
    expect(appliedOffset(kept)).toBe(row.applied);
  });
});
