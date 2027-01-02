import { RuntimeError, type ResourceInstance, type ResourceManifest } from "@telorun/sdk";

interface UnmetRequirementResource extends ResourceManifest {
  code: string;
  message: string;
}

/** Refuses to be created: the template declares it only where a requirement is unmet. */
export async function create(resource: UnmetRequirementResource): Promise<ResourceInstance> {
  throw new RuntimeError(resource.code, resource.message);
}

export function register(): void {}
