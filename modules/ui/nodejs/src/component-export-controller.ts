import type { ResourceContext, ResourceInstance, RuntimeResource } from "@telorun/sdk";
import { entryAssets, type AssetRef } from "./browser-entry-assets.js";
import { addressProperties } from "./component-props.js";
import type { AssetFile } from "./composite.js";
import { declaredModel } from "./model-schema.js";

type ComponentExportResource = RuntimeResource & { entry: string; export: string; props: unknown };

/** The code behind a placed component: the members its node carries, beside the files. Whatever places one of its own spreads them, so nothing else is answered here. */
export interface ExportedComponent {
  export: string;
  module: AssetRef;
  stylesheets: AssetRef[];
  abi?: string;
  external: string[];
  assets: AssetFile[];
}

export interface ComponentExportInstance {
  provide(): Promise<ExportedComponent>;
  /** The properties it declares as an address of the application. */
  addresses(): ReadonlySet<string>;
}

export function isComponentExport(candidate: unknown): candidate is ComponentExportInstance {
  const component = candidate as Partial<ComponentExportInstance> | null;
  return typeof component?.provide === "function" && typeof component.addresses === "function";
}

class ComponentExport implements ResourceInstance {
  private resolved?: Promise<ExportedComponent>;
  private declared?: ReadonlySet<string>;

  constructor(
    private readonly resource: ComponentExportResource,
    private readonly ctx: ResourceContext,
  ) {}

  provide(): Promise<ExportedComponent> {
    this.resolved ??= this.resolve();
    return this.resolved;
  }

  addresses(): ReadonlySet<string> {
    this.declared ??= addressProperties(declaredModel(this.resource.props, this.ctx, `Ui.ComponentExport '${this.resource.metadata.name}'`, "props"));
    return this.declared;
  }

  private async resolve(): Promise<ExportedComponent> {
    const entry = await this.ctx.resolveBrowserEntry(this.resource.entry);
    const { module, assets } = entryAssets(entry);
    return {
      export: this.resource.export,
      module,
      stylesheets: assets
        .filter((asset) => asset.mediaType === "text/css")
        .map(({ digest, name }) => ({ digest, name })),
      ...(entry.abi === undefined ? {} : { abi: entry.abi }),
      external: entry.external,
      assets,
    };
  }
}

export async function create(resource: ComponentExportResource, ctx: ResourceContext): Promise<ResourceInstance> {
  return new ComponentExport(resource, ctx);
}
