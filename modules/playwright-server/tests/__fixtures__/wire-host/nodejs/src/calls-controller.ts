import type { ResourceContext, ResourceInstance } from "@telorun/sdk";
import type { FastifyInstance } from "fastify";
import { WireHost } from "./host-controller.js";

/** `GET <mount>/<session>` answers `{ made, cancelled }`. */
class Calls implements ResourceInstance {
  constructor(
    private readonly host: unknown,
    private readonly ctx: ResourceContext,
  ) {}

  register(app: FastifyInstance, prefix: string): void {
    const host = this.ctx.resolveRef(this.host, (value): value is WireHost => value instanceof WireHost, () => "'host'", "WireHost.Host");
    app.get(`${prefix}/:session`, async (request) => host.callsOf((request.params as { session: string }).session));
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(): void {}

export async function create(resource: { host: unknown }, ctx: ResourceContext): Promise<Calls> {
  return new Calls(resource.host, ctx);
}
