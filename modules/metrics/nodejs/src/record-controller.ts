import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import { attributesOf, numberOf } from "./measurement.js";
import { isSynchronousInstrument } from "./synchronous-instrument.js";

interface RecordResource {
  metadata: { name: string };
  instrument: unknown;
}

interface RecordInputs {
  value: unknown;
  attributes?: Record<string, unknown>;
}

/** Metrics.Record — one measurement to a synchronous instrument. */
class MetricsRecord implements ResourceInstance<RecordInputs, null> {
  constructor(
    private readonly resource: RecordResource,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(inputs: RecordInputs): Promise<null> {
    const instrument = this.ctx.resolveRef(
      this.resource.instrument,
      isSynchronousInstrument,
      () => `Metrics.Record "${this.resource.metadata.name}": 'instrument'`,
      "Metrics.SynchronousInstrument",
    );
    instrument.measure(numberOf(inputs.value), attributesOf(inputs.attributes));
    return null;
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export async function create(resource: RecordResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new MetricsRecord(resource, ctx) as unknown as ResourceInstance;
}
