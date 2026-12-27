/**
 * Where a template body dispatches its entries — what an instance of the kind
 * invokes, runs, provides from, mounts or starts. Read off the body as one
 * consumer expands it, so an inline target is the entry it was hoisted to and a
 * place a lifted choice decides is read in each of its options. A construct the
 * expansion left as written names nothing.
 *
 * Browser-safe.
 */
import { isRefSentinel } from "@telorun/templating";
import { EVERYWHERE, holdingOf, isAlternatives, meet, type BodyDispatch, type Holding } from "./conditioned-expansion.js";
import { ConditionSpace } from "./presence-condition.js";
import { localRefName } from "./ref-sentinel-target.js";
import { isResolvedReference } from "./resolved-reference.js";

const SINGLE_KEYS = ["invoke", "run", "provide", "mount"] as const;

/** The entries `body`, each choice of it decided, dispatches, by name. */
export function dispatchedEntries(body: Record<string, unknown>): ReadonlySet<string> {
  return new Set(bodyDispatches(body, new ConditionSpace([])).keys());
}

/** Every dispatch `body` makes, by the name of the entry it reaches. */
export function bodyDispatches(body: Record<string, unknown>, space: ConditionSpace): ReadonlyMap<string, readonly BodyDispatch[]> {
  const out = new Map<string, BodyDispatch[]>();
  const read = (value: unknown, key: string, rank: readonly number[], holding: Holding): void => {
    if (isAlternatives(value)) {
      for (const option of value.options) if (option.present) read(option.value, key, rank, meet(space, holding, holdingOf(option)));
      return;
    }
    if (Array.isArray(value)) {
      if (key === "targets") value.forEach((item, i) => read(item, key, [...rank, i], holding));
      return;
    }
    const name = isRefSentinel(value) ? localRefName(value) : isResolvedReference(value) ? value.name : undefined;
    if (name === undefined) return;
    const known = out.get(name) ?? [];
    known.push({ key, rank, holding });
    out.set(name, known);
  };
  SINGLE_KEYS.forEach((key, i) => read(body[key], key, [i], EVERYWHERE));
  read(body.targets, "targets", [SINGLE_KEYS.length], EVERYWHERE);
  return out;
}
