import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { HOST_CLOCK, NOOP_LOGGER, type MetricBatch, type ResourceContext } from "@telorun/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { toOtlpMetricsProtobuf } from "../src/encode-otlp-metrics.js";
import { OtlpMetricSink, type OtlpMetricSinkConfig } from "../src/otlp-metric-sink-controller.js";

interface Received {
  headers: IncomingMessage["headers"];
  body: Buffer;
}

/** A collector's metrics endpoint inside the test: every request is kept, and `answer` decides the reply. */
async function collector(answer: (n: number, response: ServerResponse) => void = (_n, r) => r.writeHead(200).end()) {
  const received: Received[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received.push({ headers: request.headers, body: Buffer.concat(chunks) });
      answer(received.length, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  open.push(server);
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/metrics`, received };
}

const open: Server[] = [];
afterEach(() => {
  for (const server of open.splice(0)) server.close();
});

function recorder() {
  const drops: { cause: string; count: number | undefined }[] = [];
  const ctx = {
    logging: { recordDrop: (_id: string, cause: string, count?: number) => drops.push({ cause, count }) },
    log: NOOP_LOGGER,
    clock: HOST_CLOCK,
  } as unknown as ResourceContext;
  return { ctx, drops };
}

const FAST = { initialBackoffMs: 5, maxBackoffMs: 20, random: () => 0.5 };

function gaugeBatch(values: number[]): MetricBatch {
  return {
    resource: { attributes: { "service.name": "worker" } },
    scopes: [
      {
        scope: { name: "shop", version: "1.0.0" },
        metrics: [
          {
            name: "shop.depth",
            description: "Depth.",
            unit: "{item}",
            type: "gauge",
            points: values.map((value, i) => ({
              attributes: { queue: "a" },
              startTimeUnixNano: 1n,
              timeUnixNano: BigInt(i + 2),
              value,
              exemplars: [],
            })),
          },
        ],
      },
    ],
  };
}

function sink(config: Partial<OtlpMetricSinkConfig> & { endpoint: string }, ctx: ResourceContext, timing = FAST) {
  return new OtlpMetricSink("metrics", config, ctx, timing);
}

describe("OTLP.MetricSink", () => {
  it("sends OTLP/JSON with 64-bit integers as strings and enums as integers", async () => {
    const { url, received } = await collector();
    const { ctx } = recorder();
    const out = sink({ endpoint: url, protocol: "http/json" }, ctx);
    const batch = gaugeBatch([3]);
    batch.scopes[0]!.metrics.push({
      name: "shop.total",
      description: "",
      unit: "",
      type: "sum",
      isMonotonic: true,
      temporality: "delta",
      points: [{ attributes: {}, startTimeUnixNano: 1n, timeUnixNano: 2n, value: 7, exemplars: [] }],
    });
    out.write(batch);
    await out.flush();
    expect(received[0]!.headers["content-type"]).toBe("application/json");
    const [gauge, sum] = JSON.parse(received[0]!.body.toString()).resourceMetrics[0].scopeMetrics[0].metrics;
    expect(gauge.gauge.dataPoints[0]).toEqual({
      attributes: [{ key: "queue", value: { stringValue: "a" } }],
      startTimeUnixNano: "1",
      timeUnixNano: "2",
      asDouble: 3,
    });
    expect(sum.sum).toMatchObject({ aggregationTemporality: 1, isMonotonic: true });
  });

  it("sends the protobuf wire encoding of OTLP's metrics messages", () => {
    const batch: MetricBatch = {
      resource: { attributes: {} },
      scopes: [
        {
          scope: { name: "s" },
          metrics: [
            {
              name: "m",
              description: "",
              unit: "",
              type: "gauge",
              points: [{ attributes: {}, startTimeUnixNano: 1n, timeUnixNano: 2n, value: 1.5, exemplars: [] }],
            },
          ],
        },
      ],
    };
    // ExportMetricsServiceRequest.resource_metrics(1) > resource(1) > attributes(1) {service.name: "a"},
    // scope_metrics(2) > scope(1) {name "s"}, metrics(2) {name "m", gauge(5) > data_points(1) {
    // start_time(2) 1, time(3) 2, as_double(4) 1.5}}.
    const expected =
      "0a42" +
      "0a15" + "0a13" + "0a0c" + "736572766963652e6e616d65" + "1203" + "0a0161" +
      "1229" + "0a03" + "0a0173" + "1222" + "0a016d" + "2a1d" + "0a1b" +
      "11" + "0100000000000000" + "19" + "0200000000000000" + "21" + "000000000000f83f";
    expect(Buffer.from(toOtlpMetricsProtobuf(batch, { "service.name": "a" })).toString("hex")).toBe(expected);
  });

  it("gzips the body when asked", async () => {
    const { url, received } = await collector();
    const { ctx } = recorder();
    const out = sink({ endpoint: url, compression: "gzip", headers: { authorization: "Bearer t" } }, ctx);
    out.write(gaugeBatch([1]));
    await out.flush();
    expect(received[0]!.headers["content-encoding"]).toBe("gzip");
    expect(received[0]!.headers["content-type"]).toBe("application/x-protobuf");
    expect(received[0]!.headers.authorization).toBe("Bearer t");
    expect(gunzipSync(received[0]!.body).length).toBeGreaterThan(0);
  });

  it("cuts a batch into requests of at most maxExportBatchSize points, in order", async () => {
    const { url, received } = await collector();
    const { ctx } = recorder();
    const out = sink({ endpoint: url, protocol: "http/json", maxExportBatchSize: 2 }, ctx);
    out.write(gaugeBatch([1, 2, 3, 4, 5]));
    await out.flush();
    await out.close();
    const values = received.map((r) =>
      JSON.parse(r.body.toString()).resourceMetrics[0].scopeMetrics[0].metrics[0].gauge.dataPoints.map((p: any) => p.asDouble),
    );
    expect(values).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("sends a request again after the Retry-After the collector named", async () => {
    const { url, received } = await collector((n, response) =>
      n === 1 ? response.writeHead(503, { "retry-after": "1" }).end() : response.writeHead(200).end(),
    );
    const { ctx, drops } = recorder();
    const out = sink({ endpoint: url }, ctx);
    const started = Date.now();
    out.write(gaugeBatch([1]));
    while (received.length < 2) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    expect(received[1]!.body.equals(received[0]!.body)).toBe(true);
    await out.close();
    expect(drops).toEqual([]);
  });

  it("drops a request the collector refuses, counting its points", async () => {
    const { url, received } = await collector((_n, response) => response.writeHead(400).end("bad"));
    const { ctx, drops } = recorder();
    const out = sink({ endpoint: url }, ctx);
    out.write(gaugeBatch([1, 2]));
    await out.flush();
    await out.close();
    expect(received).toHaveLength(1);
    expect(drops).toEqual([{ cause: "sink_error", count: 2 }]);
  });

  it("drops its oldest queued requests when the buffer is full, counting each point", async () => {
    const { url } = await collector((_n, response) => response.writeHead(503, { "retry-after": "60" }).end());
    const { ctx, drops } = recorder();
    const out = sink({ endpoint: url, buffer: 3, maxExportBatchSize: 1 }, ctx);
    out.write(gaugeBatch([1, 2, 3, 4, 5]));
    expect(drops).toEqual([
      { cause: "buffer_full", count: 1 },
      { cause: "buffer_full", count: 1 },
    ]);
    await out.close();
    // The first request was in flight and the last two kept; close gives each one last attempt and counts what fails.
    expect(drops.filter((d) => d.cause === "sink_error").reduce((n, d) => n + (d.count ?? 0), 0)).toBe(3);
  });

  it("counts the data points a collector's partial success rejected", async () => {
    const { url } = await collector((_n, response) =>
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ partialSuccess: { rejectedDataPoints: "2", errorMessage: "too many series" } })),
    );
    const { ctx, drops } = recorder();
    const out = sink({ endpoint: url }, ctx);
    out.write(gaugeBatch([1, 2, 3]));
    await out.flush();
    expect(drops).toEqual([{ cause: "sink_error", count: 2 }]);
  });
});
