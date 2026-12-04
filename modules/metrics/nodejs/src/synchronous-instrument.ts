import {
  type Counter,
  type Gauge,
  type Histogram,
  type InstrumentScope,
  type MetricAttributes,
  type ResourceContext,
  type ResourceInstance,
  type UpDownCounter,
} from "@telorun/sdk";
import { assertAttributesFree, claimInstrumentName, ownerOf } from "./instrument-registry.js";

export type SynchronousType = "counter" | "upDownCounter" | "histogram" | "gauge";

/** What `Metrics.Record` and `Metrics.Write` hold of a synchronous instrument. */
export interface SynchronousInstrumentHandle {
  readonly type: SynchronousType;
  readonly name: string;
  readonly unit: string;
  readonly description: string;
  /** The instrumentation scope it is created under: the module declaring it. */
  readonly scope: InstrumentScope;
  measure(value: number, attributes?: MetricAttributes): void;
}

export function isSynchronousInstrument(value: unknown): value is SynchronousInstrumentHandle {
  return value !== null && typeof value === "object" && typeof (value as SynchronousInstrumentHandle).measure === "function";
}

interface InstrumentResource {
  kind?: string;
  metadata: { name: string; module?: string };
  name: string;
  unit?: string;
  description?: string;
  boundaries?: number[];
  attributes?: unknown;
}

/** One counter, up-down counter, histogram or gauge: created on the application's meter at `init()`. */
class SynchronousInstrument implements ResourceInstance, SynchronousInstrumentHandle {
  readonly name: string;
  readonly unit: string;
  readonly description: string;
  #measure: ((value: number, attributes?: MetricAttributes) => void) | undefined;

  constructor(
    readonly type: SynchronousType,
    private readonly resource: InstrumentResource,
    private readonly ctx: ResourceContext,
  ) {
    this.name = resource.name;
    this.unit = resource.unit ?? "";
    this.description = resource.description ?? "";
  }

  init(ctx: ResourceContext) {
    const owner = ownerOf(this.resource);
    return ctx.effect(`instrument ${this.name}`, async () => {
      const meter = this.ctx.meter;
      assertAttributesFree(owner, ctx, this.resource.attributes);
      const release = claimInstrumentName(ctx, meter.scope, this.name, owner);
      const options = {
        unit: this.unit,
        description: this.description,
        ...(this.type === "histogram" && this.resource.boundaries
          ? { advice: { explicitBucketBoundaries: this.resource.boundaries } }
          : {}),
      };
      switch (this.type) {
        case "counter": {
          const instrument: Counter = meter.createCounter(this.name, options);
          this.#measure = (value, attributes) => instrument.add(value, attributes);
          break;
        }
        case "upDownCounter": {
          const instrument: UpDownCounter = meter.createUpDownCounter(this.name, options);
          this.#measure = (value, attributes) => instrument.add(value, attributes);
          break;
        }
        case "histogram": {
          const instrument: Histogram = meter.createHistogram(this.name, options);
          this.#measure = (value, attributes) => instrument.record(value, attributes);
          break;
        }
        case "gauge": {
          const instrument: Gauge = meter.createGauge(this.name, options);
          this.#measure = (value, attributes) => instrument.record(value, attributes);
          break;
        }
      }
      return { result: undefined, inverse: release };
    });
  }

  get scope(): InstrumentScope {
    return this.ctx.meter.scope;
  }

  measure(value: number, attributes?: MetricAttributes): void {
    this.#measure?.(value, attributes);
  }

  snapshot(): Record<string, unknown> {
    return { name: this.name, unit: this.unit, description: this.description };
  }
}

export async function createSynchronous(
  type: SynchronousType,
  resource: InstrumentResource,
  ctx: ResourceContext,
): Promise<ResourceInstance> {
  return new SynchronousInstrument(type, resource, ctx);
}
