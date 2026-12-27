/**
 * The sites of a reach over named shapes that vary between configurations: each
 * item held under its condition, and the sites one configuration decides from
 * them. Browser-safe: no Node built-ins.
 */
import type { SchemaFromResolver, ShapeResolver, VaryingShapes } from "./reference-reach.js";
import { compareOrder, enumerateSites, type ConditionedReachSite, type ReachOrder, type ReachSite } from "./reach-sites.js";
/** {@link reachSites} with the named shapes `varying` answers read as their
 *  classes: every site any class puts there, each item with where it holds,
 *  one whose value a region shows shallow included. */
export function conditionedReachSites<C>(
  schema: Record<string, any>,
  data: unknown,
  varying: VaryingShapes<C>,
  schemaFrom?: SchemaFromResolver,
  withSchemaFrom = false,
  shapes?: ShapeResolver,
): ConditionedReachSite<C>[] {
  return enumerateSites(schema, data, { stops: true, schemaFrom, withSchemaFrom, shapes, varying: varying as VaryingShapes }) as ConditionedReachSite<C>[];
}

/**
 * The sites of one configuration, decided from a conditioned reach: each
 * site's items `held` keeps, in the order a walk of that configuration reaches
 * them, and each site holding none dropped — exactly the sites the reach over
 * that configuration's shapes enumerates.
 */
export function decidedReachSites<C>(
  sites: readonly ConditionedReachSite<C>[],
  held: (site: ConditionedReachSite<C>, condition: C) => boolean,
): ReachSite[] {
  const out: { site: ReachSite; first: ReachOrder }[] = [];
  for (const site of sites) {
    const { holding } = site;
    const keep = <T>(items: readonly T[], conditions: readonly C[], orders: readonly ReachOrder[]) =>
      items
        .map((item, i) => ({ item, order: orders[i]!, held: held(site, conditions[i]!) }))
        .filter((each) => each.held)
        .sort((a, b) => compareOrder(a.order, b.order));
    const refs = keep(site.refs, holding.refs, holding.order.refs);
    const steps = keep(site.steps, holding.steps, holding.order.steps);
    const scopes = keep(site.scopes, holding.scopes, holding.order.scopes);
    const schemaFrom = keep(site.schemaFrom, holding.schemaFrom, holding.order.schemaFrom);
    const firsts = [refs, steps, scopes, schemaFrom].flatMap((list) => (list.length > 0 ? [list[0]!.order] : []));
    if (firsts.length === 0) continue;
    const plain: ReachSite & { holding?: unknown } = { ...site };
    delete plain.holding;
    out.push({
      site: { ...plain, refs: refs.map((r) => r.item), steps: steps.map((s) => s.item), scopes: scopes.map((s) => s.item), schemaFrom: schemaFrom.map((s) => s.item) },
      first: firsts.sort(compareOrder)[0]!,
    });
  }
  return out.sort((a, b) => compareOrder(a.first, b.first)).map((each) => each.site);
}

