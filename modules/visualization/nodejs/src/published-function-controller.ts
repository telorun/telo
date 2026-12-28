import { type ResourceContext, type ResourceInstance, RuntimeError } from "@telorun/sdk";

interface PublishedFunctionResource {
  metadata: { name: string };
  entry: string;
  export: string;
  /** A type slot reads as the id of the shape it names. */
  props: { $ref?: string };
}

/** What `provide()` answers of a `MarkExport` or `ChartExport`: the built module the function is in, and its name there. */
export interface PublishedDrawing {
  /** The built ES module, as a `file:` URL. */
  file: string;
  /** The other files the module loads, as `file:` URLs. */
  siblings: string[];
  /** Changes when any byte of the module or its siblings does. */
  digest: string;
  /** The scene contract the function was written against. */
  abi: string;
  export: string;
  /** The JSON Schema of the settings it takes. */
  props: object;
}

export interface PublishedFunctionInstance {
  provide(): Promise<PublishedDrawing>;
}

/** Answers from the module that declares the resource, so whoever holds it reaches that module's file. */
class PublishedFunction implements ResourceInstance, PublishedFunctionInstance {
  #resolved?: Promise<PublishedDrawing>;

  constructor(
    private readonly resource: PublishedFunctionResource,
    private readonly ctx: ResourceContext,
  ) {}

  provide(): Promise<PublishedDrawing> {
    this.#resolved ??= this.resolve();
    return this.#resolved;
  }

  private async resolve(): Promise<PublishedDrawing> {
    const { file, siblings, digest, abi } = await this.ctx.resolveBrowserEntry(this.resource.entry);
    const { export: name, props } = this.resource;
    const schema = props.$ref === undefined ? undefined : this.ctx.lookupSchema(props.$ref);
    if (!schema) {
      throw new RuntimeError("ERR_REF_UNRESOLVED", `'${this.resource.metadata.name}': 'props' does not name a data shape.`);
    }
    // Creation refused an entry declaring no `abi`.
    return { file, siblings, digest, abi: abi!, export: name, props: schema };
  }
}

export async function create(
  resource: PublishedFunctionResource,
  ctx: ResourceContext,
): Promise<ResourceInstance> {
  return new PublishedFunction(resource, ctx);
}
