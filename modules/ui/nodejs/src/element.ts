import type { InvokeContext, TextRecord } from "@telorun/sdk";
import type { AssetFile, SpecNode } from "./composite.js";
import type { JsonSchema } from "./model-schema.js";
import type { HeaderReads } from "./request-header-reads.js";

/** The JSON Schema of each root the browser binds where an element is placed, by name. */
export type RootSchemas = Readonly<Record<string, JsonSchema>>;

export const NO_ROOTS: RootSchemas = {};

/** The request a tree is drawn for. */
export interface ElementRequest {
  headers: Record<string, string>;
  ip?: string;
  lang?: string;
}

/** What an element is called with: the request, none on the one call made while
 *  its holder is prepared, and the roots bound where it is placed. */
export interface ElementInputs {
  request?: ElementRequest;
  roots?: RootSchemas;
}

/**
 * What an answer says of other deliveries: `static` is the same on every one,
 * `dynamic` is what is drawn now and may differ on the next, and `deferred`
 * cannot be drawn yet and is an answer of files only.
 */
export type Delivery = "static" | "dynamic" | "deferred";

/** Where an element is placed, once per placement. */
export interface ElementPlacement {
  roots: RootSchemas;
  /** Names the placement in what is logged and refused. */
  where: string;
}

/** What one delivery is made for: the request, null where the tree is resolved once. */
export interface ElementBindings {
  request: ElementRequest | null;
}

/** An element prepared for one placement. */
export interface PreparedElement {
  /** The node for one delivery; nothing leaves the element out. The holder
   *  judges the node and marks what fills, so neither is done here. */
  deliver(bindings: ElementBindings, context?: InvokeContext): SpecNode | undefined | Promise<SpecNode | undefined>;
  /** Whether the node depends on the request. One that does not is delivered
   *  once, at preparation, and stands for every request. */
  perRequest: boolean;
  /** The request headers the node is built from; `*` for any. */
  headerReads: HeaderReads;
  /** Every file any node it delivers can name. */
  assets: AssetFile[];
  /** What the model calls the one value it draws, where it draws one. */
  title?: TextRecord;
}

/** What an element answers. */
export interface ElementAnswer {
  /** Absent when it has nothing to show, or when it cannot be drawn yet. */
  node?: SpecNode;
  /** Every file any node it can answer names, whatever the request. */
  assets?: AssetFile[];
  /** Absent, `dynamic`. */
  delivery?: Delivery;
  /** Why a `deferred` one cannot be drawn yet. */
  reason?: string;
}

/**
 * A `Ui.Element`, as whoever places it holds it. `invoke` is the whole
 * contract, and calling it has no effect beyond its answer: it is called once
 * per placement with no request, and again for each one unless that answer's
 * `delivery` is `static`. `prepareElement`, called once per placement instead,
 * is the fast path of one that holds elements or reads the request.
 */
export interface ElementInstance {
  invoke(inputs: ElementInputs, context?: InvokeContext): Promise<ElementAnswer>;
  prepareElement?(placement: ElementPlacement): PreparedElement | Promise<PreparedElement>;
}

export const isElement = (candidate: unknown): candidate is ElementInstance =>
  typeof (candidate as ElementInstance | null)?.invoke === "function";
