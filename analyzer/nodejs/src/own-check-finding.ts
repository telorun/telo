/**
 * A finding only the check of the module that wrote its place reports. A
 * published library cannot be edited, so what its own documents are refused for
 * by a reading its version predates never refuses the application loading it:
 * `telo check` reads it off the library's own verdict, at the library's lines or
 * at the import, and a load does not read it at all.
 *
 * Two readings are such: a root a region names, withheld for where the resource
 * stands — a kind's contract, a template's `inputs:`, a kind's own root context
 * or a barrier leaves it out — and what a body or a `base:` mapping writes
 * inline under no name, or in a field of another templated kind, read where that
 * kind's own body places it. A root only `"*"` reads is not, where the resource's
 * own placements leave it out: with nothing declaring it, it was refused before.
 *
 * Browser-safe.
 */
import type { AnalysisDiagnostic } from "./types.js";

const THROUGH_CALLS: unique symbol = Symbol("telo.analyzer.reads-through-calls");
const OWN_CHECK_ALONE: unique symbol = Symbol("telo.analyzer.own-check-alone");

/** `d`, refusing a root for what calls and places the resource. */
export function readingThroughCalls(d: AnalysisDiagnostic): AnalysisDiagnostic {
  return { ...d, [THROUGH_CALLS]: true } as AnalysisDiagnostic;
}

export function readsThroughCalls(d: AnalysisDiagnostic): boolean {
  return THROUGH_CALLS in d;
}

/** `d`, left to the check of the module that wrote its place. */
export function ownCheckAlone(d: AnalysisDiagnostic): AnalysisDiagnostic {
  return { ...d, [OWN_CHECK_ALONE]: true } as AnalysisDiagnostic;
}

export function isOwnCheckAlone(d: AnalysisDiagnostic): boolean {
  return OWN_CHECK_ALONE in d;
}

/** `d` as a host reads it. */
export function withoutReadingMarks(d: AnalysisDiagnostic): AnalysisDiagnostic {
  if (!(THROUGH_CALLS in d) && !(OWN_CHECK_ALONE in d)) return d;
  const out = { ...d } as AnalysisDiagnostic & { [THROUGH_CALLS]?: true; [OWN_CHECK_ALONE]?: true };
  delete out[THROUGH_CALLS];
  delete out[OWN_CHECK_ALONE];
  return out;
}
