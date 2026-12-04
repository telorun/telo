import {
  ERR_INPUT_INVALID,
  InvokeError,
  RuntimeError,
  isCancellationError,
  isInvokeError,
  timestampNanos,
  type AnyValue,
  type DataValidator,
  type NumberDataPoint,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { attributesOf, numberOf } from "./measurement.js";
import {
  ERR_METRICS_STORE_UNAVAILABLE,
  isMetricsStore,
  type IngestOutcome,
  type IngestRequest,
  type MetricsStore,
} from "./store-contract.js";
import { isSynchronousInstrument, type SynchronousInstrumentHandle } from "./synchronous-instrument.js";

interface WriteResource {
  metadata: { name: string };
  store: unknown;
  instrument: unknown;
}

interface Sample {
  labels: Record<string, unknown>;
  value: unknown;
}

interface WriteInputs {
  time: Parameters<typeof timestampNanos>[0];
  samples: Sample[] | AsyncIterable<unknown>;
}

const NON_FINITE: Record<string, number> = { NaN: Number.NaN, "+Inf": Number.POSITIVE_INFINITY, "-Inf": Number.NEGATIVE_INFINITY };

/** One sample as the contract declares it, its labels the schema the declaration
 *  synthesizes at `/instrument`. A listed sample is held to it by the contract
 *  binding; a streamed one, which no binding reads, by this controller. */
function sampleSchema(labels: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["labels", "value"],
    properties: { labels, value: { anyOf: [{ type: "number" }, { enum: Object.keys(NON_FINITE) }] } },
  };
}

interface WriteOutput {
  accepted: number;
  duplicates: number;
  rejected: number;
}

/** Metrics.Write — gauge samples at an instant, written straight to a store. */
class MetricsWrite implements ResourceInstance<WriteInputs, WriteOutput> {
  constructor(
    private readonly resource: WriteResource,
    private readonly ctx: ResourceContext,
    private readonly streamed: DataValidator,
  ) {}

  async invoke(inputs: WriteInputs, invokeCtx?: InvokeContext): Promise<WriteOutput> {
    const label = `Metrics.Write "${this.resource.metadata.name}"`;
    const store = this.ctx.resolveRef(this.resource.store, isMetricsStore, () => `${label}: 'store'`, "Metrics.Store");
    const gauge = this.ctx.resolveRef(
      this.resource.instrument,
      (value): value is SynchronousInstrumentHandle => isSynchronousInstrument(value) && value.type === "gauge",
      () => `${label}: 'instrument'`,
      "Metrics.Gauge",
    );
    const time = timestampNanos(inputs.time);
    const samples = Array.isArray(inputs.samples) ? inputs.samples : await this.read(inputs.samples, label);
    const outcome: IngestOutcome = { accepted: 0, duplicates: 0, rejected: [] };
    for (const request of this.requestsOf(samples, gauge, time)) {
      const part = await ingest(store, request, invokeCtx, label);
      outcome.accepted += part.accepted;
      outcome.duplicates += part.duplicates;
      outcome.rejected.push(...part.rejected);
    }
    return {
      accepted: outcome.accepted,
      duplicates: outcome.duplicates,
      rejected: outcome.rejected.reduce((total, series) => total + series.points, 0),
    };
  }

  /** Every sample of a stream, each held to the contract's sample as it is read. */
  private async read(stream: AsyncIterable<unknown>, label: string): Promise<Sample[]> {
    const samples: Sample[] = [];
    for await (const sample of stream) {
      try {
        this.streamed.validate(sample);
      } catch (error) {
        const index = samples.length;
        const reason = error instanceof Error ? error.message : String(error);
        const found = (error as { issues?: unknown }).issues;
        const issues = Array.isArray(found)
          ? found.map((issue: { path?: unknown; message?: unknown }) => ({
              ...issue,
              path: typeof issue.path === "string" && issue.path !== "" ? `samples.${index}.${issue.path}` : `samples.${index}`,
            }))
          : [{ path: `samples.${index}`, message: reason }];
        throw new InvokeError(
          ERR_INPUT_INVALID,
          `${label}: streamed sample ${index} of 'samples' does not satisfy the declared inputType: ${reason}`,
          { issues },
        );
      }
      samples.push(sample as Sample);
    }
    return samples;
  }

  /** One request per target the samples' `job` and `instance` labels name, its resource spelling them as the derivation reads them. */
  private requestsOf(samples: readonly Sample[], gauge: SynchronousInstrumentHandle, time: bigint): IngestRequest[] {
    const byTarget = new Map<string, { resource: Record<string, AnyValue>; points: NumberDataPoint[] }>();
    for (const sample of samples) {
      const { job = "", instance = "", ...attributes } = sample.labels as Record<string, unknown> & { job?: string; instance?: string };
      const key = JSON.stringify([job, instance]);
      let held = byTarget.get(key);
      if (!held) {
        held = { resource: {}, points: [] };
        if (job !== "") held.resource["service.name"] = job;
        if (instance !== "") held.resource["service.instance.id"] = instance;
        byTarget.set(key, held);
      }
      held.points.push({
        attributes: (attributesOf(attributes) ?? {}) as Record<string, AnyValue>,
        startTimeUnixNano: time,
        timeUnixNano: time,
        exemplars: [],
        value: typeof sample.value === "string" ? NON_FINITE[sample.value]! : numberOf(sample.value),
      });
    }
    return [...byTarget.values()].map(({ resource, points }) => ({
      resource: { attributes: resource },
      scopes: [
        {
          scope: gauge.scope,
          metrics: [{ type: "gauge", name: gauge.name, unit: gauge.unit, description: gauge.description, points }],
        },
      ],
    }));
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

/** A store failure is `ERR_METRICS_STORE_UNAVAILABLE`; a cancellation or a coded error passes through. */
async function ingest(store: MetricsStore, request: IngestRequest, invokeCtx: InvokeContext | undefined, label: string) {
  try {
    return await store.ingest(request, invokeCtx);
  } catch (error) {
    if (isCancellationError(error) || isInvokeError(error)) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new InvokeError(ERR_METRICS_STORE_UNAVAILABLE, `${label}: the store failed — ${reason}`, undefined, {
      cause: error,
    });
  }
}

export async function create(resource: WriteResource, ctx: ResourceContext): Promise<ResourceInstance> {
  const label = `Metrics.Write "${resource.metadata.name}"`;
  const synthesized = ctx.resolveSynthesizedSchema?.bind(ctx);
  if (!synthesized) {
    throw new RuntimeError(
      "ERR_CONTROLLER_HOST_INCOMPATIBLE" as never,
      `${label}: this host cannot read synthesized schemas, which checking a streamed sample's labels needs.`,
    );
  }
  const labels = synthesized("/instrument") ?? { type: "object" };
  return new MetricsWrite(resource, ctx, ctx.createSchemaValidator(sampleSchema(labels))) as unknown as ResourceInstance;
}
