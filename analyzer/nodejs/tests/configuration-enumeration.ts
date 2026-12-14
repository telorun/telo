/**
 * The configurations of an analysis's dimensions, listed one by one: the
 * differential's oracle list and the label it reads off a finding. Production
 * never lists configurations — an analysis reads them as one condition — so
 * this lives with the tests alone.
 */
import { agreesWith, describeBlocks, type Assignment, type Dimension } from "../src/configuration-dimensions.js";
import { ConditionSpace, type Condition } from "../src/presence-condition.js";

/** The member dimensions of each input read through several members. */
function memberGroups(dimensions: readonly Dimension[]): Dimension[][] {
  const byInput = new Map<string, Dimension[]>();
  for (const dimension of dimensions) {
    if (dimension.projection !== "member") continue;
    const key = `${dimension.input}.${dimension.name}`;
    byInput.set(key, [...(byInput.get(key) ?? []), dimension]);
  }
  return [...byInput.values()].filter((group) => group.length > 1);
}

/** Every configuration of `dimensions`: their product, with the member
 *  dimensions of one input agreeing on its absence. */
export function enumerateConfigurations(dimensions: readonly Dimension[]): Assignment[] {
  let out: Record<string, unknown>[] = [{}];
  for (const dimension of dimensions) {
    const next: Record<string, unknown>[] = [];
    for (const partial of out) {
      for (const value of dimension.values) next.push({ ...partial, [dimension.key]: value });
    }
    out = next;
  }
  const groups = memberGroups(dimensions);
  return out.filter((assignment) =>
    groups.every((group) => {
      const nulls = group.filter((d) => assignment[d.key] === null).length;
      return nulls === 0 || nulls === group.length;
    }),
  );
}

/** The configurations of `dimensions` a partial assignment (`within`) keeps. */
export function configurationsWithin(dimensions: readonly Dimension[], within: Assignment = {}): Assignment[] {
  return enumerateConfigurations(dimensions).filter((configuration) => agreesWith(within, configuration));
}

/** The configurations `configurations` lists, as a condition over `space`. */
export function configurationsCondition(space: ConditionSpace, configurations: readonly Assignment[]): Condition {
  return space.some(configurations.map((a) => space.assignment(a)));
}

/** The label of `subset` among `all` (both assignments over `dimensions`), as
 *  a finding holding in `subset` carries it: `(when variables.dialect is
 *  postgres)`, or the empty set's. */
export function describeConfigurations(
  subset: readonly Assignment[],
  all: readonly Assignment[],
  dimensions: readonly Dimension[],
): string {
  if (subset.length === 0) return "(in a branch no configuration takes)";
  const space = new ConditionSpace(dimensions);
  return describeBlocks(space.cover(configurationsCondition(space, subset), configurationsCondition(space, all)), dimensions);
}
