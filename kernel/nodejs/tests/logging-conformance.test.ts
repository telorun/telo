import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import {
  celDurationFromNanos,
  celMapFromEntries,
  celUint,
  formatUnixNano,
  parseLevelName,
  pinoLevelForSeverity,
  severityForPinoLevel,
  severityFloor,
  severityText,
  SEVERITY,
  SLOG_OFFSET,
  ManualClock,
  RecordBuffer,
  type LogRecord,
  type LogSinkInstance,
  type OnFull,
} from "@telorun/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  compileRedactionPolicy,
  ConsoleSink,
  decideColor,
  DropRegistry,
  encodeJson,
  encodePretty,
  FileSink,
  formatSpanCounter,
  formatSpanId,
  LoggingPipeline,
  normalizeAttributes,
  redactAttributes,
  ROOT_SCOPE_CONFIG,
  saltSpanId,
} from "../src/logging/index.js";

/**
 * The required test vectors of `kernel/specs/logging.md` §16.1. Numbering
 * follows the spec so a failure names the clause it violates.
 */

const FIXED_TIMESTAMP = 1_770_000_000_123_456_000n;

function collector() {
  const chunks: string[] = [];
  return {
    chunks,
    stream: { write: (chunk: string) => void chunks.push(chunk) } as unknown as NodeJS.WritableStream,
  };
}

function baseRecord(overrides: Partial<LogRecord> = {}): LogRecord {
  return {
    timestamp: FIXED_TIMESTAMP,
    severityNumber: SEVERITY.info,
    severityText: "INFO",
    message: "listening",
    ...overrides,
  };
}

describe("vector 1 — severity round-trip", () => {
  it("maps each named level to its number and back", () => {
    const expected: [string, number][] = [
      ["trace", 1],
      ["debug", 5],
      ["info", 9],
      ["warn", 13],
      ["error", 17],
      ["fatal", 21],
    ];
    for (const [name, number] of expected) {
      expect(parseLevelName(name)).toBe(number);
      expect(severityText(number)).toBe(name.toUpperCase());
    }
  });

  it("lands an unmappable source level on the range floor", () => {
    expect(parseLevelName("verbose")).toBeUndefined();
    // A source level of 7 is inside the DEBUG range (5–8).
    expect(severityFloor(7)).toBe(5);
    expect(severityText(7)).toBe("DEBUG");
  });

  it("does not resolve an Object.prototype member as a level", () => {
    // Regression: `in` matched inherited members, so parseLevelName("toString")
    // returned a Function and defeated the `?? fallback` at every call site.
    expect(parseLevelName("toString")).toBeUndefined();
    expect(parseLevelName("constructor")).toBeUndefined();
    expect(parseLevelName("hasOwnProperty")).toBeUndefined();
  });

  it("never yields severity 0, which §5.1 forbids emitting", () => {
    expect(severityFloor(0)).toBe(1);
    expect(severityFloor(-5)).toBe(1);
    expect(severityFloor(99)).toBe(21);
  });
});

describe("vector 2 — Go offset", () => {
  it("severity_number - 9 equals the slog level for all six", () => {
    const slog: Record<string, number> = { trace: -8, debug: -4, info: 0, warn: 4, error: 8, fatal: 12 };
    for (const [name, severity] of Object.entries(SEVERITY)) {
      expect(severity - SLOG_OFFSET).toBe(slog[name]);
    }
  });

  it("uses the pino table, which has no arithmetic relation", () => {
    expect(pinoLevelForSeverity(SEVERITY.info)).toBe(30);
    expect(severityForPinoLevel(50)).toBe(SEVERITY.error);
    expect(severityForPinoLevel(35)).toBeUndefined();
  });
});

describe("vector 3 — id formatting", () => {
  it("renders the u64 value 1 zero-padded, never as '1'", () => {
    expect(formatSpanId(1n)).toBe("0000000000000001");
  });

  it("omits an all-zero id rather than emitting it", () => {
    expect(formatSpanId(0n)).toBeUndefined();
  });

  it("always renders exactly 16 lowercase hex characters", () => {
    for (const value of [1n, 255n, 2n ** 63n, 2n ** 64n - 1n]) {
      const formatted = formatSpanId(value)!;
      expect(formatted).toMatch(/^[0-9a-f]{16}$/);
    }
  });
});

describe("vector 4 — span id salting", () => {
  it("does not emit the bare counter", () => {
    // The salt is per-process and random, so the first span's id is
    // overwhelmingly unlikely to be the counter itself.
    expect(formatSpanCounter(1)).not.toBe("0000000000000001");
  });

  it("keeps ids unique within one runtime", () => {
    const ids = new Set<string>();
    for (let counter = 1; counter <= 1000; counter += 1) ids.add(formatSpanCounter(counter)!);
    expect(ids.size).toBe(1000);
  });

  it("salting is bijective, so distinct counters never collide", () => {
    expect(saltSpanId(1)).not.toBe(saltSpanId(2));
  });
});

describe("vector 5 — threshold gating", () => {
  function pipelineAt(level: number) {
    const fallback = collector();
    const pipeline = new LoggingPipeline({ fallbackStream: { write: fallback.stream.write } as never, clock: new ManualClock(0) });
    const sink = collector();
    pipeline.attach(
      new ConsoleSink({
        sinkId: "console",
        level,
        env: {},
        stdout: sink.stream,
        stderr: sink.stream,
        encoding: "json",
      }),
    );
    return { pipeline, sink };
  }

  it("(a) a guarded call does not evaluate its arguments", () => {
    const { pipeline } = pipelineAt(SEVERITY.info);
    const log = pipeline.createLogger({ threshold: SEVERITY.info, redaction: compileRedactionPolicy({}) });
    const expensive = vi.fn(() => "rendered");

    if (log.enabled(SEVERITY.debug)) log.debug("msg", { value: expensive() });

    expect(expensive).not.toHaveBeenCalled();
  });

  it("(b) an unguarded suppressed call reaches no sink", () => {
    const { pipeline, sink } = pipelineAt(SEVERITY.info);
    const log = pipeline.createLogger({ threshold: SEVERITY.info, redaction: compileRedactionPolicy({}) });

    log.debug("suppressed", { value: 1 });
    expect(sink.chunks).toHaveLength(0);

    log.info("emitted", { value: 1 });
    expect(sink.chunks).toHaveLength(1);
  });

  it("(c) a deferred value on a suppressed call is never resolved", () => {
    const { pipeline } = pipelineAt(SEVERITY.info);
    const log = pipeline.createLogger({ threshold: SEVERITY.info, redaction: compileRedactionPolicy({}) });
    const toLogValue = vi.fn(() => "expensive");

    log.debug("suppressed", { deferred: { toLogValue } });

    expect(toLogValue).not.toHaveBeenCalled();
  });

  it("resolves a deferred value on the emit path", () => {
    const { pipeline, sink } = pipelineAt(SEVERITY.info);
    const log = pipeline.createLogger({ threshold: SEVERITY.info, redaction: compileRedactionPolicy({}) });

    log.info("emitted", { deferred: { toLogValue: () => "expensive" } });

    expect(sink.chunks[0]).toContain('"deferred":"expensive"');
  });
});

describe("vector 6 — redaction", () => {
  function redact(attributes: Record<string, unknown>, paths: string[]) {
    const normalized = normalizeAttributes(attributes as never).attributes;
    redactAttributes(normalized, compileRedactionPolicy({ paths }));
    return normalized;
  }

  it("redacts dot notation", () => {
    expect(redact({ a: { b: "secret" } }, ["a.b"])).toEqual({ a: { b: "[redacted]" } });
  });

  it("redacts bracket notation", () => {
    expect(redact({ a: { "b-c": "secret" } }, ['a["b-c"]'])).toEqual({ a: { "b-c": "[redacted]" } });
  });

  it("redacts a trailing wildcard", () => {
    expect(redact({ a: { x: "1", y: "2" } }, ["a.*"])).toEqual({
      a: { x: "[redacted]", y: "[redacted]" },
    });
  });

  it("redacts an array wildcard", () => {
    expect(redact({ items: [{ secret: "a" }, { secret: "b" }] }, ["items[*].secret"])).toEqual({
      items: [{ secret: "[redacted]" }, { secret: "[redacted]" }],
    });
  });

  it("supports more than one wildcard per path", () => {
    const result = redact(
      { items: [{ tokens: [{ value: "a" }, { value: "b" }] }] },
      ["items[*].tokens[*].value"],
    );
    expect(result).toEqual({ items: [{ tokens: [{ value: "[redacted]" }, { value: "[redacted]" }] }] });
  });

  it("preserves the key and replaces only the value", () => {
    const result = redact({ a: { b: "secret" } }, ["a.b"]) as { a: Record<string, unknown> };
    expect(Object.keys(result.a)).toEqual(["b"]);
  });

  it("redacts a manifest secret with no configuration at all", () => {
    const normalized = normalizeAttributes(
      { token: "s3cr3t", other: "fine" } as never,
      { secretValues: new Set(["s3cr3t"]) },
    ).attributes;
    expect(normalized).toEqual({ token: "[redacted]", other: "fine" });
  });

  it("rejects a path that would otherwise be compiled as source", () => {
    expect(() => compileRedactionPolicy({ paths: ["a[b-c]"] })).toThrow(/Invalid redaction path/);
  });

  it("remove: true over an array wildcard removes every element, not every other", () => {
    // Regression: splicing an array while iterating a precomputed index snapshot
    // left [a,b,c,d] as [b,d]. For the §14 security control that means a secret
    // in an array attribute is only partially removed.
    const normalized = normalizeAttributes({ items: ["a", "b", "c", "d"] } as never).attributes;
    redactAttributes(normalized, compileRedactionPolicy({ paths: ["items[*]"], remove: true }));
    expect(normalized).toEqual({ items: [] });
  });

  it("remove: true drops a matched object key without disturbing siblings", () => {
    const normalized = normalizeAttributes(
      { creds: { user: "u", pass: "p" } } as never,
    ).attributes;
    redactAttributes(normalized, compileRedactionPolicy({ paths: ["creds.pass"], remove: true }));
    expect(normalized).toEqual({ creds: { user: "u" } });
  });
});

describe("vector 7 — drop accounting", () => {
  it("counts drops and emits exactly one warn on recovery", () => {
    const clock = new ManualClock(0);
    const reports: unknown[] = [];
    const drops = new DropRegistry(clock, (report) => reports.push(report));

    for (let i = 0; i < 5; i += 1) drops.record("audit", "buffer_full");
    expect(reports).toHaveLength(0);

    clock.advance(1500);

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ sinkId: "audit", cause: "buffer_full", count: 5, total: 5 });
  });

  it("keeps a monotonic lifetime total", () => {
    const drops = new DropRegistry(new ManualClock(0), () => {});
    drops.record("audit", "sink_error", 3);
    drops.record("audit", "sink_error", 2);
    expect(drops.total("audit", "sink_error")).toBe(5);
    drops.dispose();
  });

  /** A pipeline whose `held` sink takes everything, and what it took. */
  function accounted() {
    const clock = new ManualClock(0);
    const pipeline = new LoggingPipeline({ fallbackStream: collector().stream, clock });
    const sink = (sinkId: string, write: (record: LogRecord) => void, flush = () => {}): LogSinkInstance => {
      const made = {
        sinkId,
        level: SEVERITY.info,
        syncFlushable: true,
        write,
        flush: async () => flush(),
        flushSync: flush,
        close: async () => {},
      };
      pipeline.attach(made);
      return made;
    };
    const held: LogRecord[] = [];
    const healthy = sink("held", (record) => void held.push(record));
    pipeline.sealBootstrap();

    /** A sink that buffers and delivers every `every` ms, losing the batch while it is down. */
    const exporter = (sinkId: string, { every = 1000, buffer = 100, onFull = "drop_new" as OnFull, down = true } = {}) => {
      const state = { down, delivered: [] as LogRecord[] };
      const waiting = new RecordBuffer({ buffer, onFull, flushIntervalMs: every }, () =>
        pipeline.recordDrop(sinkId, "buffer_full"),
      );
      const flush = () => {
        const batch = waiting.drain();
        if (batch.length === 0) return;
        if (state.down) pipeline.recordDrop(sinkId, "sink_error", batch.length);
        else state.delivered.push(...batch);
      };
      const arm = () =>
        clock.schedule(every, () => {
          arm();
          flush();
        });
      arm();
      return Object.assign(state, { sink: sink(sinkId, (record) => waiting.push(record), flush) });
    };

    /** As the kernel detaches a sink. */
    const detach = async (leaving: LogSinkInstance) => {
      await leaving.flush();
      pipeline.reportDrops(leaving);
      await leaving.flush();
      pipeline.detach(leaving);
    };

    const log = pipeline.createLogger(ROOT_SCOPE_CONFIG);
    /** Each record as its message, a drop report as the sink it is about and its counts. */
    const read = (records: LogRecord[]) =>
      records.map(({ eventName, message, attributes }) =>
        eventName === "telo.log.dropped"
          ? [attributes!["telo.log.sink"], attributes!["telo.log.dropped"], attributes!["telo.log.dropped_total"]]
          : message,
      );
    return { clock, pipeline, sink, exporter, detach, log, healthy, seen: () => read(held), read };
  }

  it("counts a drop report a throwing sink loses, and writes no other for it", () => {
    const { clock, pipeline, sink, log, seen } = accounted();
    sink("broken", () => {
      throw new Error("the disk is full");
    });
    log.info("one");
    clock.advance(10_000);
    expect(seen()).toEqual(["one", ["broken", 1, 1]]);
    expect(pipeline.dropTotal("broken", "sink_error")).toBe(2);
  });

  it.each([
    ["one quiet period", 1000],
    ["longer than a quiet period", 10_000],
  ])("reports a sink that stays down once, its buffer flushed every %s", (_every, every) => {
    const { clock, pipeline, exporter, log, seen } = accounted();
    exporter("export", { every });
    log.info("one");
    clock.advance(100_000);
    expect(seen()).toEqual(["one", ["export", 1, 1]]);
    expect(pipeline.dropTotal("export", "sink_error")).toBe(2);
  });

  it("reports two sinks that stay down once each", () => {
    const { clock, exporter, log, seen } = accounted();
    exporter("export");
    exporter("archive");
    log.info("one");
    clock.advance(100_000);
    // The second flushes between the two, so its own report counts the first it lost too.
    expect(seen()).toEqual(["one", ["export", 1, 1], ["archive", 2, 2]]);
  });

  it("brings the lost report with the next record once the sink recovers", () => {
    const { clock, exporter, log, read, seen } = accounted();
    const exported = exporter("export");
    log.info("one");
    clock.advance(10_000);
    exported.down = false;
    log.info("two");
    clock.advance(10_000);
    expect(seen()).toEqual(["one", ["export", 1, 1], "two", ["export", 1, 2]]);
    expect(read(exported.delivered)).toEqual(["two", ["export", 1, 2]]);
  });

  it("writes one report for a report and a record lost together", () => {
    const { clock, exporter, log, seen } = accounted();
    exporter("export");
    log.info("one");
    // Lost at 1 s, reported at 2 s; what follows is lost with that report at 3 s.
    clock.advance(2000);
    log.info("two");
    clock.advance(10_000);
    expect(seen()).toEqual(["one", ["export", 1, 1], "two", ["export", 2, 3]]);
  });

  it("reports a record lost after a report was delivered, one quiet period later", () => {
    const { clock, exporter, log, seen } = accounted();
    const exported = exporter("export");
    log.info("one");
    clock.advance(2000);
    exported.down = false;
    clock.advance(1000);
    exported.down = true;
    log.info("two");
    clock.advance(1999);
    expect(seen()).toEqual(["one", ["export", 1, 1], "two"]);
    clock.advance(1);
    expect(seen()).toEqual(["one", ["export", 1, 1], "two", ["export", 1, 2]]);
  });

  describe.each([["drop_new"], ["drop_old"]] as const)("a buffer full as its report is written, on_full: %s", (onFull) => {
    const saturated = () => {
      const all = accounted();
      const audit = all.exporter("audit", { every: 5000, buffer: 3, onFull, down: false });
      for (const message of ["1", "2", "3", "4", "5"]) all.log.info(message);
      all.clock.advance(4000);
      expect(all.seen().slice(5)).toEqual([["audit", 2, 2]]);
      return { ...all, audit };
    };

    it("has what the report cost reported after the next record", () => {
      const { clock, log, audit, read } = saturated();
      clock.advance(1000);
      log.info("6");
      clock.advance(10_000);
      expect(read(audit.delivered).slice(-2)).toEqual(["6", ["audit", 1, 3]]);
    });

    it("has it reported as the sink detaches when none follows", async () => {
      const { detach, audit, read } = saturated();
      await detach(audit.sink);
      expect(read(audit.delivered).at(-1)).toEqual(["audit", 1, 3]);
    });

    it("has it reported as the pipeline closes", async () => {
      const { pipeline, audit, read } = saturated();
      await pipeline.close();
      expect(read(audit.delivered).at(-1)).toEqual(["audit", 1, 3]);
    });
  });

  it("writes no lost report of a sink that has detached as another detaches", async () => {
    const { clock, exporter, detach, log, healthy, seen } = accounted();
    const exported = exporter("export");
    log.info("one");
    clock.advance(10_000);
    await detach(exported.sink);
    const written = ["one", ["export", 1, 1], ["export", 1, 2]];
    expect(seen()).toEqual(written);
    await detach(healthy);
    expect(seen()).toEqual(written);
  });

  it("counts what a console sink's stream fails to write later, and reports no lost report", async () => {
    const clock = new ManualClock(0);
    const closed = new Writable({
      write: (_chunk, _encoding, callback) => callback(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })),
    }).on("error", () => {});
    const fallback = collector();
    const held: LogRecord[] = [];
    const metered: unknown[] = [];
    const pipeline = new LoggingPipeline({ fallbackStream: fallback.stream, clock });
    pipeline.onDrop = (sinkId, cause, count) => metered.push([sinkId, cause, count]);
    pipeline.attach(new ConsoleSink({ sinkId: "console", level: SEVERITY.info, env: {}, stdout: closed, stderr: closed }));
    pipeline.attach({
      sinkId: "held",
      level: SEVERITY.info,
      syncFlushable: true,
      write: (record) => void held.push(record),
      flush: async () => {},
      flushSync: () => {},
      close: async () => {},
    });
    pipeline.sealBootstrap();
    const log = pipeline.createLogger(ROOT_SCOPE_CONFIG);
    const failed = () => new Promise((resolve) => setImmediate(resolve));
    log.info("first");
    log.info("second");
    await failed();
    // Ten quiet periods: a report that armed another would write one in each.
    for (let second = 0; second < 10; second += 1) {
      clock.advance(1000);
      await failed();
    }
    expect(held.map((record) => record.eventName ?? record.message)).toEqual(["first", "second", "telo.log.dropped"]);
    expect(held[2]!.attributes).toMatchObject({
      "telo.log.sink": "console",
      "telo.log.drop_cause": "sink_error",
      "telo.log.dropped": 2,
    });
    expect(metered).toEqual(Array(3).fill(["console", "sink_error", 1]));
    expect(fallback.chunks[0]).toBe('[telo:logging] sink "console" failed: Error: write EPIPE\n');
  });
});

describe("vector 8 — color precedence", () => {
  it("NO_COLOR='' does NOT disable color", () => {
    expect(decideColor({ setting: "auto", env: { NO_COLOR: "" }, isTTY: true })).toBe(true);
  });

  it("NO_COLOR=1 disables color", () => {
    expect(decideColor({ setting: "auto", env: { NO_COLOR: "1" }, isTTY: true })).toBe(false);
  });

  it("an explicit color: always overrides NO_COLOR", () => {
    expect(decideColor({ setting: "always", env: { NO_COLOR: "1" }, isTTY: false })).toBe(true);
  });

  it("FORCE_COLOR=0 disables, other non-empty values enable", () => {
    expect(decideColor({ setting: "auto", env: { FORCE_COLOR: "0" }, isTTY: true })).toBe(false);
    expect(decideColor({ setting: "auto", env: { FORCE_COLOR: "1" }, isTTY: false })).toBe(true);
  });

  it("falls through to the descriptor, never to a CI variable", () => {
    expect(decideColor({ setting: "auto", env: { CI: "true" }, isTTY: false })).toBe(false);
    expect(decideColor({ setting: "auto", env: {}, isTTY: true })).toBe(true);
  });

  it("TERM=dumb disables color", () => {
    expect(decideColor({ setting: "auto", env: { TERM: "dumb" }, isTTY: true })).toBe(false);
  });
});

describe("vector 15 — encoding auto resolves per sink destination", () => {
  it("resolves to pretty against a TTY and json against a pipe", () => {
    const tty = new PassThrough() as unknown as NodeJS.WritableStream & { isTTY?: boolean };
    tty.isTTY = true;
    const pipe = new PassThrough() as unknown as NodeJS.WritableStream;

    const ttyChunks: string[] = [];
    const pipeChunks: string[] = [];
    (tty as unknown as PassThrough).on("data", (c) => ttyChunks.push(String(c)));
    (pipe as unknown as PassThrough).on("data", (c) => pipeChunks.push(String(c)));

    const ttySink = new ConsoleSink({
      sinkId: "tty",
      level: SEVERITY.trace,
      env: { NO_COLOR: "1" },
      stdout: tty,
      stderr: tty,
    });
    const pipeSink = new ConsoleSink({
      sinkId: "pipe",
      level: SEVERITY.trace,
      env: {},
      stdout: pipe,
      stderr: pipe,
    });

    ttySink.write(baseRecord());
    pipeSink.write(baseRecord());

    expect(ttyChunks.join("")).toContain("INFO ");
    expect(ttyChunks.join("")).not.toContain('"msg"');
    expect(pipeChunks.join("")).toContain('"msg":"listening"');
  });
});

describe("vector 16 — per-sink level", () => {
  it("creates the record once and offers it to each sink's own level", () => {
    const consoleOut = collector();
    const pipeline = new LoggingPipeline({ fallbackStream: { write: () => {} }, clock: new ManualClock(0) });
    const dir = mkdtempSync(join(tmpdir(), "telo-log-"));
    const file = join(dir, "audit.jsonl");

    pipeline.attach(
      new ConsoleSink({
        sinkId: "console",
        level: SEVERITY.warn,
        env: {},
        stdout: consoleOut.stream,
        stderr: consoleOut.stream,
        encoding: "json",
      }),
    );
    const fileSink = new FileSink({
      sinkId: "audit",
      level: SEVERITY.debug,
      destination: file,
      onDrop: () => {},
      clock: new ManualClock(0),
    });
    pipeline.attach(fileSink);

    const log = pipeline.createLogger({ threshold: SEVERITY.info, redaction: compileRedactionPolicy({}) });
    log.debug("debug-only");
    fileSink.flushSync();

    expect(consoleOut.chunks).toHaveLength(0);
    expect(readFileSync(file, "utf8")).toContain('"msg":"debug-only"');

    rmSync(dir, { recursive: true, force: true });
  });
});

describe("vector 17 — fatal flush tiering", () => {
  it("is durable on a file sink by the time log() returns, and never exits", () => {
    const dir = mkdtempSync(join(tmpdir(), "telo-log-"));
    const file = join(dir, "fatal.jsonl");
    const pipeline = new LoggingPipeline({ fallbackStream: { write: () => {} }, clock: new ManualClock(0) });
    pipeline.attach(
      new FileSink({ sinkId: "audit", level: SEVERITY.trace, destination: file, onDrop: () => {}, clock: new ManualClock(0) }),
    );

    const log = pipeline.createLogger({ threshold: SEVERITY.trace, redaction: compileRedactionPolicy({}) });
    log.fatal("going down");

    // Read immediately: no await, no scheduler turn. The process is still alive,
    // because severity never implies control flow (D5).
    expect(readFileSync(file, "utf8")).toContain('"msg":"going down"');

    rmSync(dir, { recursive: true, force: true });
  });
});

describe("file sink flush interval", () => {
  it("writes what it buffered each time its clock passes the interval", () => {
    const dir = mkdtempSync(join(tmpdir(), "telo-log-"));
    const file = join(dir, "audit.jsonl");
    const clock = new ManualClock(0);
    const sink = new FileSink({ sinkId: "audit", level: SEVERITY.trace, destination: file, onDrop: () => {}, clock });
    sink.write(baseRecord({ message: "first" }));
    clock.advance(1000);
    sink.write(baseRecord({ message: "second" }));
    clock.advance(1000);

    expect(readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line).msg)).toEqual([
      "first",
      "second",
    ]);
    void sink.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("vector 18 — encoding golden files", () => {
  const golden = baseRecord({
    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
    spanId: "00f067aa0ba902b7",
    resource: { kind: "Http.Server", name: "api", id: "Http.Server.api" },
    module: "http-server",
    scope: "Api",
    attributes: { "net.host.port": 8080 },
  });

  it("encodes byte-identically under json", () => {
    expect(encodeJson(golden)).toBe(
      '{"time":"2026-02-02T02:40:00.123456000Z","level":"INFO","severity":9,"msg":"listening",' +
        '"trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","span_id":"00f067aa0ba902b7",' +
        '"resource":{"kind":"Http.Server","name":"api","id":"Http.Server.api"},' +
        '"module":"http-server","scope":"Api","attributes":{"net.host.port":8080}}',
    );
  });

  it("writes a CEL timestamp, duration, uint and int-keyed map attribute in plain form", () => {
    const { attributes } = normalizeAttributes({
      at: new Date("2026-01-15T07:30:00Z"),
      took: celDurationFromNanos(5400n * 1_000_000_000n),
      count: celUint(7n),
      // The value domain's own map container — a host `Map` is not a CEL map.
      byInt: celMapFromEntries([1n, "one"]),
    } as never);
    expect(encodeJson(baseRecord({ attributes }))).toContain(
      '"attributes":{"at":"2026-01-15T07:30:00.000Z","byInt":{"1":"one"},"count":7,"took":"5400s"}',
    );
  });

  it("renders nanosecond precision with a Z suffix", () => {
    expect(formatUnixNano(FIXED_TIMESTAMP)).toBe("2026-02-02T02:40:00.123456000Z");
  });

  it("emits attribute keys in sorted order for cross-runtime byte-identity", () => {
    // §11.1: attribute keys are arbitrary and must be sorted so a Node runtime
    // (insertion order) and a Rust one (BTreeMap) produce the same bytes. Keys
    // are supplied out of order; the encoding must sort them, recursively.
    const line = encodeJson(
      baseRecord({ attributes: { zeta: 1, alpha: { yankee: 2, bravo: 3 } } }),
    );
    expect(line).toContain('"attributes":{"alpha":{"bravo":3,"yankee":2},"zeta":1}');
  });

  it("encodes an integer and bytes the same with the default byte encoding and a custom one", () => {
    const attributes = {
      zeta: [1n, { bytes: new Uint8Array([1, 2, 3]), big: 9007199254740993n }],
      alpha: new Uint8Array([255]),
      buffer: Buffer.from([1, 2, 3]),
      nothing: null,
    };
    const line = encodeJson(baseRecord({ attributes }));
    expect(line).toContain(
      '"attributes":{"alpha":"/w==","buffer":"AQID","nothing":null,"zeta":[1,{"big":"9007199254740993","bytes":"AQID"}]}',
    );
    const custom = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
    expect(encodeJson(baseRecord({ attributes }), { encodeBytes: custom })).toBe(line);
  });

  it("formats each record's own second, whatever order records come in", () => {
    const second = 1_000_000_000n;
    expect([0n, 1n, second, 5n, second + 42n].map(formatUnixNano)).toEqual([
      "1970-01-01T00:00:00.000000000Z",
      "1970-01-01T00:00:00.000000001Z",
      "1970-01-01T00:00:01.000000000Z",
      "1970-01-01T00:00:00.000000005Z",
      "1970-01-01T00:00:01.000000042Z",
    ]);
  });

  it("keeps attributes in the order given when a structured one stands between scalars", () => {
    const { attributes } = normalizeAttributes({ b: 1, a: { x: "s" }, c: "t", d: undefined } as never);
    expect(Object.entries(attributes!)).toEqual([["b", 1], ["a", { x: "s" }], ["c", "t"], ["d", null]]);
  });

  it("renders the pretty layout of §11.2", () => {
    const line = encodePretty(golden, { color: false });
    // The time field is local-timezone, so it is asserted by shape; everything
    // after it is fixed and asserted literally.
    const [time, ...rest] = line.split("  ");
    expect(time).toMatch(/^\d{2}:\d{2}:\d{2}\.\d{3}$/);
    expect(rest.join("  ")).toBe("INFO   Http.Server.api  listening  net.host.port=8080");
  });

  it("pads the level to 5 characters and never colors the message", () => {
    const warn = encodePretty(baseRecord({ severityNumber: 13, severityText: "WARN" }), {
      color: true,
    });
    expect(warn).toContain("\u001b[33mWARN \u001b[0m");
    expect(warn).toContain("listening");
    expect(warn).not.toContain("\u001b[33mlistening");
  });
});

describe("§6.3 — limits are applied by bounded iteration", () => {
  it("drops attributes past the count limit and reports the count", () => {
    const attributes: Record<string, unknown> = {};
    for (let i = 0; i < 200; i += 1) attributes[`k${i}`] = i;
    const result = normalizeAttributes(attributes as never);
    expect(Object.keys(result.attributes!)).toHaveLength(128);
    expect(result.droppedCount).toBe(72);
  });

  it("replaces an over-deep subtree rather than recursing", () => {
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 40; i += 1) deep = { nested: deep };
    const result = normalizeAttributes({ deep } as never);
    expect(JSON.stringify(result.attributes)).toContain("[depth exceeded]");
  });

  it("survives a cycle without diverging", () => {
    const cyclic: Record<string, unknown> = { name: "root" };
    cyclic["self"] = cyclic;
    const result = normalizeAttributes({ cyclic } as never);
    expect(JSON.stringify(result.attributes)).toContain("[circular]");
  });

  it("does not mislabel a value shared between siblings as circular", () => {
    const shared = { id: 1 };
    const result = normalizeAttributes({ a: shared, b: shared } as never);
    expect(result.attributes).toEqual({ a: { id: 1 }, b: { id: 1 } });
  });

  it("catches a throwing deferred value instead of propagating it", () => {
    const result = normalizeAttributes({
      bad: {
        toLogValue() {
          throw new Error("boom");
        },
      },
    } as never);
    expect(result.attributes!["bad"]).toContain("deferred value threw");
  });
});

describe("§8.3 — child loggers", () => {
  it("merges bound attributes with record attributes winning", () => {
    const sink = collector();
    const pipeline = new LoggingPipeline({ fallbackStream: { write: () => {} }, clock: new ManualClock(0) });
    pipeline.attach(
      new ConsoleSink({
        sinkId: "console",
        level: SEVERITY.trace,
        env: {},
        stdout: sink.stream,
        stderr: sink.stream,
        encoding: "json",
      }),
    );

    const log = pipeline
      .createLogger({ threshold: SEVERITY.trace, redaction: compileRedactionPolicy({}) })
      .with({ component: "db", shared: "bound" });

    log.info("query", { shared: "record" });

    const parsed = JSON.parse(sink.chunks[0]!) as { attributes: Record<string, unknown> };
    expect(parsed.attributes).toEqual({ component: "db", shared: "record" });
  });
});

describe("§8.4 — logging never breaks the application", () => {
  it("does not throw when a sink throws, and reports out-of-band", () => {
    const fallback: string[] = [];
    const pipeline = new LoggingPipeline({
      fallbackStream: { write: (chunk: string) => void fallback.push(chunk) },
      clock: new ManualClock(0),
    });
    pipeline.attach({
      sinkId: "broken",
      level: SEVERITY.trace,
      syncFlushable: true,
      write() {
        throw new Error("disk on fire");
      },
      flush: async () => {},
      flushSync: () => {},
      close: async () => {},
    });

    const log = pipeline.createLogger({ threshold: SEVERITY.trace, redaction: compileRedactionPolicy({}) });

    expect(() => log.info("still fine")).not.toThrow();
    expect(fallback.join("")).toContain('sink "broken" failed');
  });
});
