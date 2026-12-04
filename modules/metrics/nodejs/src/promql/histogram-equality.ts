/** Whether two histograms are the same value, as `changes()` and `==` compare them. */

import type { FloatHistogram } from "./native-histogram.js";

export function histogramsEqualForChanges(a: FloatHistogram, b: FloatHistogram): boolean {
  if (a.schema !== b.schema || a.zeroThreshold !== b.zeroThreshold || a.zeroCount !== b.zeroCount) return false;
  if (a.count !== b.count || !(a.sum === b.sum || (Number.isNaN(a.sum) && Number.isNaN(b.sum)))) return false;
  if (a.usesCustomBuckets() && JSON.stringify(a.customValues) !== JSON.stringify(b.customValues)) return false;
  const ca = a.compacted();
  const cb = b.compacted();
  for (const [ma, mb] of [[ca.positive, cb.positive], [ca.negative, cb.negative]] as const) {
    if (ma.size !== mb.size) return false;
    for (const [k, v] of ma) if (mb.get(k) !== v) return false;
  }
  return true;
}
