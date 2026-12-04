import {
  resolveInvocableDispatcher,
  type InstrumentScope,
  type MetricAttributes,
  type ObservableCallback,
  type ObservableRegistration,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { assertAttributesFree, claimInstrumentName, ownerOf } from "./instrument-registry.js";
import { attributesOf, numberOf } from "./measurement.js";

export type ObservableType = "observableCounter" | "observableUpDownCounter" | "observableGauge";

interface ObservableResource {
  kind?: string;
  metadata: { name: string; module?: string };
  name: string;
  unit?: string;
  description?: string;
  observe: unknown;
  attributes?: unknown;
}

interface Observation {
  value: unknown;
  attributes?: Record<string, unknown>;
}

/** An instrument the kernel collects: its `observe` invocable is called once per collection. */
class ObservableInstrument implements ResourceInstance {
  constructor(
    private readonly type: ObservableType,
    private readonly resource: ObservableResource,
    private readonly ctx: ResourceContext,
  ) {}

  /** The instrumentation scope it is created under: the module declaring it. */
  get scope(): InstrumentScope {
    return this.ctx.meter.scope;
  }

  init(ctx: ResourceContext) {
    const { name } = this.resource;
    const owner = ownerOf(this.resource);
    return ctx.effect(`observable instrument ${name}`, async () => {
      const dispatch = resolveInvocableDispatcher(this.resource.observe, ctx, () => owner);
      const meter = this.ctx.meter;
      assertAttributesFree(owner, ctx, this.resource.attributes);
      const release = claimInstrumentName(ctx, meter.scope, name, owner);
      const callback: ObservableCallback = async (result) => {
        const answer = (await dispatch({}, ctx.rootContext())) as { measurements: Observation[] } | null;
        for (const observation of answer?.measurements ?? []) {
          result.observe(numberOf(observation.value), attributesOf(observation.attributes) as MetricAttributes | undefined);
        }
      };
      const options = { unit: this.resource.unit ?? "", description: this.resource.description ?? "" };
      const registration: ObservableRegistration =
        this.type === "observableCounter"
          ? meter.createObservableCounter(name, callback, options)
          : this.type === "observableUpDownCounter"
            ? meter.createObservableUpDownCounter(name, callback, options)
            : meter.createObservableGauge(name, callback, options);
      return {
        result: undefined,
        inverse: () => {
          registration.remove();
          release();
        },
      };
    });
  }

  snapshot(): Record<string, unknown> {
    return { name: this.resource.name, unit: this.resource.unit ?? "", description: this.resource.description ?? "" };
  }
}

export async function createObservable(
  type: ObservableType,
  resource: ObservableResource,
  ctx: ResourceContext,
): Promise<ResourceInstance> {
  return new ObservableInstrument(type, resource, ctx);
}
