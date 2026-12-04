import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { seriesLabelView, seriesToStore, targetOf, type IngestRequest, type SeriesDescriptor } from "../src/index.js";

const vectors = JSON.parse(readFileSync(new URL("../../conformance/telo/labels.json", import.meta.url), "utf8")) as {
  views: { name: string; series: Pick<SeriesDescriptor, "type" | "scope" | "job" | "instance" | "attributes">; labels: Record<string, string> }[];
  targets: { name: string; resource: Record<string, never>; job: string; instance: string }[];
  targetInfo: { name: string; resource: Record<string, never>; points: [number, number][]; series: any[] }[];
};

describe("the label view", () => {
  for (const row of vectors.views) it(row.name, () => expect(seriesLabelView(row.series)).toEqual(row.labels));
});

describe("the target a resource names", () => {
  for (const row of vectors.targets) it(row.name, () => expect(targetOf(row.resource)).toEqual({ job: row.job, instance: row.instance }));
});

describe("the series an ingest stores", () => {
  for (const row of vectors.targetInfo) {
    it(row.name, () => {
      const request: IngestRequest = {
        resource: { attributes: row.resource },
        scopes: [{
          scope: { name: "Shop" },
          metrics: row.points.length === 0 ? [] : [{
            type: "gauge", name: "g", unit: "", description: "",
            points: row.points.map(([, at]) => ({ attributes: {}, startTimeUnixNano: 0n, timeUnixNano: BigInt(at), exemplars: [], value: 1 })),
          }],
        }],
      };
      const info = seriesToStore(request).filter((entry) => entry.descriptor.name === "target_info");
      expect(
        info.map((entry) => ({
          name: entry.descriptor.name, job: entry.descriptor.job, instance: entry.descriptor.instance,
          attributes: entry.descriptor.attributes, scope: entry.descriptor.scope, type: entry.descriptor.type,
          points: entry.points.map((p) => ({ timeUnixNano: String(p.timeUnixNano), value: (p as { value: number }).value })),
        })),
      ).toEqual(row.series);
    });
  }

  it("keeps the replicas of one service apart and merges a repeated request", () => {
    const send = (instance: string) =>
      seriesToStore({
        resource: { attributes: { "service.name": "api", "service.instance.id": instance } },
        scopes: [{ scope: { name: "S" }, metrics: [{ type: "gauge", name: "g", unit: "", description: "", points: [{ attributes: { a: 1 }, startTimeUnixNano: 0n, timeUnixNano: 1n, exemplars: [], value: 1 }] }] }],
      })[0]!.digest;
    expect(send("a")).not.toBe(send("b"));
    expect(send("a")).toBe(send("a"));
  });
});
