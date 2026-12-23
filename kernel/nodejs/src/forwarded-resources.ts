import type { ReachSite } from "@telorun/analyzer";
import type { ResourceInstance } from "@telorun/sdk";
import { heldAt } from "./dependency-injection.js";
import type { SlotHolder } from "./dispatch-handle.js";
import { withValueAt } from "./inherited-mapping.js";
import { liveInstance } from "./live-instance.js";
import { isNeedFulfilment } from "./need-fulfilment.js";
import { handleOfInstance } from "./resource-handle.js";

/** The live resource `declaration` was created with at `site` — one a template
 *  forwarded or a `base:` mapping placed, held as its consumer's slot is. */
function forwardedAt(site: ReachSite): ResourceInstance | undefined {
  const value = site.data;
  if (site.refs.length === 0 || site.keys.length === 0 || typeof value !== "object" || value === null) return undefined;
  return !isNeedFulfilment(value) && handleOfInstance(value) ? (value as ResourceInstance) : undefined;
}

/** Write what `held` makes of each forwarded resource, on copies of the
 *  containers above it, which the declaration it was forwarded from shares.
 *  Answers whether there was one. */
function rewriteForwarded(
  declaration: Record<string, unknown>,
  sites: readonly ReachSite[],
  held: (site: ReachSite, forwarded: ResourceInstance) => ResourceInstance,
): boolean {
  let any = false;
  for (const site of sites) {
    const forwarded = forwardedAt(site);
    if (!forwarded) continue;
    any = true;
    const next = held(site, forwarded);
    if (next !== forwarded) withValueAt(declaration, site.keys, next);
  }
  return any;
}

/** Put the instance itself at each site a resource was forwarded to, so the
 *  creation checks read a declaration holding no consumer's handle. Answers
 *  whether there was one, which {@link holdForwarded} then has to hold. */
export function releaseForwarded(declaration: Record<string, unknown>, sites: readonly ReachSite[]): boolean {
  return rewriteForwarded(declaration, sites, (_, forwarded) => liveInstance(forwarded));
}

/** Hold each resource `declaration` was created with as its own slot says. */
export function holdForwarded(
  declaration: Record<string, unknown>,
  sites: readonly ReachSite[],
  holder: SlotHolder,
): void {
  rewriteForwarded(declaration, sites, (site, forwarded) => heldAt(site, holder, forwarded));
}
