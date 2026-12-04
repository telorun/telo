import { describe, expect, it } from "vitest";
import { digestOf, fingerprintOf, recordedSamples } from "../src/rule-view.js";

describe("digestOf", () => {
  it("reads a group as written, whatever the order of its keys", () => {
    const one = { name: "checks", interval: "1m", rules: [{ name: "High", labels: { a: "1", b: "2" } }] };
    const other = { rules: [{ labels: { b: "2", a: "1" }, name: "High" }], interval: "1m", name: "checks" };
    expect(digestOf(one)).toBe(digestOf(other));
  });

  it("changes with any value and with the order of the rules", () => {
    const rules = [{ name: "A" }, { name: "B" }];
    expect(digestOf({ rules })).not.toBe(digestOf({ rules: [...rules].reverse() }));
    expect(digestOf({ interval: "1m" })).not.toBe(digestOf({ interval: "2m" }));
  });
});

describe("fingerprintOf", () => {
  it("names one label set by its labels alone", () => {
    expect(fingerprintOf({ alertname: "High", service: "a" })).toBe(fingerprintOf({ service: "a", alertname: "High" }));
    expect(fingerprintOf({ alertname: "High", service: "a" })).not.toBe(fingerprintOf({ alertname: "High", service: "b" }));
  });
});

describe("recordedSamples", () => {
  const stream = (read: () => void, count: number) =>
    (async function* () {
      for (let i = 0; i < count; i++) {
        read();
        yield { labels: { n: String(i) }, value: i };
      }
    })();

  it("hands a stream through without reading it, and counts what the target reads", async () => {
    let reads = 0;
    const recorded = recordedSamples({ samples: stream(() => reads++, 3) }, 0);
    expect(reads).toBe(0);
    for await (const sample of recorded.samples as AsyncIterable<unknown>) void sample;
    expect([reads, recorded.count()]).toEqual([3, 3]);
  });

  it("refuses a stream the moment it passes the limit", async () => {
    const recorded = recordedSamples({ samples: stream(() => {}, 3) }, 2);
    await expect(async () => {
      for await (const sample of recorded.samples as AsyncIterable<unknown>) void sample;
    }).rejects.toThrow("more series than the group's limit of 2");
  });

  it("refuses an answer without samples", () => {
    expect(() => recordedSamples({ rows: [] }, 0)).toThrow("has no 'samples'");
  });
});
