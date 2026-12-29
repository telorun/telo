import { isJoseKeySet } from "@telorun/jose";
import type { ResourceContext, ResourceInstance } from "@telorun/sdk";

interface SettingsResource {
  keys: unknown;
}

export const Settings = {
  async create(resource: SettingsResource, ctx: ResourceContext): Promise<ResourceInstance> {
    return {
      async invoke() {
        return ctx.resolveRef(resource.keys, isJoseKeySet, () => "'keys'", "Jose.KeySet").settings();
      },
      snapshot: () => ({}),
    };
  },
};
