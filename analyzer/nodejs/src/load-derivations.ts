/**
 * What judging a stored declaration derives from its load alone, whatever the
 * document: derived when a judgement first asks for it, kept for as long as the
 * load's set and the kinds registered over it stand, and dropped with them. A
 * judgement adds only its document and what that reaches.
 *
 * Browser-safe.
 */
import type { ResourceManifest } from "@telorun/sdk";
import type { NamedShapeDeclaration } from "./named-shape-extends.js";
import type { ZoneRequirementSpec } from "./resolve-zone-requirements.js";
import type { ApplicationTexts } from "./validate-texts.js";

export interface LoadDerivations {
  /** The named shapes the imported libraries declare. */
  libraryShapes(): readonly NamedShapeDeclaration[];
  /** The zone requirements each imported library's exports carry open. */
  zoneSeeds(): ReadonlyMap<string, ZoneRequirementSpec[]>;
  /** The texts the application and its libraries show. */
  applicationTexts(): ApplicationTexts;
}

interface Held {
  readonly generation: number;
  readonly derivations: LoadDerivations;
}

/** The derivations of each load, by the module a judgement places its document
 *  in where that is a library's, whose names are then read as the entry's own. */
export class DerivationsByLoad {
  private readonly held = new WeakMap<ResourceManifest[], Map<string | undefined, Held>>();

  of(manifests: ResourceManifest[], library: string | undefined, generation: number, derive: () => LoadDerivations): LoadDerivations {
    let byLibrary = this.held.get(manifests);
    if (!byLibrary) this.held.set(manifests, (byLibrary = new Map()));
    const known = byLibrary.get(library);
    if (known?.generation === generation) return known.derivations;
    const derivations = derive();
    byLibrary.set(library, { generation, derivations });
    return derivations;
  }
}

/** `derive`, asked once. */
export function once<T>(derive: () => T): () => T {
  let known: { readonly value: T } | undefined;
  return () => (known ??= { value: derive() }).value;
}
