import { useRef } from "react";
import { clockSeconds, currentLocale } from "../ambient-roots.js";
import { evaluate, readsAny, type Binding, type Outcome } from "../delegated.js";
import type { Roots } from "../scope.js";

const same = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((value, index) => value === b[index]);

/** What `bindings` read of the scope, in one order: the same values, by identity, are the same outcomes. */
function read(bindings: readonly Binding[], roots: Roots): unknown[] {
  return [...readsAny(bindings)].map((name) => (name === "clock" ? clockSeconds() : name === "locale" ? currentLocale() : roots[name]));
}

/** The outcomes of `bindings`, evaluated again only when a binding or something one of them reads is another: a page draws a chart more often than its rows change. */
export function useOutcomes(bindings: readonly Binding[], roots: Roots): readonly Outcome[] {
  const held = useRef<{ bindings: readonly Binding[]; values: readonly unknown[]; outcomes: readonly Outcome[] } | undefined>(undefined);
  const values = read(bindings, roots);
  if (!held.current || !same(held.current.bindings, bindings) || !same(held.current.values, values)) {
    held.current = { bindings, values, outcomes: bindings.map((binding) => evaluate(binding, roots)) };
  }
  return held.current.outcomes;
}

/** `roots` as they were while everything `bindings` read of them is the same. */
export function useRootsRead(bindings: readonly Binding[], roots: Roots): Roots {
  const held = useRef<{ values: readonly unknown[]; roots: Roots } | undefined>(undefined);
  const values = read(bindings, roots);
  if (!held.current || !same(held.current.values, values)) held.current = { values, roots };
  return held.current.roots;
}
