import {
  deriveContext,
  errorTypeOf,
  nowUnixNano,
  RuntimeError,
  type InvokeContext,
  type LogAttributes,
  type LogAttributesInput,
  type OpenUnit,
  type OpenUnitOptions,
  type ResourceRef,
  type SpanOutcome,
  type UnitSettleDetail,
} from "@telorun/sdk";
import type { BegunSpan, EvaluationContext } from "./evaluation-context.js";
import type { KernelLogging } from "./logging/kernel-logging.js";
import { UNIT_ID_ATTRIBUTE } from "./logging/logging-pipeline.js";
import type { AttributeLimits } from "./logging/normalize-attributes.js";
import type { ScopeConfig } from "./logging/scope-config.js";
import { formatSpanCounter, nextSpanCounter } from "./logging/span-id.js";

const ERROR_TYPE = "error.type";
const CANCELLATION_REASON = "telo.cancellation.reason";
const RUNTIME_PREFIX = "telo.";
/** On the completion record alone: a span's own fields already say these. */
const UNIT_PREFIX = "telo.unit.";
const NANOS_PER_SECOND = 1e9;
/** Where the count is judged over the whole map rather than one call's attributes. */
const ANY_COUNT = { attributeCount: Number.POSITIVE_INFINITY };

/** The resource opening a unit: what its completion record is judged and stamped by. */
export interface UnitOpener {
  readonly scope: ScopeConfig;
  readonly resource: ResourceRef | undefined;
  readonly context: EvaluationContext;
}

interface UnitState {
  readonly id: string;
  readonly opener: UnitOpener;
  readonly startTime: bigint;
  readonly context: InvokeContext;
  readonly span: BegunSpan | undefined;
  readonly opening: Record<string, unknown>;
  /** What was set while it was open, each value redacted by who set it. */
  set: Map<string, LogAttributes[string]> | undefined;
  dropped: number;
}

/**
 * The kernel's open units of work (`kernel/specs/logging.md` §7.6, `tracing.md` §2.1). A
 * unit is found by the id its contexts carry, so an attribute set on any of them reaches it
 * until it settles.
 */
export class UnitsOfWork {
  readonly #open = new Map<string, UnitState>();

  constructor(private readonly logging: KernelLogging) {}

  /** `root` is the unit's fresh root context, over its own cancellation. */
  async open(opener: UnitOpener, root: InvokeContext, opts: OpenUnitOptions): Promise<OpenUnit> {
    const startTime = nowUnixNano();
    const span = opener.context.beginSpan(root, opts, startTime);
    const id = formatSpanCounter(span?.id ?? nextSpanCounter())!;
    const context = deriveContext(span?.context ?? root, { unit: id });
    const unit: UnitState = {
      id, opener, startTime, context, span,
      opening: written(opts.attributes),
      set: undefined,
      dropped: 0,
    };
    this.#open.set(id, unit);
    if (span) {
      await this.#reporting(unit, () => span.announce(() => this.#redacted(opener.scope, unit.opening)));
    }
    let settled = false;
    return {
      context,
      settle: async (outcome, detail) => {
        if (settled) return;
        settled = true;
        this.#open.delete(id);
        await this.#reporting(unit, () => this.#complete(unit, outcome, detail));
      },
    };
  }

  /** Merge `attributes`, redacted as a log line of `setter`'s scope is, into the open unit
   *  `context` is in, when it is in one. */
  setAttributes(setter: ScopeConfig, context: InvokeContext, attributes: Record<string, unknown>): void {
    for (const name of Object.keys(attributes)) {
      if (name === ERROR_TYPE || name.startsWith(RUNTIME_PREFIX)) {
        throw new RuntimeError(
          "ERR_INVALID_VALUE",
          `setUnitAttributes: '${name}' is set by the runtime and cannot be given`,
        );
      }
    }
    const unit = context.unit === undefined ? undefined : this.#open.get(context.unit);
    if (!unit) return;
    const { limits } = this.logging.pipeline;
    const set = (unit.set ??= new Map());
    for (const [name, value] of Object.entries(this.#redacted(setter, written(attributes), { ...limits, ...ANY_COUNT }))) {
      // No more names are ever held than the record has room for.
      if (!set.has(name) && set.size >= limits.attributeCount) unit.dropped += 1;
      else set.set(name, value);
    }
  }

  /** Write the completion record and hand the finished span on, both from one redacted map.
   *  What it answers is the span's end event. */
  #complete(unit: UnitState, outcome: SpanOutcome, detail: UnitSettleDetail): Promise<void> | undefined {
    const { scope, resource } = unit.opener;
    const { pipeline } = this.logging;
    const { completionRecord, error } = detail;
    const writes = completionRecord !== null && pipeline.enabledFor(scope, completionRecord.severity);
    if (!writes && !unit.span) return undefined;

    const endTime = nowUnixNano();
    const attributes = this.#attributesOf(unit, outcome, detail, endTime);
    if (writes) {
      pipeline.emitRedacted(
        scope,
        completionRecord.severity,
        completionRecord.message,
        resource,
        {
          attributes: { ...(scope.attributes && this.#redacted(scope, scope.attributes)), ...attributes },
          droppedCount: unit.dropped,
        },
        { eventName: completionRecord.eventName, context: unit.context, ...(error === undefined ? {} : { error }) },
      );
    }
    return unit.span?.finish(
      outcome,
      Object.fromEntries(Object.entries(attributes).filter(([name]) => !name.startsWith(UNIT_PREFIX))),
      undefined,
      endTime,
    );
  }

  /** The unit's one attribute map: the opening ones, those set, the settle's, then the
   *  runtime's — bounded, and redacted by the opener. */
  #attributesOf(unit: UnitState, outcome: SpanOutcome, detail: UnitSettleDetail, endTime: bigint): LogAttributes {
    const { pipeline } = this.logging;
    const { scope } = unit.opener;
    const settling = written(detail.attributes);
    const own = pipeline.normalizeFor(
      scope,
      { ...unit.opening, ...settling, ...decidedBy(unit.context, outcome, detail) } as LogAttributesInput,
      { ...pipeline.limits, ...ANY_COUNT },
    ).attributes!;
    // With nothing set and nothing to cut, the transport's own map is the record's.
    const attributes =
      unit.set === undefined && Object.keys(own).length <= pipeline.limits.attributeCount
        ? own
        : this.#mergedWithSet(unit, own, settling);
    attributes[UNIT_ID_ATTRIBUTE] = unit.id;
    attributes["telo.unit.outcome"] = outcome;
    attributes["telo.unit.duration"] = Number(endTime - unit.startTime) / NANOS_PER_SECOND;
    // Last, whoever gave them: the `pretty` encoding prints attributes in this order.
    for (const name of [ERROR_TYPE, CANCELLATION_REASON]) {
      const value = own[name];
      if (value === undefined) continue;
      delete attributes[name];
      attributes[name] = value;
    }
    return pipeline.redactFor(scope, attributes);
  }

  /** `own` and what was set while the unit was open, cut to the record's count. */
  #mergedWithSet(unit: UnitState, own: LogAttributes, settling: Record<string, unknown>): LogAttributes {
    const { pipeline } = this.logging;
    const { attributeCount, collectionElements } = pipeline.limits;
    const given = unit.set ?? new Map<string, LogAttributes[string]>();
    // The transport's own are kept first, so a handler never pushes the status off its record.
    const names = new Set([...Object.keys(unit.opening), ...Object.keys(settling), ...given.keys()]);
    const kept = new Set([...names].slice(0, attributeCount));
    unit.dropped += names.size - kept.size;

    const unbounded = { ...pipeline.limits, ...ANY_COUNT };
    // Cut where they were set, their truncation marks included, so only scrubbed here.
    const set = pipeline.normalizeFor(unit.opener.scope, Object.fromEntries(given), {
      ...unbounded,
      collectionElements: collectionElements + 1,
      valueLength: undefined,
    }).attributes!;

    const merged: LogAttributes = {};
    for (const [from, named] of [[own, unit.opening], [set, set], [own, settling]] as const) {
      for (const name of Object.keys(named)) if (kept.has(name)) merged[name] = from[name]!;
    }
    return merged;
  }

  #redacted(scope: ScopeConfig, attributes: Record<string, unknown>, limits?: AttributeLimits): LogAttributes {
    const { pipeline } = this.logging;
    return pipeline.redactFor(scope, pipeline.normalizeFor(scope, attributes as LogAttributesInput, limits).attributes!);
  }

  /** Telemetry never fails the work it reports (§8.4): what went wrong is logged on the unit.
   *  `report` runs before this returns, up to its first wait. */
  async #reporting(unit: UnitState, report: () => Promise<void> | undefined): Promise<void> {
    try {
      await report();
    } catch (error) {
      this.logging
        .kernelLogger()
        .error("A unit of work could not be fully reported", undefined, { error, context: unit.context });
    }
  }
}

/** The attribute that says why a unit ended as it did, where the settle gives none itself. */
function decidedBy(
  { cancellation }: InvokeContext,
  outcome: SpanOutcome,
  { attributes, error }: UnitSettleDetail,
): Record<string, unknown> {
  if (outcome === "rejected" || outcome === "failed") {
    const given = attributes?.[ERROR_TYPE] !== undefined;
    return given || error === undefined ? {} : { [ERROR_TYPE]: errorTypeOf(error) };
  }
  if (outcome === "cancelled" && cancellation.isCancelled && attributes?.[CANCELLATION_REASON] === undefined) {
    return { [CANCELLATION_REASON]: cancellation.reason ?? "cancelled" };
  }
  return {};
}

/** `attributes` without its undefined members: an attribute not known is not given. */
function written(attributes: Record<string, unknown> | undefined): Record<string, unknown> {
  const given: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(attributes ?? {})) if (value !== undefined) given[name] = value;
  return given;
}
