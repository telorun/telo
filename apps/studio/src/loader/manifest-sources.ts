import type { ManifestSource } from "@telorun/analyzer";
import { ManifestCacheSource } from "@telorun/analyzer";
import type { AppSettings } from "../model";
import { CheckoutSource, checkoutFiles } from "./checkout-files";

/** The manifest sources the editor prepends to its loader.
 *
 *  A browser can't speak the OCI protocol, so `oci://` imports resolve against
 *  the hub's static manifest cache. A custom endpoint (a self-hosted hub) is
 *  returned here so it precedes the loader's built-in default and wins; with
 *  none configured the default applies. A development build adds the checkout
 *  it is served from, ahead of the workspace's own adapter, which would
 *  otherwise claim its paths. */
export function createManifestSources(settings: AppSettings): ManifestSource[] {
  const endpoint = settings.manifestCacheUrl?.trim();
  const checkout = checkoutFiles();
  return [
    ...(endpoint ? [new ManifestCacheSource(endpoint)] : []),
    ...(checkout ? [new CheckoutSource(checkout)] : []),
  ];
}
