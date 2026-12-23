import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import type { MemoryHost } from "./host-controller.js";

class CountOpenContexts implements ResourceInstance {
  constructor(
    private readonly host: unknown,
    private readonly ctx: ResourceContext,
  ) {}

  async invoke(): Promise<{ open: number }> {
    const isMemoryHost = (value: unknown): value is MemoryHost =>
      typeof (value as Partial<MemoryHost> | undefined)?.openContexts === "function";
    return { open: this.ctx.resolveRef(this.host, isMemoryHost, () => "'host'", "MemoryPlaywright.Host").openContexts() };
  }
}

export function register(): void {}

export async function create(resource: { host: unknown }, ctx: ResourceContext): Promise<CountOpenContexts> {
  return new CountOpenContexts(resource.host, ctx);
}
