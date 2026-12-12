/**
 * The forward views of the union that reference a declaration: a view
 * references what its upstream references at a place the view forwards, so a
 * referrer's views are found through the referrer — the declaration of the
 * union writing the reference, or one written inline in it — and the places
 * each view holds what its upstream wrote. Read as written in the union: the
 * key solver classes a referrers read by it, and a key's door answers the
 * views among a declaration's referrers by it, so both read one rule.
 *
 * Browser-safe.
 */
import { isAlternatives, type ConditionedDeclaration, type ConditionedExpansion, type ConditionedView, type World } from "./conditioned-expansion.js";
import { isTaggedSentinel } from "@telorun/templating";
import { placeByProjectedKeys } from "./region-part.js";
import { isAtOrAbove } from "./relation-sites.js";

type Keys = readonly (string | number)[];

/** A place a view holds a value its upstream wrote. */
interface ForwardedPlace {
  /** The view's union keys of the value. */
  readonly unionKeys: Keys;
  /** Where the upstream's holder document writes it. */
  readonly written: Keys;
}

const forwardedPlaces = new WeakMap<ConditionedView, readonly ForwardedPlace[]>();

/** Each value `view` holds that its upstream wrote — never one taken across a
 *  reference, which another declaration wrote. */
function forwardedIn(view: ConditionedView): readonly ForwardedPlace[] {
  let found = forwardedPlaces.get(view);
  if (found) return found;
  const out: ForwardedPlace[] = [];
  const visit = (value: unknown, keys: Keys): void => {
    if (isAlternatives(value)) {
      for (const option of value.options) {
        if (!option.present) continue;
        if (option.moved && !option.exact) out.push({ unionKeys: keys, written: option.at });
        visit(option.value, keys);
      }
      return;
    }
    if (value === null || typeof value !== "object" || isTaggedSentinel(value)) return;
    if (Array.isArray(value)) value.forEach((item, i) => visit(item, [...keys, i]));
    else for (const [key, field] of Object.entries(value)) visit(field, [...keys, key]);
  };
  visit(view.manifest, []);
  forwardedPlaces.set(view, (found = out));
  return found;
}

/** Each union's views by the declaration they forward from, or one of whose
 *  inline declarations they forward from, in the union's order. */
const viewsByDeclaration = new WeakMap<ConditionedExpansion, Map<ConditionedDeclaration, ConditionedView[]>>();

function viewsOf(union: ConditionedExpansion, target: ConditionedDeclaration): readonly ConditionedView[] {
  let index = viewsByDeclaration.get(union);
  if (!index) {
    index = new Map();
    const add = (declaration: ConditionedDeclaration | undefined, view: ConditionedView) => {
      if (!declaration) return;
      const list = index!.get(declaration);
      if (list) list.push(view);
      else index!.set(declaration, [view]);
    };
    for (const view of union.views) {
      add(view.upstream, view);
      if (view.upstream.declaredIn !== view.upstream) add(view.upstream.declaredIn, view);
    }
    viewsByDeclaration.set(union, index);
  }
  return index.get(target) ?? [];
}

/** A view carrying a reference forward, and the union keys it holds each at. */
export interface CarryingView {
  readonly view: ConditionedView;
  readonly carried: readonly Keys[];
}

/**
 * The views of the referrer at `within` (projected keys) of `target` — the
 * declaration itself, or one written inline in it — carrying forward the
 * references it holds at `slots` (projected keys of `target`), at `witness`:
 * each view built from `target` or from a consumer written in it that holds
 * a value written at or above a slot, below the referrer — a forward of the
 * referrer itself carries a reference to it, not one it holds.
 */
export function viewsCarrying(
  union: ConditionedExpansion,
  target: ConditionedDeclaration,
  within: Keys,
  slots: readonly Keys[],
  witness: World,
): CarryingView[] {
  const owner = within.length === 0 ? target.at : placeByProjectedKeys(union, target, within, witness).written;
  const written = slots.map((keys) => placeByProjectedKeys(union, target, keys, witness).written);
  const out: CarryingView[] = [];
  for (const view of viewsOf(union, target)) {
    const carried: Keys[] = [];
    for (const place of forwardedIn(view)) {
      if (!isAtOrAbove(owner, place.written) || (within.length > 0 && place.written.length <= owner.length)) continue;
      for (const slot of written) {
        if (isAtOrAbove(place.written, slot)) carried.push([...place.unionKeys, ...slot.slice(place.written.length)]);
      }
    }
    if (carried.length > 0) out.push({ view, carried });
  }
  return out;
}
