import {
  nowUnixNano,
  severityText as canonicalSeverityText,
  SEVERITY,
  type ErrorValue,
  type LogAttributes,
  type LogAttributesInput,
  type LogOptions,
  type Logger,
  type LogRecord,
  type ResourceRef,
  type Clock,
  UNCANCELLABLE_CONTEXT,
} from "@telorun/sdk";
import type { CallIdentityProvider } from "./call-identity.js";
import { ConsoleSink } from "./console-sink.js";
import { DropRegistry, PIPELINE_SINK_ID, type DropReport, type SinkAccount } from "./drop-accounting.js";
import type { DropCause, LogSinkInstance } from "./log-sink.js";
import { DEFAULT_ATTRIBUTE_LIMITS, normalizeAttributes, type AttributeLimits, type NormalizedAttributes } from "./normalize-attributes.js";
import { EMPTY_REDACTION_POLICY, redactAttributes, redactError, type RedactionPolicy } from "./redact-attributes.js";
import { Sampler, type SamplingConfig } from "./sampler.js";
import type { ScopeConfig } from "./scope-config.js";

export type { ScopeConfig } from "./scope-config.js";
import { toErrorValue } from "./to-error-value.js";
import { errorRedactionOf } from "../scope-run-redaction.js";

/**
 * The emission pipeline — `kernel/specs/logging.md` §10.1:
 *
 *     controller → Logger → [threshold] → [redaction] → [sampling] → fan-out → Sink₁..Sinkₙ
 *
 * Redaction runs **before** serialization and before any sink sees the record.
 *
 * The logger core is deliberately independent of the sink set (D1): the debug
 * wire is *one sink*, not the pipeline. Logging works with no debug consumer
 * attached and with tracing off, and no sink depends on the event bus — which
 * short-circuits to zero cost when unsubscribed and therefore cannot carry logs.
 */

/** The attribute naming the unit of work a record belongs to (§7.6). */
export const UNIT_ID_ATTRIBUTE = "telo.unit.id";

export const ROOT_SCOPE_CONFIG: ScopeConfig = {
  threshold: SEVERITY.info,
  redaction: EMPTY_REDACTION_POLICY,
};

export interface PipelineOptions {
  /** The process's real stderr — the fallback diagnostic stream of §8.4. This is
   *  the one place a logger may not surface an error inline; it is reported
   *  out-of-band, never swallowed. */
  fallbackStream: { write(chunk: string): unknown };
  /** The kernel's clock, which the sampling windows, the drop reports' quiet period and
   *  the fallback stream's rate limit run on. Records keep the host's real time. */
  clock: Clock;
  callIdentity?: CallIdentityProvider;
  limits?: AttributeLimits;
  /** Records held before the first declared sink attaches, replayed in order
   *  (§12.1). Bounded, and overflow is counted like any other drop. */
  bootstrapCapacity?: number;
}

const DEFAULT_BOOTSTRAP_CAPACITY = 1024;
const FALLBACK_REPORT_INTERVAL_MS = 5000;

interface AttachedSink {
  readonly sink: LogSinkInstance;
  /** Its drop account, held here so handing it a record looks nothing up. */
  readonly drops: SinkAccount;
}

export class LoggingPipeline {
  readonly #sinks: AttachedSink[] = [];
  readonly #drops: DropRegistry;
  readonly #fallback: { write(chunk: string): unknown };
  readonly #limits: AttributeLimits;
  readonly #bootstrapCapacity: number;
  readonly #clock: Clock;
  #callIdentity: CallIdentityProvider | undefined;
  #entryDirectory: (() => string | undefined) | undefined;

  /** Bumped whenever the sink set changes, so a logger's cached gate
   *  invalidates without every logger being tracked and rewritten (§12.4). */
  #gateVersion = 0;
  #gateCache = new Map<number, number>();

  #bootstrap: LogRecord[] | undefined = [];
  #bootstrapDropped = 0;
  readonly #samplers = new Map<ScopeConfig, Sampler>();
  readonly #lastFallbackReport = new Map<string, number>();

  constructor(options: PipelineOptions) {
    this.#fallback = options.fallbackStream;
    this.#clock = options.clock;
    this.#callIdentity = options.callIdentity;
    this.#limits = options.limits ?? DEFAULT_ATTRIBUTE_LIMITS;
    this.#bootstrapCapacity = options.bootstrapCapacity ?? DEFAULT_BOOTSTRAP_CAPACITY;
    this.#drops = new DropRegistry(options.clock, (report) => this.#reportDrops(report));
  }

  /** Wire what says which unit of work and span a record belongs to, so §7.2's attachment
   *  needs no cooperation from the controller. */
  setCallIdentityProvider(provider: CallIdentityProvider | undefined): void {
    this.#callIdentity = provider;
  }

  get limits(): AttributeLimits {
    return this.#limits;
  }

  /** The directory a failure's `stack` names files relative to — the entry module's. */
  setEntryDirectoryProvider(provider: (() => string | undefined) | undefined): void {
    this.#entryDirectory = provider;
  }

  /** A thrown value as a record's error, as a log line writes it: frames and `stack`
   *  relative to the entry directory, the scope's redaction applied. */
  errorValueOf(thrown: unknown, scope: ScopeConfig): ErrorValue {
    const error = toErrorValue(thrown, scope.redaction.censor, { entryDirectory: this.#entryDirectory?.() });
    redactError(error, scope.redaction);
    return runRedactedError(error, thrown, scope);
  }

  get sinkCount(): number {
    return this.#sinks.length;
  }

  /**
   * Attach a sink and replay the bootstrap backlog into it, in original order.
   * Attaching changes the minimum-level gate, so it is recomputed and the new
   * threshold propagates to guests (§12.4).
   */
  attach(sink: LogSinkInstance): void {
    if (sink instanceof ConsoleSink) {
      sink.onWriteFailed = (error) => this.#sinkFailed(sink.sinkId, error);
    }
    const attached = { sink, drops: this.#drops.account(sink.sinkId) };
    this.#sinks.push(attached);
    this.#invalidateGate();
    if (this.#bootstrap) {
      for (const record of this.#bootstrap) {
        if (record.severityNumber >= sink.level) this.#writeTo(attached, record, false);
      }
    }
  }

  detach(sink: LogSinkInstance): void {
    const index = this.#sinks.findIndex((attached) => attached.sink === sink);
    if (index >= 0) this.#sinks.splice(index, 1);
    this.#invalidateGate();
  }

  /**
   * Stop holding records for replay. Called once every declared sink has
   * attached: the bootstrap buffer covers the pre-attach window, and a consumer
   * connecting later (the debug wire) wants the live stream, not the whole
   * process history.
   */
  sealBootstrap(): void {
    if (this.#bootstrapDropped > 0) {
      this.#drops.record(PIPELINE_SINK_ID, "buffer_full", this.#bootstrapDropped);
      this.#bootstrapDropped = 0;
    }
    this.#bootstrap = undefined;
  }

  /**
   * The severity at or above which a record is created for a scope at
   * `scopeThreshold`: the minimum — most verbose — effective level across all
   * attached sinks. A record failing this gate reaches no sink and is never
   * created, formatted, or sent across an FFI boundary.
   *
   * With no sink attached the scope's own threshold governs, so records still
   * reach the bootstrap buffer and are replayed once a sink arrives.
   */
  gateFor(scopeThreshold: number): number {
    const cached = this.#gateCache.get(scopeThreshold);
    if (cached !== undefined) return cached;
    let gate = scopeThreshold;
    if (this.#sinks.length > 0) {
      gate = Number.POSITIVE_INFINITY;
      for (const { sink } of this.#sinks) {
        const effective = Number.isFinite(sink.level) ? sink.level : scopeThreshold;
        if (effective < gate) gate = effective;
      }
    }
    this.#gateCache.set(scopeThreshold, gate);
    return gate;
  }

  get gateVersion(): number {
    return this.#gateVersion;
  }

  /** Told of every drop counted against a sink — the kernel records it as
   *  `telo.sink.dropped`. */
  onDrop: ((sinkId: string, cause: DropCause, count: number) => void) | undefined;

  /** Count a drop against a sink. Exposed so a sink's own buffer can report
   *  saturation without reaching into the registry directly. */
  recordDrop(sinkId: string, cause: DropCause, count = 1): void {
    this.onDrop?.(sinkId, cause, count);
    this.#drops.record(sinkId, cause, count);
  }

  /** Write every drop report owed, and those held back of `detaching`, while the sinks
   *  attached can still take it. */
  reportDrops(detaching: LogSinkInstance): void {
    this.#drops.reportPending(detaching.sinkId);
  }

  /** Lifetime drop total for a (sink, cause) pair, for assertions and for the
   *  shutdown report. */
  dropTotal(sinkId: string, cause: DropCause): number {
    return this.#drops.total(sinkId, cause);
  }

  createLogger(scope: ScopeConfig, resource?: ResourceRef, bound?: LogAttributes): Logger {
    return new ScopedLogger(this, scope, resource, bound);
  }

  /** `attributes` as a record of `scope` carries them, before {@link redactFor}: bounded
   *  (§6.3), the scope's secrets replaced. */
  normalizeFor(
    scope: ScopeConfig,
    attributes: LogAttributesInput | undefined,
    limits: AttributeLimits = this.#limits,
  ): NormalizedAttributes {
    return normalizeAttributes(attributes, {
      limits,
      secretValues: scope.secretValues,
      censor: scope.redaction.censor,
    });
  }

  /** The scope's own redaction (§14) over normalized attributes: its paths, then the values
   *  of the scope run its resource was created in. */
  redactFor(scope: ScopeConfig, attributes: LogAttributes): LogAttributes {
    redactAttributes(attributes, scope.redaction);
    return scope.runRedaction ? (scope.runRedaction.scrubValue(attributes) as LogAttributes) : attributes;
  }

  /** Whether a record of `scope` at `severity` would reach any sink. */
  enabledFor(scope: ScopeConfig, severity: number): boolean {
    return severity >= this.gateFor(scope.threshold);
  }

  /** Build and dispatch a record. Never throws (§8.4). */
  emit(
    scope: ScopeConfig,
    severity: number,
    message: string,
    resource: ResourceRef | undefined,
    bound: LogAttributes | undefined,
    attributes: LogAttributesInput | undefined,
    options: LogOptions | undefined,
  ): void {
    this.#emitRecord(scope, () => {
      const merged: LogAttributesInput | undefined =
        bound || attributes || scope.attributes
          ? { ...scope.attributes, ...bound, ...attributes }
          : undefined;
      const normalized = this.normalizeFor(scope, merged);
      if (normalized.attributes) normalized.attributes = this.redactFor(scope, normalized.attributes);
      return this.#buildRecord(scope, severity, message, resource, normalized, options);
    });
  }

  /** {@link emit} for attributes {@link normalizeFor} and {@link redactFor} already saw — a
   *  unit's completion record, whose map its span carries too. */
  emitRedacted(
    scope: ScopeConfig,
    severity: number,
    message: string,
    resource: ResourceRef | undefined,
    normalized: NormalizedAttributes,
    options: LogOptions | undefined,
  ): void {
    this.#emitRecord(scope, () => this.#buildRecord(scope, severity, message, resource, normalized, options));
  }

  /** `isDropReport`: the record is the pipeline's own {@link #reportDrops}. */
  #emitRecord(scope: ScopeConfig, build: () => LogRecord, isDropReport = false): void {
    try {
      const record = build();

      const sampler = this.#samplerFor(scope);
      if (sampler && !sampler.shouldEmit(record, this.#clock.monotonicNow())) {
        this.#drops.record(PIPELINE_SINK_ID, "sampled");
        return;
      }

      this.#dispatch(record, isDropReport);

      // `fatal` never alters control flow — no exit, no panic — but it does
      // oblige an immediate flush: synchronous on every sink that supports it,
      // initiated without waiting on the rest (§10.5).
      if (record.severityNumber >= SEVERITY.fatal) this.flushFatal();
    } catch (err) {
      this.#reportFallback("<pipeline>", err);
    }
  }

  #buildRecord(
    scope: ScopeConfig,
    severity: number,
    message: string,
    resource: ResourceRef | undefined,
    normalized: NormalizedAttributes,
    options: LogOptions | undefined,
  ): LogRecord {
    const raw = options?.error === undefined ? undefined : toErrorValue(options.error, scope.redaction.censor, { entryDirectory: this.#entryDirectory?.() });
    redactError(raw, scope.redaction);
    const error = raw === undefined ? undefined : runRedactedError(raw, options!.error, scope);

    const timestamp = options?.timestamp ?? nowUnixNano();
    const record: LogRecord = {
      timestamp,
      severityNumber: severity,
      severityText: options?.severityText ?? canonicalSeverityText(severity),
      message: scope.runRedaction ? scope.runRedaction.scrub(message) : message,
    };

    // A bridged record's origin time precedes the moment the runtime saw it.
    if (options?.timestamp !== undefined) record.observedTimestamp = nowUnixNano();
    if (normalized.attributes && Object.keys(normalized.attributes).length > 0) {
      record.attributes = normalized.attributes;
    }
    if (normalized.droppedCount > 0) record.droppedAttributesCount = normalized.droppedCount;
    if (error) record.error = error;
    if (resource) record.resource = resource;
    if (scope.module) record.module = scope.module;
    if (scope.scope) record.scope = scope.scope;
    if (options?.eventName) record.eventName = options.eventName.slice(0, 256);

    const identity = this.#callIdentity?.(options?.context);
    if (identity?.span) {
      const { traceId, spanId, traceFlags } = identity.span;
      record.traceId = traceId;
      record.spanId = spanId;
      if (traceFlags !== undefined) record.traceFlags = traceFlags;
    }
    // The runtime's own, so §6.3's count never drops it.
    if (identity?.unit !== undefined) {
      record.attributes = { ...record.attributes, [UNIT_ID_ATTRIBUTE]: identity.unit };
    }

    return record;
  }

  #dispatch(record: LogRecord, isDropReport: boolean): void {
    if (this.#sinks.length === 0) {
      this.#bufferBootstrap(record);
      return;
    }
    if (this.#bootstrap) this.#bufferBootstrap(record);
    for (const attached of this.#sinks) {
      if (record.severityNumber < attached.sink.level) continue;
      this.#writeTo(attached, record, isDropReport);
    }
  }

  #writeTo({ sink, drops }: AttachedSink, record: LogRecord, isDropReport: boolean): void {
    if (isDropReport || drops.unsettled) this.#drops.handed(sink.sinkId, isDropReport);
    try {
      sink.write(record);
    } catch (err) {
      this.#sinkFailed(sink.sinkId, err);
    }
  }

  /** A record a sink lost, by throwing or later: counted, and reported out of band (§8.4). */
  #sinkFailed(sinkId: string, error: unknown): void {
    this.recordDrop(sinkId, "sink_error");
    this.#reportFallback(sinkId, error);
  }

  #bufferBootstrap(record: LogRecord): void {
    const buffer = this.#bootstrap;
    if (!buffer) return;
    if (buffer.length >= this.#bootstrapCapacity) {
      this.#bootstrapDropped += 1;
      return;
    }
    buffer.push(record);
  }

  #samplerFor(scope: ScopeConfig): Sampler | undefined {
    if (!scope.sampling) return undefined;
    let sampler = this.#samplers.get(scope);
    if (!sampler) {
      sampler = new Sampler(scope.sampling);
      this.#samplers.set(scope, sampler);
    }
    return sampler;
  }

  #invalidateGate(): void {
    this.#gateVersion += 1;
    this.#gateCache = new Map();
  }

  /** §10.5's fatal tiering: drain every sync-flushable sink to completion before
   *  returning, and merely *initiate* the rest. Blocking on a sink that cannot
   *  be synchronously drained is a deadlock on an event loop, not durability. */
  flushFatal(): void {
    for (const { sink } of this.#sinks) {
      try {
        if (sink.syncFlushable) sink.flushSync();
        else void sink.flush().catch((err) => this.#reportFallback(sink.sinkId, err));
      } catch (err) {
        this.#reportFallback(sink.sinkId, err);
      }
    }
  }

  async flush(): Promise<void> {
    await Promise.all(
      this.#sinks.map(({ sink }) =>
        sink.flush().catch((err) => {
          this.#sinkFailed(sink.sinkId, err);
        }),
      ),
    );
  }

  /** Final flush and release. What the flush lost is still reported, so a run that ends
   *  while still dropping does not lose its accounting. */
  async close(): Promise<void> {
    await this.flush();
    this.#drops.reportPending(...this.#sinks.map(({ sink }) => sink.sinkId));
    await this.flush();
    await Promise.all(
      this.#sinks.map(({ sink }) =>
        sink.close().catch((err) => this.#reportFallback(sink.sinkId, err)),
      ),
    );
    this.#sinks.length = 0;
    this.#drops.dispose();
    this.#invalidateGate();
  }

  /** The recovery warning §10.4 requires once drops cease. It reaches every sink, each
   *  told by {@link DropRegistry.handed} that it is one. */
  #reportDrops(report: DropReport): void {
    const build = () =>
      this.#buildRecord(
        ROOT_SCOPE_CONFIG,
        SEVERITY.warn,
        `dropped ${report.count} log record(s)`,
        undefined,
        this.normalizeFor(ROOT_SCOPE_CONFIG, {
          "telo.log.sink": report.sinkId,
          "telo.log.drop_cause": report.cause,
          "telo.log.dropped": report.count,
          "telo.log.dropped_total": report.total,
        }),
        // The drops ceased on a timer some call armed; the report is about none.
        { eventName: "telo.log.dropped", context: UNCANCELLABLE_CONTEXT },
      );
    this.#emitRecord(ROOT_SCOPE_CONFIG, build, true);
  }

  /**
   * §8.4: a sink failure never propagates to the caller and is never silently
   * discarded — it goes to the process's real stderr, at most once per sink per
   * interval, and is counted.
   */
  #reportFallback(sinkId: string, err: unknown): void {
    const now = this.#clock.monotonicNow();
    const last = this.#lastFallbackReport.get(sinkId);
    if (last !== undefined && now - last < FALLBACK_REPORT_INTERVAL_MS) return;
    this.#lastFallbackReport.set(sinkId, now);
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    try {
      this.#fallback.write(`[telo:logging] sink "${sinkId}" failed: ${detail}\n`);
    } catch {
      // The fallback stream itself is gone. There is nowhere left to report to,
      // and throwing here would break the application — which §8.4 forbids.
    }
  }
}

/** A record's error with the values of the scope run its writer was created in,
 *  and of the run the failure left, replaced. */
function runRedactedError(error: ErrorValue, thrown: unknown, scope: ScopeConfig): ErrorValue {
  let out = error;
  for (const run of [scope.runRedaction, errorRedactionOf(thrown)]) {
    if (run) out = run.scrubValue(out) as ErrorValue;
  }
  return out;
}

class ScopedLogger implements Logger {
  readonly #pipeline: LoggingPipeline;
  readonly #scope: ScopeConfig;
  readonly #resource: ResourceRef | undefined;
  readonly #bound: LogAttributes | undefined;
  #cachedGate = Number.NaN;
  #cachedVersion = -1;

  constructor(
    pipeline: LoggingPipeline,
    scope: ScopeConfig,
    resource: ResourceRef | undefined,
    bound: LogAttributes | undefined,
  ) {
    this.#pipeline = pipeline;
    this.#scope = scope;
    this.#resource = resource;
    this.#bound = bound;
  }

  enabled(severity: number): boolean {
    const version = this.#pipeline.gateVersion;
    if (version !== this.#cachedVersion) {
      this.#cachedGate = this.#pipeline.gateFor(this.#scope.threshold);
      this.#cachedVersion = version;
    }
    return severity >= this.#cachedGate;
  }

  log(
    severity: number,
    message: string,
    attributes?: LogAttributesInput,
    options?: LogOptions,
  ): void {
    if (!this.enabled(severity)) return;
    this.#pipeline.emit(
      this.#scope,
      severity,
      message,
      this.#resource,
      this.#bound,
      attributes,
      options,
    );
  }

  /** Binding merges once, here — never per record — so a child logger costs one
   *  spread at creation and nothing at emit time (§8.3). */
  with(attributes: LogAttributesInput): Logger {
    const normalized = normalizeAttributes(attributes).attributes;
    return new ScopedLogger(this.#pipeline, this.#scope, this.#resource, {
      ...this.#bound,
      ...normalized,
    });
  }

  flush(): Promise<void> {
    return this.#pipeline.flush();
  }

  trace(message: string, attributes?: LogAttributesInput, options?: LogOptions): void {
    this.log(SEVERITY.trace, message, attributes, options);
  }
  debug(message: string, attributes?: LogAttributesInput, options?: LogOptions): void {
    this.log(SEVERITY.debug, message, attributes, options);
  }
  info(message: string, attributes?: LogAttributesInput, options?: LogOptions): void {
    this.log(SEVERITY.info, message, attributes, options);
  }
  warn(message: string, attributes?: LogAttributesInput, options?: LogOptions): void {
    this.log(SEVERITY.warn, message, attributes, options);
  }
  error(message: string, attributes?: LogAttributesInput, options?: LogOptions): void {
    this.log(SEVERITY.error, message, attributes, options);
  }
  fatal(message: string, attributes?: LogAttributesInput, options?: LogOptions): void {
    this.log(SEVERITY.fatal, message, attributes, options);
  }
}
