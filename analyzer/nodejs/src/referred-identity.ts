/**
 * The identity a referrers read covers a declaration by — what a key's door
 * answers `referrersOf` for: a declaration of its own by its name, one written
 * inline by its top-level holder's name and its place there. Exact, so a key
 * covering one inline declaration's referrers covers no other written in the
 * same holder.
 *
 * Browser-safe.
 */
import { pathText } from "./template-expansion.js";

type Keys = readonly (string | number)[];

interface Origin {
  readonly keysFromParent?: Keys;
  readonly stepTarget?: true;
}

/** The identity of the declaration at `place` of the declaration `name` —
 *  that declaration itself when `place` is empty. */
export function referredIdentity(name: string, place: Keys): string {
  return place.length === 0 ? name : `${name}\u0000${pathText(place)}`;
}

/** The identity of `m`: an extracted declaration traced through its origins
 *  to the top-level declaration it is written in, each parent found by
 *  `parentOf` — a step's dispatch target is identified by its name; its name
 *  where it is no extraction, or a parent cannot be found. */
export function referredIdentityOf(
  m: { readonly metadata?: unknown },
  parentOf: (child: { readonly metadata?: unknown }) => { readonly metadata?: unknown } | undefined,
): string | undefined {
  const own = (m.metadata as { name?: unknown } | undefined)?.name;
  if (typeof own !== "string") return undefined;
  let place: Keys = [];
  let current = m;
  for (;;) {
    const origin = (current.metadata as { xTeloOrigin?: Origin } | undefined)?.xTeloOrigin;
    if (!origin || origin.stepTarget || !origin.keysFromParent) break;
    const parent = parentOf(current);
    if (!parent) return own;
    place = [...origin.keysFromParent, ...place];
    current = parent;
  }
  const name = (current.metadata as { name?: unknown } | undefined)?.name;
  return typeof name === "string" ? referredIdentity(name, place) : own;
}
