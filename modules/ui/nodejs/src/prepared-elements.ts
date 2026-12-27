import { canonicalTypeSchemaId, RuntimeError, type InvokeContext, type ResourceContext, type TextRecord } from "@telorun/sdk";
import { mergeAssets, type AssetFile, type SpecNode } from "./composite.js";
import { deferredBy, DeliveryDeferred, ERR_UI_DELIVERY_DEFERRED, firstCallFailure, NO_REASON, placedAt, together } from "./delivery-deferred.js";
import { isElement, type ElementBindings, type ElementInputs, type ElementInstance, type ElementRequest, type ElementPlacement, type PreparedElement } from "./element.js";
import { ListedAssets } from "./listed-assets.js";
import { declaresMember } from "./model-schema.js";
import { errorNode, NodeJudge } from "./node-judge.js";
import { placedNode, type PlacementKeys } from "./node-placement.js";
import { unionReads, type HeaderReads } from "./request-header-reads.js";

const NO_READS: HeaderReads = new Set();

/** The slot elements are written in. */
export interface ElementSlot extends ElementPlacement {
  /** The slot's JSON Pointer in the holder's own declaration (`/children`). */
  at: string;
}

/** An element of a slot: prepared, under the name a refusal gives it, or the node it stands as for every request. */
type Held = { element: PreparedElement; subject: string } | { standing: SpecNode | undefined };

/** What an element delivers, a deferral named by the element that cannot be drawn yet. */
async function delivered({ element, subject }: { element: PreparedElement; subject: string }, bindings: ElementBindings, context?: InvokeContext): Promise<SpecNode | undefined> {
  try {
    return await element.deliver(bindings, context);
  } catch (error) {
    throw deferredBy(error, subject);
  }
}

/**
 * The elements of one slot, prepared: what a holder delivers its nodes with.
 * An element that is the same on every delivery was delivered, once, when it
 * was prepared; every other is delivered for each request.
 */
export class PreparedElements {
  /** Whether a delivery may differ from another. */
  readonly perRequest: boolean;
  /** The request headers the nodes are built from; `*` for any. */
  readonly headerReads: HeaderReads;
  /** Every file any node of the slot can name, each once. */
  readonly assets: AssetFile[];
  /** What the model calls the value the slot's one element draws. */
  readonly title: TextRecord | undefined;

  constructor(
    private readonly held: readonly Held[],
    elements: readonly PreparedElement[],
    private readonly judge: NodeJudge,
  ) {
    this.perRequest = held.some((each) => "element" in each);
    this.headerReads = elements.length === 0 ? NO_READS : unionReads(...elements.map((element) => element.headerReads));
    this.assets = mergeAssets(...elements.map((element) => element.assets));
    this.title = elements.length === 1 ? elements[0]!.title : undefined;
  }

  /** The nodes of one delivery in the order written, an element with nothing to show left out. */
  async deliver(bindings: ElementBindings, context?: InvokeContext): Promise<SpecNode[]> {
    const nodes = await together(
      this.held.map(async (each) => {
        if ("standing" in each) return each.standing;
        const node = await delivered(each, bindings, context);
        return node && this.judge.settle(node);
      }),
    );
    return nodes.filter((node): node is SpecNode => node !== undefined);
  }

  /** The node of the slot's one element under a placement's keys: still to be
   *  judged where the element's own is, so it is judged once, by the holder. */
  async deliverPlaced(bindings: ElementBindings, keys: PlacementKeys, context?: InvokeContext): Promise<SpecNode | undefined> {
    const [only] = this.held;
    if (only === undefined) return undefined;
    if ("standing" in only) return only.standing && this.judge.placed(only.standing, keys);
    const node = await delivered(only, bindings, context);
    return node && placedNode(node, keys);
  }
}

/** Whether a contract declares a member of its input. */
export function takes(contract: Record<string, unknown> | undefined, member: string, ctx: ResourceContext, where: string): boolean {
  return contract !== undefined && declaresMember(contract, member, { ctx, owner: where }, "inputType");
}

/**
 * An element that implements `invoke` alone, called with the members its
 * contract declares and no other. The first call carries no request: its files
 * are the ones served, and its node is what is drawn where the tree is resolved
 * once. Unless its answer is `static`, it is called again for each request,
 * also where its contract takes none.
 */
async function invoked(element: ElementInstance, pointer: string, { roots, where }: ElementPlacement, subject: string, ctx: ResourceContext): Promise<PreparedElement> {
  if (!ctx.resolveContract) {
    throw new RuntimeError("ERR_CONTROLLER_HOST_INCOMPATIBLE", `${where}: this host cannot read an element's contract, which placing one that implements 'invoke' alone needs.`);
  }
  const { inputType } = ctx.resolveContract(pointer);
  const bound: ElementInputs = takes(inputType, "roots", ctx, where) ? { roots } : {};
  const takesRequest = takes(inputType, "request", ctx, where);
  const first = await element.invoke(bound).catch((error: unknown) => {
    throw firstCallFailure(error, subject);
  });
  const files = new ListedAssets(`${where}: the element`, "its nodes", first.assets);
  if (first.delivery === "static") return { deliver: () => first.node, perRequest: false, headerReads: NO_READS, assets: files.assets };
  const forRequest = async (request: ElementRequest, context?: InvokeContext): Promise<SpecNode | undefined> => {
    const { node, assets, delivery, reason = NO_REASON } = await element.invoke({ ...(takesRequest ? { request } : {}), ...bound }, context);
    files.check(assets);
    if (delivery !== "deferred") return node;
    ctx.log.error("An element called for a request answers that it cannot be drawn yet, and is shown as an error", { code: ERR_UI_DELIVERY_DEFERRED, where: subject, reason });
    // The reason may quote the application's own expressions, so a viewer is not sent it.
    return errorNode(ERR_UI_DELIVERY_DEFERRED, "This part of the page cannot be drawn yet. The server's log says why.");
  };
  return {
    deliver: ({ request }, context) => {
      if (request !== null) return forRequest(request, context);
      if (first.delivery === "deferred") throw new DeliveryDeferred(first.reason ?? NO_REASON);
      return first.node;
    },
    perRequest: true,
    headerReads: takesRequest ? "*" : NO_READS,
    assets: files.assets,
  };
}

/** The judge of the nodes one holder delivers, reporting on its log. */
export function nodeJudge(ctx: ResourceContext, where: string): NodeJudge {
  return new NodeJudge(ctx.createTypeValidator(canonicalTypeSchemaId("Ui", "SpecNode")), (type, reason) =>
    ctx.log.error("A node is not valid for this request and is shown as an error", { code: "ERR_UI_NODE_INVALID", where, type, reason }),
  );
}

/**
 * The elements a slot holds, a list or one, prepared for delivery: through
 * `prepareElement` where an element implements it, else through `invoke`. A
 * slot holding nothing delivers nothing. Called from `init()` on, never from
 * `create()`: an element's contract is read off the holder's declaration.
 */
export async function prepareElements(value: unknown, { at, roots, where }: ElementSlot, ctx: ResourceContext): Promise<PreparedElements> {
  const written = value == null ? [] : Array.isArray(value) ? value.map((each, index) => ({ each, pointer: `${at}/${index}`, where: `${where}[${index}]` })) : [{ each: value, pointer: at, where }];
  const judge = nodeJudge(ctx, where);
  const elements: PreparedElement[] = [];
  const held: Held[] = [];
  for (const { each, pointer, where: placed } of written) {
    const instance = ctx.resolveRef(each, isElement, () => `the element at ${placed}`, "Ui.Element");
    const placement = { roots, where: placed };
    const subject = placedAt(instance, "element", placed);
    const element = await (instance.prepareElement ? instance.prepareElement(placement) : invoked(instance, pointer, placement, subject, ctx));
    elements.push(element);
    if (element.perRequest) held.push({ element, subject });
    else {
      const node = await element.deliver({ request: null });
      held.push({ standing: node && judge.settle(node) });
    }
  }
  return new PreparedElements(held, elements, judge);
}

/** What the elements of a slot resolved once come to. */
export interface ResolvedElements {
  nodes: SpecNode[];
  assets: AssetFile[];
  title?: TextRecord;
}

/** The elements of a slot whose holder is resolved once, delivered with no request. */
export async function resolveElements(value: unknown, slot: ElementSlot, ctx: ResourceContext): Promise<ResolvedElements> {
  const elements = await prepareElements(value, slot, ctx);
  return { nodes: await elements.deliver({ request: null }), assets: elements.assets, ...(elements.title === undefined ? {} : { title: elements.title }) };
}
