import { readFileSync } from "node:fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";
import {
  InvokeError,
  outcomeOf,
  SEVERITY,
  Stream,
  type InvokeContext,
  type LogSinkInstance,
  type OpenUnitOptions,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { Kernel } from "../src/kernel.js";
import type { KernelMeter } from "../src/metrics/kernel-meter.js";
import { ambientInvokeContext, runWithAmbientContext } from "../src/evaluation-context.js";
import { LocalFileSource } from "../src/manifest-sources/local-file-source.js";

/**
 * Units of work — `kernel/specs/logging.md` §7.6 and vectors 19–23, `tracing.md` §2.1. The
 * fixture's probes hand a test their own resource context, so a unit is opened,
 * logged in and settled exactly as a transport's controller does it.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, "__fixtures__/units-of-work/app/telo.yaml");

type Json = Record<string, any>;
type Work = (ctx: ResourceContext, context: InvokeContext) => unknown;

const REF = { kind: "Listening.Probe", name: "listener" };
const DONE = { severity: SEVERITY.info, message: "Message handled", eventName: "acme.message" };

async function boot(env: Record<string, string> = {}) {
  const chunks: string[] = [];
  const stdout = { write: (chunk: string) => void chunks.push(String(chunk)) } as never;
  const kernel = new Kernel({ sources: [new LocalFileSource()], env, stdout });
  await kernel.load(APP);
  await kernel.boot();
  const root = (kernel as unknown as { rootContext: any }).rootContext;
  const probe = (instance: ResourceInstance) => (instance as unknown as { ctx: ResourceContext }).ctx;
  const listener = probe(root.getInstance("listener"));
  const dispatch = (name: string, instance: ResourceInstance) => (work: Work, context?: InvokeContext) =>
    listener.invokeResolved("Listening.Probe", name, instance, work, context);
  return {
    kernel,
    root,
    listener,
    /** Runs `work` in the root's `handler`, dispatched on `context`. */
    handle: dispatch("handler", root.getInstance("handler")),
    /** The same in a handler the imported library declares. */
    handleInLibrary: dispatch("libraryHandler", root.resolveImportedInstance("Listening", "libraryHandler")),
    open: (opts: Partial<OpenUnitOptions> = {}) => listener.openUnit({ ref: REF, label: "orders receive", ...opts }),
    records: () =>
      chunks
        .join("")
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Json),
    record(message: string): Json {
      const found = this.records().filter((record) => record.msg === message && record.event_name !== "telo.span");
      expect(found, `records saying '${message}'`).toHaveLength(1);
      return found[0]!;
    },
    span(name: string): Json {
      return this.records().find((record) => record.event_name === "telo.span" && record.msg === name)!;
    },
  };
}

const idOf = (record: Json): string | undefined => record.attributes?.["telo.unit.id"];

describe("which unit a record belongs to", () => {
  it("gives each of two concurrent units' lines its own id, and none to detached work or a service", async () => {
    const app = await boot();
    const [first, second] = await Promise.all([app.open(), app.open()]);
    let release!: () => void;
    const bothRunning = new Promise<void>((resolve) => (release = resolve));
    let detached: Promise<void> | undefined;
    await Promise.all([
      app.handle(async (ctx) => {
        await bothRunning;
        // A dispatch naming no context is in the unit it is made in.
        await app.handle((nested) => nested.log.info("first, nested"));
        ctx.log.info("first");
        detached = new Promise((resolve) =>
          ctx.runDetached(async () => {
            ctx.log.info("detached");
            resolve();
          }),
        );
      }, first.context),
      app.handle(async (ctx, context) => {
        release();
        await bothRunning;
        ctx.log.info("second");
        await app.root.runResolved("Listening.Server", "server", app.root.getInstance("server"), context);
      }, second.context),
    ]);
    await detached;
    await app.kernel.teardown();

    const ids = [first.context.unit!, second.context.unit!];
    expect(ids[0]).toMatch(/^[0-9a-f]{16}$/);
    expect(ids[1]).not.toBe(ids[0]);
    expect(["first", "first, nested", "second"].map((message) => idOf(app.record(message)))).toEqual([
      ids[0],
      ids[0],
      ids[1],
    ]);
    expect(idOf(app.record("detached"))).toBeUndefined();
    expect(app.record("server started").attributes).toEqual({ ownUnit: null });
  });

  it("reads a message's unit, span and exemplar from its own context, and from none when it names none", async () => {
    // The exchange of two concurrent calls every carrier's controller end writes (§9.1, §9.5).
    const vectors = JSON.parse(
      readFileSync(new URL("../../../sdk/controller-protocol/vectors/sequences.json", import.meta.url), "utf8"),
    ) as { sequences: Json[] };
    const row = vectors.sequences.find((sequence) => sequence.records !== undefined)!;
    const messages = row.frames.map((frame: Json) => JSON.parse(frame.meta) as Json);
    const app = await boot({ TRACED: "true" });
    const meter = (app.kernel as unknown as { meter: KernelMeter }).meter;
    meter.enabled = true;
    const reader = meter.addReader("delta");
    const gauge = app.listener.meter.createHistogram("acme.size");
    const spanOf = (context: Json) =>
      app.listener.traceCarrier(context as InvokeContext)!.traceparent.split("-").slice(1, 3);

    const ambient = await app.open();
    for (const { frame, call } of row.records) {
      const { type, payload } = messages[frame];
      const context: InvokeContext = payload.context ?? app.listener.rootContext();
      const expected = call === null ? undefined : messages[call].payload.context;
      // Another call is being served as the message arrives: nothing of it may be read.
      const exemplars = await runWithAmbientContext(ambient.context, async () => {
        if (type === "Log.Write") {
          app.listener.log.log(payload.severity, payload.message, payload.attributes, { context });
          return undefined;
        }
        runWithAmbientContext(context, () => gauge.record(payload.value));
        const point = (await meter.collect(reader)).scopes
          .flatMap((scope) => scope.metrics)
          .find((metric) => metric.name === "acme.size")!.points[0] as unknown as { exemplars: Json[] };
        return point.exemplars.map(({ traceId, spanId }) => [traceId, spanId]);
      });
      if (type === "Log.Write") {
        const written = app.record(payload.message);
        expect(idOf(written)).toBe(expected?.unit);
        expect([written.trace_id, written.span_id]).toEqual(expected ? spanOf(expected) : [undefined, undefined]);
      } else {
        expect(exemplars).toEqual(expected ? [spanOf(expected)] : []);
      }
    }
    await app.kernel.teardown();
  });
});

describe("the completion record", () => {
  it("is written once, at the settle call, from the opening, set and settle attributes in turn", async () => {
    const app = await boot();
    const unit = await app.open({ attributes: { "acme.queue": "orders", "acme.stage": "opened" } });
    await app.handle((ctx, context) => {
      ctx.setUnitAttributes(context, { "user.id": "user_1", "acme.stage": "handled" });
      ctx.setUnitAttributes(context, { "user.id": "user_2" });
      ctx.log.info("handling");
    }, unit.context);
    // A line is written as it is logged, never held until its unit ends.
    expect(idOf(app.record("handling"))).toBe(unit.context.unit);
    const settling = unit.settle("rejected", {
      attributes: { "acme.stage": "settled" },
      error: new InvokeError("ERR_ORDER_REJECTED", "the total is negative"),
      completionRecord: { severity: SEVERITY.warn, message: "Message refused", eventName: "acme.message" },
    });
    const written = app.record("Message refused");
    await settling;
    await unit.settle("ok", { completionRecord: { ...DONE, message: "Message refused" } });
    await app.kernel.teardown();

    expect(app.record("Message refused")).toEqual(written);
    expect(written).toMatchObject({
      level: "WARN",
      event_name: "acme.message",
      resource: { name: "listener" },
      err: { type: "ERR_ORDER_REJECTED", message: "the total is negative" },
    });
    const { "telo.unit.duration": duration, ...attributes } = written.attributes;
    expect(attributes).toEqual({
      "acme.queue": "orders",
      "acme.stage": "settled",
      "user.id": "user_2",
      "telo.unit.id": unit.context.unit,
      "telo.unit.outcome": "rejected",
      "error.type": "ERR_ORDER_REJECTED",
    });
    expect(duration).toBeGreaterThanOrEqual(0);
  });

  it("says why its unit was cancelled only when the unit's own cancellation fired", async () => {
    const app = await boot();
    const source = app.listener.createCancellationSource();
    const left = await app.open({ cancellation: source });
    source.cancel("client-disconnect");
    await left.settle("cancelled", { completionRecord: { ...DONE, message: "left" } });
    const replayed = await app.open();
    await replayed.settle("cancelled", {
      error: new InvokeError("ERR_INVOKE_CANCELLED", "the producer was cancelled"),
      completionRecord: { ...DONE, message: "replayed" },
    });
    await app.kernel.teardown();

    expect(app.record("left").attributes["telo.cancellation.reason"]).toBe("client-disconnect");
    expect(app.record("replayed").attributes).not.toHaveProperty("telo.cancellation.reason");
    expect(app.record("replayed").err.type).toBe("ERR_INVOKE_CANCELLED");
  });

  it("is judged by the opening instance's threshold, and fails no settle when what observes it throws", async () => {
    const app = await boot({ LEVEL: "warn", TRACED: "true" });
    const failing = {
      sinkId: "failing",
      level: SEVERITY.warn,
      syncFlushable: false,
      write() {
        throw new Error("the disk is full");
      },
      flush: async () => {},
      flushSync() {},
      close: async () => {},
    } satisfies LogSinkInstance;
    app.kernel.logging.pipeline.attach(failing);
    app.kernel.on("listener.Request", () => {
      throw new Error("the consumer went away");
    });
    const quiet = await app.open();
    await quiet.settle("ok", { completionRecord: { ...DONE, message: "quiet" } });
    const loud = await app.open();
    await loud.settle("failed", {
      error: new TypeError("no amount"),
      completionRecord: { ...DONE, severity: SEVERITY.error, message: "loud" },
    });
    app.kernel.logging.pipeline.detach(failing);
    await app.kernel.teardown();

    expect(app.records().filter((record) => record.msg === "quiet")).toEqual([]);
    expect(app.record("loud").attributes).toMatchObject({ "telo.unit.outcome": "failed", "error.type": "TypeError" });
    const reported = app.records().filter((record) => record.err?.message === "the consumer went away");
    expect(reported.map(idOf)).toEqual([quiet.context.unit, loud.context.unit]);
  });

  it("keeps the transport's own attributes when more were set than a record holds", async () => {
    const app = await boot();
    const unit = await app.open({ attributes: { "acme.queue": "orders" } });
    app.listener.setUnitAttributes(
      unit.context,
      Object.fromEntries(Array.from({ length: 130 }, (_, index) => [`acme.extra.${index}`, index])),
    );
    await unit.settle("ok", { attributes: { "acme.status": "done" }, completionRecord: DONE });
    await app.kernel.teardown();
    const { attributes, dropped_attributes_count: dropped } = app.record(DONE.message);
    expect(attributes).toMatchObject({ "acme.queue": "orders", "acme.status": "done", "telo.unit.outcome": "ok" });
    expect(Object.keys(attributes).filter((name) => name.startsWith("acme."))).toHaveLength(128);
    expect(dropped).toBe(4);
  });
});

describe("setting attributes on a unit", () => {
  it("refuses a name the runtime sets, and does nothing without an open unit", async () => {
    const app = await boot();
    const unit = await app.open();
    for (const name of ["error.type", "telo.unit.id"]) {
      expect(() => app.listener.setUnitAttributes(unit.context, { "user.id": "user_1", [name]: "late" })).toThrow(
        expect.objectContaining({
          code: "ERR_INVALID_VALUE",
          message: `setUnitAttributes: '${name}' is set by the runtime and cannot be given`,
        }),
      );
    }
    app.listener.setUnitAttributes(app.listener.rootContext(), { "user.id": "nobody" });
    await unit.settle("ok", { completionRecord: DONE });
    app.listener.setUnitAttributes(unit.context, { "user.id": "late" });
    await app.kernel.teardown();
    expect(app.record(DONE.message).attributes).not.toHaveProperty("user.id");
  });

  it("redacts for whoever set a value and for the opener, on the record and the span, a quieted record included", async () => {
    const app = await boot({ TRACED: "true" });
    const secrets: Work = (ctx, context) =>
      ctx.setUnitAttributes(context, {
        "root.secret": "root-secret",
        "library.secret": "library-secret",
        "root.path": "a",
        "library.path": "b",
        "user.id": "user_1",
      });
    for (const completionRecord of [DONE, null]) {
      const label = completionRecord ? "recorded" : "quieted";
      const unit = await app.open({ label, attributes: { "acme.token": "root-secret" } });
      await app.handleInLibrary(secrets, unit.context);
      await unit.settle("ok", { completionRecord });
    }
    await app.kernel.teardown();

    const censored = {
      "acme.token": "[redacted]",
      "root.secret": "[redacted]",
      "library.secret": "[redacted]",
      "root.path": "[redacted]",
      "library.path": "[redacted]",
      "user.id": "user_1",
    };
    expect(app.record(DONE.message).attributes).toMatchObject(censored);
    expect(app.span("recorded").attributes).toMatchObject(censored);
    expect(app.span("quieted").attributes).toMatchObject(censored);
  });
});

describe("a traced unit", () => {
  it("puts no secret on the debug wire, on its span's start and end events alike", async () => {
    const app = await boot({ TRACED: "true" });
    const events: string[] = [];
    app.kernel.on("*", (event) => {
      events.push(JSON.stringify(event, (_key, value) => (typeof value === "bigint" ? String(value) : value)));
    });
    const unit = await app.open({ label: "wired", attributes: { "acme.token": "root-secret" } });
    app.listener.setUnitAttributes(unit.context, { "root.secret": "root-secret" });
    await unit.settle("ok", { completionRecord: DONE });
    await app.kernel.teardown();

    const carrying = events.filter((event) => event.includes('"acme.token"'));
    expect(carrying.map((event) => JSON.parse(event).payload.phase)).toEqual(["start", "end"]);
    expect(carrying.every((event) => event.includes('"acme.token":"[redacted]"'))).toBe(true);
    expect(carrying[1]).toContain('"root.secret":"[redacted]"');
    expect(events.filter((event) => event.includes("root-secret"))).toEqual([]);
  });

  it("is one span under the upstream's, named by the unit's id, with the record's attributes", async () => {
    const app = await boot({ TRACED: "true" });
    const upstream = { trace: "4bf92f3577b34da6a3ce929d0e0e4736", parent: "00f067aa0ba902b7" };
    // Opened inside another unit's dispatch: a unit takes nothing from what is ambient.
    const outer = await app.open({ label: "outer" });
    const unit = (await app.handle(
      () =>
        app.open({
          attributes: { "acme.queue": "orders" },
          inbound: { traceparent: `00-${upstream.trace}-${upstream.parent}-01` },
        }),
      outer.context,
    )) as Awaited<ReturnType<typeof app.open>>;
    await app.handle((ctx) => ctx.log.info("handling"), unit.context);
    await unit.settle("rejected", {
      attributes: { "error.type": "tool_error" },
      completionRecord: DONE,
    });
    await outer.settle("ok", { completionRecord: null });
    await app.kernel.teardown();

    const [record, span, line] = [app.record(DONE.message), app.span("orders receive"), app.record("handling")];
    expect(span).toMatchObject({ trace_id: upstream.trace, span_id: unit.context.unit });
    expect(record).toMatchObject({ trace_id: upstream.trace, span_id: idOf(record) });
    expect([idOf(record), idOf(line)]).toEqual([unit.context.unit, unit.context.unit]);
    expect(app.span("invoke handler").attributes["telo.span.parent_span_id"]).toBe(outer.context.unit);
    const {
      "telo.span.start_time": _start,
      "telo.span.duration_ms": _duration,
      ...attributes
    } = span.attributes;
    expect(attributes).toEqual({
      "acme.queue": "orders",
      "error.type": "tool_error",
      "telo.span.outcome": "rejected",
      "telo.span.parent_span_id": upstream.parent,
    });
  });

  it("names a handler's uncoded failure alike on every span, record and point above it, and keeps the wrap as its error", async () => {
    const app = await boot({ TRACED: "true" });
    const meter = (app.kernel as unknown as { meter: KernelMeter }).meter;
    meter.enabled = true;
    const reader = meter.addReader("delta");
    const unit = await app.open();
    const thrown = await app
      .handle(
        () =>
          app.handleInLibrary(() => {
            throw new TypeError("no amount");
          }),
        unit.context,
      )
      .catch((error: unknown) => error);
    await unit.settle(outcomeOf(thrown), { error: thrown, completionRecord: DONE });
    const dispatches = (await meter.collect(reader)).scopes
      .flatMap((scope) => scope.metrics)
      .find((metric) => metric.name === "telo.dispatch.duration")!.points;
    await app.kernel.teardown();

    const spans = ["invoke libraryHandler", "invoke handler", "orders receive"].map(app.span, app);
    expect(spans.map((span) => span.attributes["error.type"])).toEqual(["TypeError", "TypeError", "TypeError"]);
    expect(
      Object.fromEntries(dispatches.map(({ attributes }) => [attributes["telo.resource.name"], attributes["error.type"]])),
    ).toEqual({ libraryHandler: "TypeError", handler: "TypeError" });
    expect(app.record(DONE.message)).toMatchObject({
      attributes: { "error.type": "TypeError", "telo.unit.outcome": "failed" },
      err: { type: "ERR_EXECUTION_FAILED", cause: { type: "TypeError", message: "no amount" } },
    });
  });

  it("shares no span id with another kernel of the process", async () => {
    const apps = [await boot({ TRACED: "true" }), await boot({ TRACED: "true" })];
    for (const app of apps) {
      for (let opened = 0; opened < 5; opened += 1) await (await app.open()).settle("ok", { completionRecord: null });
      await app.kernel.teardown();
    }
    const spans = apps.flatMap((app) =>
      app.records().filter((record) => record.event_name === "telo.span").map((record) => record.span_id),
    );
    expect(spans.length).toBeGreaterThanOrEqual(10);
    expect(new Set(spans).size).toBe(spans.length);
  });
});

describe("bindStream", () => {
  it("runs each pull and the early end in the context it is given, and is never thrown into", async () => {
    const app = await boot();
    const unit = await app.open();
    const seen: (string | undefined)[] = [];
    async function* reply() {
      try {
        for (let chunk = 0; ; chunk += 1) {
          seen.push(ambientInvokeContext()?.unit);
          yield chunk;
        }
      } finally {
        await Promise.resolve();
        seen.push(ambientInvokeContext()?.unit);
      }
    }
    const bound = app.listener.bindStream(unit.context, reply());
    expect(bound).toBeInstanceOf(Stream);
    const chunks: number[] = [];
    for await (const chunk of bound) if (chunks.push(chunk) === 2) break;
    await app.kernel.teardown();

    expect(chunks).toEqual([0, 1]);
    expect(seen).toEqual([unit.context.unit, unit.context.unit, unit.context.unit]);
    expect(bound[Symbol.asyncIterator]().throw).toBeUndefined();
  });
});

describe("the order of a completion record's attributes", () => {
  it("ends with why the unit failed, whoever named it and whatever was set", async () => {
    const app = await boot();
    const orders: string[][] = [];
    app.kernel.logging.pipeline.attach({
      sinkId: "orders",
      level: SEVERITY.trace,
      syncFlushable: true,
      write: (record) => void (record.eventName === DONE.eventName && orders.push(Object.keys(record.attributes!))),
      flush: async () => {},
      flushSync: () => {},
      close: async () => {},
    } satisfies LogSinkInstance);
    for (const set of [false, true]) {
      for (const given of [{}, { "error.type": "Given" }]) {
        const unit = await app.open({ attributes: { "acme.queue": "orders" } });
        if (set) app.listener.setUnitAttributes(unit.context, { "acme.tenant": "a" });
        await unit.settle("failed", {
          attributes: { ...given, "acme.attempt": 1 },
          error: new TypeError("broken"),
          completionRecord: DONE,
        });
      }
    }
    await app.kernel.teardown();

    const runtime = ["telo.unit.id", "telo.unit.outcome", "telo.unit.duration", "error.type"];
    const plain = ["acme.queue", "acme.attempt", ...runtime];
    const withSet = ["acme.queue", "acme.tenant", "acme.attempt", ...runtime];
    expect(orders).toEqual([plain, plain, withSet, withSet]);
  });
});
