import type { ResourceManifest } from "@telorun/sdk";
import { authoredDeclarationOf } from "./declaration-scope.js";
import { crossReferences, type WrittenScope } from "./reference-crossing.js";

/**
 * Where a value a declaration holds was WRITTEN. A template body's entry holds
 * what its instance forwarded to it, so a name or an expression there is its
 * consumer's, and belongs to the consumer's module — never to the module the
 * entry is declared in.
 */
export interface WrittenPlace {
  readonly holder: ResourceManifest;
  readonly keys: readonly (string | number)[];
}

/** A value an entry received from `holder`, read at `keys` of it. */
export interface ForwardedPlace extends WrittenPlace {
  /** Where the entry holds it. */
  readonly at: readonly (string | number)[];
}

const received = new WeakMap<object, readonly ForwardedPlace[]>();

/** Record what `entry`, a body entry about to be registered, was forwarded. */
export function recordForwardedPlaces(entry: object, places: readonly ForwardedPlace[]): void {
  if (places.length > 0) received.set(entry, places);
}

/** What `declaration` was forwarded: recorded on the entry as registered,
 *  which its created copy answers for. */
function forwardedTo(declaration: object): readonly ForwardedPlace[] {
  return received.get(declaration) ?? received.get(authoredDeclarationOf(declaration) ?? declaration) ?? [];
}

/**
 * Where the value `holder` holds at `keys` was written, through every template
 * that forwarded it, each forward's references crossed as the forward crossed
 * them.
 */
export function writtenPlaceOf(
  holder: ResourceManifest,
  keys: readonly (string | number)[],
  instanceScope: WrittenScope,
  readDeclaration: (declaration: ResourceManifest) => ResourceManifest,
): WrittenPlace {
  let place: WrittenPlace = { holder, keys };
  for (;;) {
    const { holder: at, keys: path } = place;
    const from = forwardedTo(at).find((each) => each.at.length <= path.length && each.at.every((key, i) => key === path[i]));
    if (!from) return place;
    const source = [...from.keys, ...path.slice(from.at.length)];
    const crossed = crossReferences(from.holder, source, instanceScope, readDeclaration, from.holder);
    place = crossed ? { holder: crossed.writer as ResourceManifest, keys: crossed.keys } : { holder: from.holder, keys: source };
  }
}
