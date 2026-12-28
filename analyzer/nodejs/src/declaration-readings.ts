/**
 * What a pass that rewrites no declaration reads of each one whole: its
 * reference sites, the walks a rule finds one site in, the binder its rules
 * resolve references through. Each is read once per declaration however many of
 * its sites are judged, so judging a declaration costs its sites, not their
 * square. Held for the pass alone, since the next one may rewrite.
 *
 * Browser-safe.
 */
import type { ReachSite } from "./reach-sites.js";

/** A list of sites with each found by the text of its place; the first of one place. */
export interface PlacedSites<S> {
  readonly sites: readonly S[];
  at(path: string): S | undefined;
}

export function placedSites<S>(sites: readonly S[], pathOf: (site: S) => string): PlacedSites<S> {
  let byPath: Map<string, S> | undefined;
  return {
    sites,
    at: (path) => {
      if (!byPath) {
        byPath = new Map();
        for (const site of sites) {
          const at = pathOf(site);
          if (!byPath.has(at)) byPath.set(at, site);
        }
      }
      return byPath.get(path);
    },
  };
}

export class DeclarationReadings {
  private readonly held = new WeakMap<object, Map<string, unknown>>();

  /** What `derive` reads of `declaration`, named `what`: read on the first ask. */
  of<T>(declaration: object, what: string, derive: () => T): T {
    let byName = this.held.get(declaration);
    if (!byName) this.held.set(declaration, (byName = new Map()));
    if (!byName.has(what)) byName.set(what, derive());
    return byName.get(what) as T;
  }
}

/** What `derive` reads of `declaration`, held by the pass where it holds any. */
export function readOnce<T>(readings: DeclarationReadings | undefined, declaration: object, what: string, derive: () => T): T {
  return readings ? readings.of(declaration, what, derive) : derive();
}

/** The sites `enumerate` lists of `declaration`, by place. */
export function sitesByPlace(
  readings: DeclarationReadings | undefined,
  declaration: object,
  enumerate: () => readonly ReachSite[],
): PlacedSites<ReachSite> {
  return readOnce(readings, declaration, "referenceSites", () => placedSites(enumerate(), (site) => site.path));
}
