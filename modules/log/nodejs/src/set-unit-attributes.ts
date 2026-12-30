import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";

interface SetUnitAttributesInputs {
  attributes: Record<string, unknown>;
}

/**
 * Adds to the unit of work the call is part of. The kernel redacts each value as this
 * resource's log records are, refuses the runtime's own names, and does nothing when the
 * call is in no unit.
 */
class LogSetUnitAttributes implements ResourceInstance<SetUnitAttributesInputs, Record<string, never>> {
  constructor(private readonly ctx: ResourceContext) {}

  async invoke(inputs: SetUnitAttributesInputs, context: InvokeContext): Promise<Record<string, never>> {
    this.ctx.setUnitAttributes(context, inputs.attributes);
    return {};
  }
}

export async function create(resource: unknown, ctx: ResourceContext): Promise<LogSetUnitAttributes> {
  return new LogSetUnitAttributes(ctx);
}
