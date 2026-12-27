// Imports the realm names so installing this package resolves them through the
// install root, and hands back what it got, which is what the realm tests compare.
import { celUint } from "@telorun/cel";
import { Stream } from "@telorun/sdk";

export { celUint, Stream };

export function register() {}

export async function create(resource) {
  return {
    snapshot() {
      return { name: resource.metadata?.name, stream: typeof Stream };
    },
  };
}
