import type { Host } from "./host.js";
import type { DocumentRef, ExpressionLocation } from "./scope.js";

/**
 * A held document as failures are reported against: where each of its
 * expressions is written, read from the locations resource of the document at
 * `url`, asked once on the document's first failure.
 */
export function documentAt(host: Pick<Host, "fetch">, url: string): DocumentRef {
  return {
    async locate(): Promise<ExpressionLocation[]> {
      const response = await host.fetch(url, { headers: { accept: "application/json" } });
      if (!response.ok) throw new Error(`the locations resource answered ${response.status}`);
      const body = (await response.json()) as { locations?: ExpressionLocation[] };
      if (!Array.isArray(body.locations)) throw new Error("the locations resource answered no locations");
      return body.locations;
    },
  };
}

/** The locations resource of the page document an address opens. */
export const pageLocationsUrl = (prefix: string, path: string): string => `${prefix}/_telo/ui/page/locations?path=${encodeURIComponent(path)}`;

/** The locations resource of a layout document. */
export const layoutLocationsUrl = (prefix: string, id: string): string => `${prefix}/_telo/ui/layout/locations?id=${encodeURIComponent(id)}`;
