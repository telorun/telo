import { HOST_CLOCK, NOOP_LOGGER, type LogRecord, type LoggingHost, type ResourceContext } from "@telorun/sdk";
import { describe, expect, it, vi } from "vitest";
import { create } from "../src/otlp-sink-controller.js";

function stubContext(): ResourceContext {
  const logging: LoggingHost = {
    levelFor: () => 9,
    recordDrop: () => {},
  };
  return { logging, log: NOOP_LOGGER, clock: HOST_CLOCK } as unknown as ResourceContext;
}

/** A stub context whose `recordDrop` accumulates the reported count. */
function countingContext(): { ctx: ResourceContext; dropped(): number } {
  let dropped = 0;
  const logging: LoggingHost = {
    levelFor: () => 9,
    recordDrop: (_sinkId, _cause, count = 1) => {
      dropped += count;
    },
  };
  return {
    ctx: { logging, log: NOOP_LOGGER, clock: HOST_CLOCK } as unknown as ResourceContext,
    dropped: () => dropped,
  };
}

describe("Otlp.Sink", () => {
  it("rejects on_full: block rather than silently degrading to dropping", async () => {
    // §10.3: `on_full` exists so an operator can state durability intent.
    // Substituting `drop_new` would hand back the opposite guarantee, discovered
    // from a gap in an audit trail rather than from an error.
    await expect(
      create(
        { endpoint: "https://collector.invalid/v1/logs", on_full: "block", metadata: { name: "audit" } },
        stubContext(),
      ),
    ).rejects.toThrow(/on_full: block is not supported/);
  });

  it("names the offending sink in the diagnostic", async () => {
    await expect(
      create(
        { endpoint: "https://collector.invalid/v1/logs", on_full: "block", metadata: { name: "audit" } },
        stubContext(),
      ),
    ).rejects.toThrow(/"audit"/);
  });

  it("is the sink itself, and declares that it cannot be synchronously flushed", async () => {
    // The kernel attaches the instance `logging.sinks` lists, so the instance
    // must expose the sink contract directly.
    const sink = (await create(
      { endpoint: "https://collector.invalid/v1/logs", metadata: { name: "shipped" } },
      stubContext(),
    )) as unknown as { syncFlushable: boolean; sinkId: string; flushSync(): void; close(): Promise<void> };

    // Delivery is a network round-trip; blocking a producer on it would be a
    // deadlock on an event loop, not durability (§10.5).
    expect(sink.syncFlushable).toBe(false);
    expect(sink.sinkId).toBe("shipped");
    expect(() => sink.flushSync()).not.toThrow();
    await sink.close();
  });

  it("batches records and POSTs OTLP/JSON on flush", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const instance = (await create(
      { endpoint: "https://collector.invalid/v1/logs", metadata: { name: "shipped" } },
      stubContext(),
    )) as unknown as { write(r: LogRecord): void; flush(): Promise<void> };

    instance.write({
      timestamp: 1_770_000_000_123_456_000n,
      severityNumber: 9,
      severityText: "INFO",
      message: "listening",
    });
    await instance.flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string) as {
      resourceLogs: { scopeLogs: { logRecords: Record<string, unknown>[] }[] }[];
    };
    const record = body.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!;
    // §11.3: 64-bit fields are decimal strings, enums are integers.
    expect(record["timeUnixNano"]).toBe("1770000000123456000");
    expect(record["severityNumber"]).toBe(9);
    expect(record["body"]).toEqual({ stringValue: "listening" });

    vi.unstubAllGlobals();
  });

  it("counts the whole lost batch on export failure, not one per failure", async () => {
    // Regression: a failed export dropped `records.length` records but counted 1,
    // so a shutdown report understated losses by up to a full buffer.
    const fetchMock = vi.fn(async () => new Response(null, { status: 503, statusText: "Unavailable" }));
    vi.stubGlobal("fetch", fetchMock);
    const stderrWrites: string[] = [];
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        stderrWrites.push(String(chunk));
        return true;
      });

    const { ctx, dropped } = countingContext();
    const instance = (await create(
      { endpoint: "https://collector.invalid/v1/logs", metadata: { name: "shipped" } },
      ctx,
    )) as unknown as { write(r: LogRecord): void; flush(): Promise<void> };

    for (let i = 0; i < 7; i += 1) {
      instance.write({
        timestamp: 1n,
        severityNumber: 9,
        severityText: "INFO",
        message: `r${i}`,
      });
    }
    await instance.flush();

    expect(dropped()).toBe(7);
    // The reason is surfaced on the fallback stream, not swallowed.
    expect(stderrWrites.join("")).toMatch(/export to .* failed: HTTP 503/);

    stderrSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  // A `!cel` buffer arrives as an int64, a YAML literal as a number.
  it.each([2, 2n])("bounds the buffer at %s records either way", async (buffer) => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { ctx, dropped } = countingContext();
    const instance = (await create(
      { endpoint: "https://collector.invalid/v1/logs", buffer, metadata: { name: "shipped" } },
      ctx,
    )) as unknown as { write(r: LogRecord): void; flush(): Promise<void> };

    for (let i = 0; i < 3; i += 1) {
      instance.write({ timestamp: 1n, severityNumber: 9, severityText: "INFO", message: `r${i}` });
    }
    await instance.flush();

    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string) as {
      resourceLogs: { scopeLogs: { logRecords: unknown[] }[] }[];
    };
    expect(body.resourceLogs[0]!.scopeLogs[0]!.logRecords).toHaveLength(2);
    expect(dropped()).toBe(1);

    vi.unstubAllGlobals();
  });

  it("refuses a buffer no number holds exactly, naming the sink", async () => {
    await expect(
      create(
        { endpoint: "https://collector.invalid/v1/logs", buffer: 2n ** 64n, metadata: { name: "shipped" } },
        stubContext(),
      ),
    ).rejects.toThrow(/Sink "shipped": 'buffer' must be an integer/);
  });

  it("refuses a timeout that is not a duration, naming the sink", async () => {
    await expect(
      create(
        { endpoint: "https://collector.invalid/v1/logs", timeout: "5s", metadata: { name: "shipped" } },
        stubContext(),
      ),
    ).rejects.toThrow(/Sink "shipped": 'timeout' must be a duration/);
  });
});
