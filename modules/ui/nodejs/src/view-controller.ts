import type { ResourceContext, ResourceInstance, RuntimeResource } from "@telorun/sdk";
import { ResolvedOnce, type Resolved } from "./composite.js";
import type { RootSchemas } from "./element.js";
import { resolveElements } from "./prepared-elements.js";

type ViewResource = RuntimeResource & { content: unknown };

/** One node tree, provided resolved. */
class View extends ResolvedOnce {
  constructor(
    private readonly resource: ViewResource,
    private readonly ctx: ResourceContext,
  ) {
    super();
  }

  protected async resolve(roots: RootSchemas): Promise<Resolved> {
    const where = `Ui.View '${this.resource.metadata.name}' content`;
    const { nodes, ...held } = await resolveElements(this.resource.content, { at: "/content", roots, where }, this.ctx);
    return nodes.length === 0 ? { assets: [] } : { node: nodes[0], ...held };
  }
}

export async function create(resource: ViewResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new View(resource, ctx);
}
