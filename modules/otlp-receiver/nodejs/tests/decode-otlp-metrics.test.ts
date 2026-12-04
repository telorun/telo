import { describe, expect, it } from "vitest";
import { decodeMetricsJson } from "../src/decode-otlp-metrics-json.js";
import { decodeMetricsProtobuf } from "../src/decode-otlp-metrics-protobuf.js";
import { OtlpDecodeError } from "../src/otlp-decode-error.js";

describe("OTLP metrics decoding", () => {
  it("reads the protobuf encoding of a gauge", () => {
    // resource_metrics { resource { attributes { service.name: "a" } }
    //   scope_metrics { scope { name: "s" } metrics { name: "m" gauge { data_points {
    //     start_time_unix_nano: 1  time_unix_nano: 2  as_double: 1.5 } } } } }
    const hex =
      "0a42" +
      "0a15" + "0a13" + "0a0c" + "736572766963652e6e616d65" + "1203" + "0a0161" +
      "1229" + "0a03" + "0a0173" + "1222" + "0a016d" + "2a1d" + "0a1b" +
      "11" + "0100000000000000" + "19" + "0200000000000000" + "21" + "000000000000f83f";
    expect(decodeMetricsProtobuf(Buffer.from(hex, "hex"))).toEqual([
      {
        resource: { attributes: { "service.name": "a" } },
        scopes: [
          {
            scope: { name: "s" },
            metrics: [
              {
                name: "m",
                description: "",
                unit: "",
                type: "gauge",
                points: [{ attributes: {}, startTimeUnixNano: 1n, timeUnixNano: 2n, exemplars: [], value: 1.5 }],
              },
            ],
          },
        ],
      },
    ]);
  });

  it("reads the JSON encoding: 64-bit integers as strings, enums as integers, ids as hex", () => {
    const [request] = decodeMetricsJson({
      resourceMetrics: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "w" } }] },
          scopeMetrics: [
            {
              scope: { name: "shop", version: "1.0.0" },
              metrics: [
                {
                  name: "shop.latency",
                  unit: "s",
                  histogram: {
                    aggregationTemporality: 1,
                    dataPoints: [
                      {
                        attributes: [{ key: "n", value: { intValue: "3" } }],
                        startTimeUnixNano: "1",
                        timeUnixNano: "2000000000",
                        count: "3",
                        sum: 1.5,
                        bucketCounts: ["1", "2"],
                        explicitBounds: [0.5],
                        exemplars: [{ asDouble: 0.2, timeUnixNano: "2", traceId: "AB".repeat(16), spanId: "cd".repeat(8) }],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    });
    expect(request!.resource.attributes).toEqual({ "service.name": "w" });
    expect(request!.scopes[0]!.scope).toEqual({ name: "shop", version: "1.0.0" });
    expect(request!.scopes[0]!.metrics[0]).toMatchObject({
      type: "histogram",
      temporality: "delta",
      points: [
        {
          attributes: { n: 3 },
          timeUnixNano: 2_000_000_000n,
          count: 3,
          bucketCounts: [1, 2],
          explicitBounds: [0.5],
          exemplars: [{ value: 0.2, traceId: "ab".repeat(16), spanId: "cd".repeat(8) }],
        },
      ],
    });
  });

  it.each([
    ["a sum with no temporality", { sum: { dataPoints: [{ timeUnixNano: "2", asDouble: 1 }] } }],
    ["a histogram whose counts do not fit its bounds", { histogram: { aggregationTemporality: 2, dataPoints: [{ timeUnixNano: "2", count: "1", bucketCounts: ["1"], explicitBounds: [1, 2] }] } }],
    ["a point with no timestamp", { gauge: { dataPoints: [{ asDouble: 1 }] } }],
  ])("refuses %s", (_name, data) => {
    const body = { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: "m", ...data }] }] }] };
    expect(() => decodeMetricsJson(body)).toThrow(OtlpDecodeError);
  });
});
