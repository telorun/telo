import type { ResourceInstance } from "@telorun/sdk";

export interface RuntimeInstrumentResource {
  name: string;
  unit?: string;
  description?: string;
}

export type RuntimeInstrumentType = "counter" | "upDownCounter" | "histogram";

/** An instrument the runtime records itself: it holds the declaration and records nothing. */
export function createRuntimeInstrument(type: RuntimeInstrumentType) {
  return async (resource: RuntimeInstrumentResource): Promise<ResourceInstance> => ({
    type,
    snapshot: () => ({ name: resource.name, unit: resource.unit ?? "", description: resource.description ?? "" }),
  }) as ResourceInstance;
}
