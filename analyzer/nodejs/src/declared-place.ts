/**
 * Where a declaration written inside another is written: the document holding
 * it, as findings report that document, and its place there. Kept beside the
 * manifest rather than on it, for the readers comparing declarations by where
 * they are written — two may share a kind and a name.
 *
 * Browser-safe.
 */
import { joinConcretePath, type ResourceManifest } from "@telorun/sdk";
import type { AnalysisDiagnostic } from "./types.js";

export interface DeclaredPlace {
  readonly resource: { readonly kind: string; readonly name: string };
  readonly source: string | undefined;
  /** The line its document starts at. */
  readonly sourceLine: number | undefined;
  readonly path: string;
}

const places = new WeakMap<object, DeclaredPlace>();

/** Records that `manifest` is written at `path` of `document`, which findings
 *  report as `resource` — its own kind and name when absent. */
export function declareWrittenInside(
  manifest: ResourceManifest,
  document: ResourceManifest,
  path: string,
  resource: DeclaredPlace["resource"] = { kind: document.kind, name: document.metadata?.name as string },
): void {
  const meta = document.metadata as { source?: unknown; sourceLine?: unknown } | undefined;
  places.set(manifest, {
    resource,
    source: typeof meta?.source === "string" ? meta.source : undefined,
    sourceLine: typeof meta?.sourceLine === "number" ? meta.sourceLine : undefined,
    path,
  });
}

/** The recorded place of a declaration written inside another; nothing for a
 *  document. */
export function declaredPlaceOf(manifest: object): DeclaredPlace | undefined {
  return places.get(manifest);
}

/** Marks a finding whose `data` already names its written place, which no
 *  placement moves. */
const WRITTEN: unique symbol = Symbol("telo.analyzer.written");

/** `d`, whose `data` names the place it is written at. */
export function atWrittenPlace(d: AnalysisDiagnostic): AnalysisDiagnostic {
  return { ...d, [WRITTEN]: true } as AnalysisDiagnostic;
}

/** `d`, about `path` of the declaration written at `place`, reported there. */
export function reportedAtDeclaredPlace(d: AnalysisDiagnostic, place: DeclaredPlace, path: string): AnalysisDiagnostic {
  return atWrittenPlace({
    ...d,
    data: {
      ...(d.data as Record<string, unknown> | undefined),
      resource: place.resource,
      filePath: place.source,
      path: joinConcretePath(place.path, path),
    },
  });
}

export function isAtWrittenPlace(d: AnalysisDiagnostic): boolean {
  return (d as { [WRITTEN]?: true })[WRITTEN] === true;
}

/** `d` without the mark {@link reportedAtDeclaredPlace} left. */
export function withoutWrittenMark(d: AnalysisDiagnostic): AnalysisDiagnostic {
  const out = { ...d } as AnalysisDiagnostic & { [WRITTEN]?: true };
  delete out[WRITTEN];
  return out;
}
