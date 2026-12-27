import type { InvokeContext, ResourceContext, ResourceInstance, RuntimeResource, TextRecord } from "@telorun/sdk";
import { mergeAssets, type AssetFile, type SpecNode } from "./composite.js";
import { isDeliveryDeferred } from "./delivery-deferred.js";
import { NO_ROOTS, type ElementAnswer, type ElementBindings, type ElementInputs, type ElementInstance, type ElementPlacement, type PreparedElement, type RootSchemas } from "./element.js";
import { filledNode } from "./fill-marking.js";
import type { Style } from "./node-placement.js";
import { PreparedOnce } from "./prepared-once.js";
import { unionReads, type HeaderReads } from "./request-header-reads.js";
import { RequestValues } from "./request-values.js";
import type { Binding } from "./row-binding.js";

/** The keys every element of this module takes. A member holding nothing is one left out. */
export interface PlacedFields {
  when?: boolean | null;
  visible?: Binding | null;
  style?: Style | null;
  fill?: boolean | null;
}

/** Where an element is being prepared. */
export interface PreparationSite extends ElementPlacement {
  ctx: ResourceContext;
}

/** A slot an element holds: its elements, or the entries of a navigation. */
interface HeldSlot {
  perRequest: boolean;
  headerReads: HeaderReads;
  assets: AssetFile[];
}

/** What an element draws. */
export interface ElementBody<F> {
  /** The fields computed on each delivery: data and expressions, never an instance. */
  fields: F;
  /** The slots it holds. */
  holds?: HeldSlot[];
  /** The files it needs beside the ones its elements do. */
  assets?: AssetFile[];
  /** What the model calls the one value it draws. */
  title?: TextRecord;
  /** The node of one delivery, over the computed fields; nothing leaves it out. */
  node(fields: F, bindings: ElementBindings, context?: InvokeContext): SpecNode | undefined | Promise<SpecNode | undefined>;
}

/** Nothing, for every request. */
const LEFT_OUT: PreparedElement = { deliver: () => undefined, perRequest: false, headerReads: new Set(), assets: [] };

/** `values` without the members holding nothing. */
export function withoutAbsent<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null && value !== undefined)) as Partial<T>;
}

/**
 * An element prepared from what it draws, delivered while `when` holds. One
 * whose `when` can never hold is not prepared, so nothing it holds is called.
 */
export async function deliveredWhen<F>(when: boolean | null | undefined, ctx: ResourceContext, prepare: () => Promise<ElementBody<F>>): Promise<PreparedElement> {
  const condition = new RequestValues({ when }, ctx);
  if (!condition.perRequest && condition.for(null).when === false) return LEFT_OUT;
  const { fields, holds = [], assets = [], title, node } = await prepare();
  const values = new RequestValues(fields, ctx);
  return {
    perRequest: condition.perRequest || values.perRequest || holds.some((elements) => elements.perRequest),
    headerReads: unionReads(condition.headerReads, values.headerReads, ...holds.map((elements) => elements.headerReads)),
    assets: mergeAssets(assets, ...holds.map((elements) => elements.assets)),
    ...(title === undefined ? {} : { title }),
    deliver: (bindings, context) => (condition.for(bindings.request).when === false ? undefined : node(values.for(bindings.request), bindings, context)),
  };
}

/** {@link deliveredWhen} of an element drawing a node of its own, under its `style`, `visible` and `fill`. */
export function preparedElement<F>({ when, visible, style, fill }: PlacedFields, ctx: ResourceContext, prepare: () => Promise<ElementBody<F>>): Promise<PreparedElement> {
  return deliveredWhen(when, ctx, async () => {
    const body = await prepare();
    return {
      ...body,
      fields: { own: body.fields, style, visible },
      node: async ({ own, ...keys }, bindings, context) => {
        const node = await body.node(own, bindings, context);
        return node && { ...node, ...withoutAbsent(keys), fill: fill === true };
      },
    };
  });
}

/** An element of this module called through `invoke` alone: prepared once for each
 *  set of roots it is called with. Every answer lists its files. */
export class InvokedElement {
  private readonly prepared = new PreparedOnce<PreparedElement>();

  constructor(
    private readonly where: string,
    private readonly ctx: ResourceContext,
    private readonly prepare: (roots: RootSchemas) => Promise<PreparedElement>,
  ) {}

  async invoke({ request, roots }: ElementInputs, context?: InvokeContext): Promise<ElementAnswer> {
    const placedOver = roots ?? NO_ROOTS;
    const { assets, perRequest, deliver } = await this.prepared.get(JSON.stringify(placedOver), () => this.prepare(placedOver));
    try {
      const node = await deliver({ request: request ?? null }, context);
      return { ...(node === undefined ? {} : { node: filledNode(node) }), assets, delivery: perRequest ? "dynamic" : "static" };
    } catch (error) {
      if (request !== undefined || !isDeliveryDeferred(error)) throw error;
      this.ctx.log.debug("An element cannot be drawn yet and answers its files alone", { code: error.code, where: this.where }, { error });
      return { assets, delivery: "deferred", reason: error.reason ?? error.message };
    }
  }
}

/** The controller of an element kind of this module, from how one of its resources is prepared at a place. */
export function elementController<R extends RuntimeResource>(kind: string, prepare: (resource: R, site: PreparationSite) => Promise<PreparedElement>) {
  return {
    async create(resource: R, ctx: ResourceContext): Promise<ResourceInstance & ElementInstance> {
      const where = `Ui.${kind} '${resource.metadata.name}'`;
      const invoked = new InvokedElement(where, ctx, (roots) => prepare(resource, { roots, where, ctx }));
      return {
        invoke: (inputs: ElementInputs, context?: InvokeContext) => invoked.invoke(inputs, context),
        prepareElement: (placement: ElementPlacement) => prepare(resource, { ...placement, ctx }),
      };
    },
  };
}
