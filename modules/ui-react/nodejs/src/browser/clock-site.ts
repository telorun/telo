import { useContext, useEffect, useMemo, useReducer, useRef } from "react";
import { evaluate, readsRoot, type Binding } from "./delegated.js";
import { pageClock, type ClockSite } from "./page-clock.js";
import { RootsContext } from "./renderer-context.js";
import { useInView } from "./sight.js";
import type { Roots } from "./scope.js";

const scanned = new WeakMap<object, readonly Binding[]>();

/** Every delegated value anywhere in `value` that reads `clock`. */
export function clockBindings(value: unknown): readonly Binding[] {
  if (value === null || typeof value !== "object") return [];
  const held = scanned.get(value);
  if (held) return held;
  const found: Binding[] = [];
  const visit = (each: unknown): void => {
    if (each === null || typeof each !== "object") return;
    if (Array.isArray(each)) return each.forEach(visit);
    if (typeof (each as { expression?: unknown }).expression === "string") {
      if (readsRoot(each as Binding, "clock")) found.push(each as Binding);
      return;
    }
    Object.values(each).forEach(visit);
  };
  visit(value);
  scanned.set(value, found);
  return found;
}

/**
 * What the bindings come to over the roots, as one text: each outcome in turn —
 * a value, nothing, or a failure by its message. Two draws with equal text
 * have drawn the same.
 */
export function outcomeKey(bindings: readonly Binding[], roots: Roots): string {
  return bindings
    .map((binding) => {
      const outcome = evaluate(binding, roots);
      return outcome.kind === "value" ? `v${JSON.stringify(outcome.value)}` : outcome.kind === "nothing" ? "n" : `f${outcome.message}`;
    })
    .join("\u0000");
}

/**
 * Draws the calling component again on each tick of the page's clock for which
 * `result` — the outcomes of every clock-reading value it drew — differs from
 * the last, while `reads` holds and what holds it is drawn. Content under a
 * false `visible` is not evaluated: it registers, and is read for the first
 * time, when it is next drawn.
 */
export function useClockSite(reads: boolean, result: () => string): void {
  const visible = useInView();
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const latest = useRef(result);
  latest.current = result;
  const site = useRef<ClockSite | undefined>(undefined);
  useEffect(() => {
    if (!reads || !visible) return;
    const registered: ClockSite = { evaluate: () => latest.current(), redraw };
    site.current = registered;
    const stop = pageClock.register(registered);
    return () => {
      site.current = undefined;
      stop();
    };
  }, [reads, visible]);
  // Whatever drew it — a tick, or anything else — what it now shows is what the next tick is judged against.
  useEffect(() => {
    if (site.current) pageClock.rebase(site.current);
  });
}

/** {@link useClockSite} over the outcomes of the clock-reading bindings the calling component draws, each over `roots`. */
export function useClockOutcomes(bindings: readonly Binding[], roots: Roots): void {
  useClockSite(bindings.length > 0, () => outcomeKey(bindings, roots));
}

/**
 * A place: the component evaluating `drawn` and drawing it. It registers once if any
 * value in `drawn` reads `clock`, over `roots` or the roots in scope. Pass only what this
 * component evaluates itself; what a child evaluates is the child's place.
 */
export function useClockPlace(drawn: readonly unknown[], roots?: Roots): void {
  const scope = useContext(RootsContext);
  // A place passes the same parts, in the same number, at every draw.
  const bindings = useMemo(() => clockBindings(drawn), drawn);
  useClockOutcomes(bindings, roots ?? scope);
}
