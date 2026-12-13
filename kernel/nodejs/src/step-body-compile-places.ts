import { celEvalModeAt, concreteEvalPaths, evalPathOfScope, stepBodyAt, type CelEvalSites } from "@telorun/analyzer";
import { concretePathOf, isCompiledValue, type ConcretePathKey } from "@telorun/sdk";

/**
 * Where a resource's creation-time expansion meets the step bodies of the shared
 * grammar. An enclosing compile site (a provider's `**`, a `base:` child's, an
 * annotated field holding steps) stops at a step body; beneath one only the step
 * fragments' own compile fields (`timeout`, the retry policy's) are evaluated at
 * creation, and every other field is the step engine's. Both answers are the
 * analyzer's eval-mode question, so `telo check` and the kernel agree.
 */

/** Every step body `sites` declares, as an eval-path pattern: what an enclosing
 *  compile site leaves as written. */
export function stepBodyPatterns(sites: CelEvalSites): string[] {
  return (sites.steps ?? []).map(evalPathOfScope).filter((path): path is string => !!path);
}

/** The concrete places of `value` inside a step body that are evaluated once,
 *  when the resource holding them is created. */
export function stepBodyCompilePlaces(value: Record<string, unknown>, sites: CelEvalSites): ConcretePathKey[][] {
  if (!sites.steps?.length) return [];
  const seen = new Set<string>();
  const places: ConcretePathKey[][] = [];
  for (const pattern of sites.compile) {
    if (pattern === "**") continue;
    for (const parts of concreteEvalPaths(value, pattern, isCompiledValue)) {
      const path = concretePathOf(parts);
      if (seen.has(path)) continue;
      seen.add(path);
      if (stepBodyAt(sites, path) !== undefined && celEvalModeAt(sites, path) === "compile") places.push(parts);
    }
  }
  return places;
}
