/**
 * Which of what a reconcile replaces is restarted in place, and which is built
 * beside what it replaces. Resources bound early to one another are replaced as
 * one unit: a part.
 */
import type { ModuleContext } from "./module-context.js";

/** A holder and what it is bound to, by place. */
export type PlaceEdge = readonly [holder: string, target: string];

/** What a reconcile replaces, by place, and how. */
export interface ReplacementPlan {
  readonly beside: ReadonlySet<string>;
  readonly inPlace: ReadonlySet<string>;
  /** What the running resources are bound early to. */
  readonly bound: readonly PlaceEdge[];
  /** The libraries that go whole, with the imports reaching them. */
  readonly whole: ReadonlySet<ModuleContext>;
  /** The kinds registered again, by canonical name: with what is built beside,
   *  or with what restarts in place. */
  readonly kinds: { readonly beside: ReadonlySet<string>; readonly inPlace: ReadonlySet<string> };
}

/** Every place `plan` replaces, adds or removes; what is of a library that goes
 *  whole is its import's. */
export function placesReplaced({ beside, inPlace }: ReplacementPlan): ReadonlySet<string> {
  return new Set([...beside, ...inPlace]);
}

export function samePlan(a: ReplacementPlan, b: ReplacementPlan): boolean {
  const same = <T>(one: ReadonlySet<T>, other: ReadonlySet<T>) =>
    one.size === other.size && [...one].every((each) => other.has(each));
  return (
    same(a.beside, b.beside) &&
    same(a.inPlace, b.inPlace) &&
    same(a.whole, b.whole) &&
    same(a.kinds.beside, b.kinds.beside) &&
    same(a.kinds.inPlace, b.kinds.inPlace)
  );
}

export interface Replacements {
  /** Everything replaced, added or removed. */
  readonly places: ReadonlySet<string>;
  /** The early-bound edges among anything, of the load that runs and of the next. */
  readonly bound: Iterable<PlaceEdge>;
  /** Edges only the holder's part follows: a resource restarts in place after its
   *  kind was registered beside, never the other way round. */
  readonly follows: Iterable<PlaceEdge>;
  /** What the next load's declarations refer to, bound early or not. */
  readonly refersTo: Iterable<PlaceEdge>;
  /** Whether nothing runs at a place the next load declares. */
  readonly added: (place: string) => boolean;
  /** Whether a second instance cannot stand beside the running one, or the
   *  running one was started. */
  readonly inPlace: (place: string) => boolean;
}

/**
 * What is restarted in place: every member of a part one member of which has to
 * be. A replacement built beside what runs cannot wait for a resource that
 * exists only after the restarts, so whatever refers to an added one of those
 * joins its part.
 */
export function restartedInPlace({ places, bound, follows, refersTo, added, inPlace }: Replacements): Set<string> {
  const joined = new Map([...places].map((place) => [place, new Set<string>()]));
  const after = ([holder, target]: PlaceEdge): void => {
    if (places.has(holder) && places.has(target)) joined.get(target)!.add(holder);
  };
  for (const [holder, target] of bound) {
    after([holder, target]);
    after([target, holder]);
  }
  for (const edge of follows) after(edge);
  for (const edge of refersTo) if (places.has(edge[1]) && added(edge[1])) after(edge);

  const restarted = new Set<string>();
  const queue = [...places].filter(inPlace);
  while (queue.length > 0) {
    const place = queue.pop()!;
    if (restarted.has(place)) continue;
    restarted.add(place);
    queue.push(...joined.get(place)!);
  }
  return restarted;
}
