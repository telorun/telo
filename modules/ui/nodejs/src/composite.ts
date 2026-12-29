import type { TextRecord } from "@telorun/sdk";
import { NO_ROOTS, type ElementInstance, type ElementPlacement, type PreparedElement, type Delivery, type RootSchemas } from "./element.js";
import { filledNode } from "./fill-marking.js";

/** What every `Ui.Composite` answers: the node a renderer draws and
 *  the files a browser must load for it. */

export type SpecNode = { type: string } & Record<string, unknown>;

export interface AssetFile {
  /** Hex SHA-256 the file is addressed by. */
  digest: string;
  /** Path below the digest; a browser entry's chunks keep theirs relative to it. */
  name: string;
  /** Absolute path of the file on this host. Absent where `body` holds what is served. */
  file?: string;
  body?: Uint8Array;
  mediaType: string;
}

export interface Provided {
  /** Absent when the composite has nothing to show. */
  node?: SpecNode;
  assets: AssetFile[];
  /** Absent, `static`. */
  delivery?: Delivery;
}

/** One list, each file once. */
export function mergeAssets(...lists: AssetFile[][]): AssetFile[] {
  const seen = new Map<string, AssetFile>();
  for (const asset of lists.flat()) seen.set(`${asset.digest}/${asset.name}`, asset);
  return [...seen.values()];
}

/** What a composite resolves to: what it answers, and what the model calls the one value it draws. */
export interface Resolved extends Provided {
  title?: TextRecord;
}

/** A composite of this module: resolved once for each place it stands in, over the roots bound there. */
export abstract class ResolvedOnce implements ElementInstance {
  protected abstract resolve(roots: RootSchemas): Promise<Resolved>;

  async invoke({ roots }: { roots?: RootSchemas }): Promise<Provided> {
    const { node, assets } = await this.resolve(roots ?? NO_ROOTS);
    return { ...(node === undefined ? {} : { node: filledNode(node) }), assets, delivery: "static" };
  }

  async prepareElement({ roots }: ElementPlacement): Promise<PreparedElement> {
    const { node, assets, title } = await this.resolve(roots);
    return { deliver: () => node, perRequest: false, headerReads: new Set(), assets, ...(title === undefined ? {} : { title }) };
  }
}
