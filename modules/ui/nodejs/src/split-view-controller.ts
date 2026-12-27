import type { ResourceContext, ResourceInstance, RuntimeResource } from "@telorun/sdk";
import { prepareAside, type AsideConfig } from "./aside.js";
import { mergeAssets, ResolvedOnce, type Resolved } from "./composite.js";
import type { RootSchemas } from "./element.js";
import { resolveElements } from "./prepared-elements.js";
import { NOTHING } from "./request-failure.js";

type SplitViewResource = RuntimeResource & { aside: AsideConfig; content: unknown };

/** An aside beside its content, folding away on request and into a surface on a
 *  narrow viewport; both trees resolved once. */
class SplitView extends ResolvedOnce {
  constructor(
    private readonly resource: SplitViewResource,
    private readonly ctx: ResourceContext,
  ) {
    super();
  }

  protected async resolve(roots: RootSchemas): Promise<Resolved> {
    const owner = `Ui.SplitView '${this.resource.metadata.name}'`;
    const aside = await prepareAside(this.resource.aside, { roots, where: owner }, this.ctx);
    const beside = await resolveElements(this.resource.content, { at: "/content", roots, where: `${owner} content` }, this.ctx);
    return {
      node: { type: "split", aside: await aside.deliver({ request: null }), content: beside.nodes[0] ?? NOTHING },
      assets: mergeAssets(aside.assets, beside.assets),
    };
  }
}

export async function create(resource: SplitViewResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new SplitView(resource, ctx);
}
