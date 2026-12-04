import type { ResourceManifest } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import { StaticAnalyzer } from "../src/analyzer.js";
import { metricViewProblems } from "../src/metric-view.js";
import { withSyntheticPositions } from "../src/with-synthetic-positions.js";

/** `METRIC_VIEW_INVALID`: a `metrics.views[]` entry the kernel cannot apply. */
function viewFindings(views: unknown[]) {
  return new StaticAnalyzer()
    .analyze(
      withSyntheticPositions([
        { kind: "Telo.Application", metadata: { name: "App", module: "App" }, metrics: { views } },
      ] as unknown as ResourceManifest[]),
    )
    .filter((d) => d.code === "METRIC_VIEW_INVALID")
    .map((d) => ({ path: (d.data as { path: string }).path, message: d.message }));
}

describe("METRIC_VIEW_INVALID", () => {
  it("refuses a view naming two aggregations, or none", () => {
    expect(viewFindings([{ instrument: "telo.dispatch.duration", aggregation: { sum: {}, drop: {} } }])).toEqual([
      {
        path: "metrics.views[0].aggregation",
        message: "Telo.Application/App: metrics.views[0] names 2 aggregations (sum, drop): a view takes exactly one.",
      },
    ]);
    expect(viewFindings([{ instrument: "x", aggregation: {} }]).map((f) => f.path)).toEqual([
      "metrics.views[0].aggregation",
    ]);
  });

  it("refuses explicit bucket boundaries that are not strictly increasing", () => {
    expect(
      viewFindings([{ instrument: "x", aggregation: { explicitBucketHistogram: { boundaries: [1, 1, 2] } } }]),
    ).toEqual([
      {
        path: "metrics.views[0].aggregation.explicitBucketHistogram.boundaries[1]",
        message:
          "Telo.Application/App: metrics.views[0] bucket boundaries must be strictly increasing, but 1 follows 1.",
      },
    ]);
  });

  it("refuses an aggregation a runtime instrument the view selects cannot take", () => {
    expect(viewFindings([{ instrument: "process.uptime", aggregation: { sum: {} } }]).map((f) => f.message)).toEqual([
      "Telo.Application/App: metrics.views[0] selects 'process.uptime': aggregation 'sum' cannot aggregate an observable gauge: use one of drop, lastValue.",
    ]);
    // A wildcard is judged against every runtime instrument it selects.
    expect(viewFindings([{ instrument: "telo.dispatch.*", aggregation: { lastValue: {} } }]).length).toBe(2);
  });

  it("refuses a rename beside a wildcard selector", () => {
    expect(viewFindings([{ instrument: "telo.*", name: "renamed" }]).map((f) => f.path)).toEqual([
      "metrics.views[0].name",
    ]);
  });

  it("accepts a view the kernel can apply, and judges no computed value", () => {
    expect(
      viewFindings([
        { instrument: "telo.dispatch.duration", aggregation: { explicitBucketHistogram: { boundaries: [0.1, 1, 10] } } },
        { instrument: "telo.*", aggregation: { drop: {} } },
        { instrument: "acme.queue.depth", name: "queue.depth", attributes: ["queue"], cardinalityLimit: 10 },
      ]),
    ).toEqual([]);
    expect(metricViewProblems({ instrument: "x", aggregation: { explicitBucketHistogram: { boundaries: {} } } })).toEqual([]);
  });
});
