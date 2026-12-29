/**
 * A declaration as the expressions of one relation group show it: the way to
 * each expression and to each place it reads held, everything beside those
 * shallow. Built once for all of them and read by place, so what an expression
 * beside thousands of others is held to costs its own way alone.
 *
 * Browser-safe.
 */
import { shallowMember } from "./shallow-member.js";

type Keys = readonly (string | number)[];

export class ShownDeclaration {
  private readonly held = new Map<string, unknown>();

  constructor(readonly manifest: Record<string, any>) {}

  /** What `derive` reads of the manifest, named `what`: read on the first ask. */
  of<T>(what: string, derive: () => T): T {
    if (!this.held.has(what)) this.held.set(what, derive());
    return this.held.get(what) as T;
  }
}

let shownObserver: (() => void) | undefined;

/** Observe, until the returned function is called, every place of a declaration
 *  that is shown to a relation group. */
export function observeShownPlaces(listener: () => void): () => void {
  shownObserver = listener;
  return () => {
    if (shownObserver === listener) shownObserver = undefined;
  };
}

/** The keys leading on, and whether the place itself is held whole. */
interface Way {
  whole: boolean;
  readonly beneath: Map<string, Way>;
}

/** `declaration` holding each place of `held` as it stands: its `kind` and
 *  `metadata`, each object on the way with its other members shallow, and each
 *  list on the way at the indices leading on alone. */
export function shownDeclaration(declaration: Record<string, any>, held: Iterable<Keys>): ShownDeclaration {
  const root: Way = { whole: false, beneath: new Map() };
  for (const keys of [["kind"], ["metadata"], ...held]) {
    let way = root;
    for (const key of keys) {
      let next = way.beneath.get(String(key));
      if (!next) way.beneath.set(String(key), (next = { whole: false, beneath: new Map() }));
      way = next;
    }
    way.whole = true;
  }
  const show = (value: unknown, way: Way | undefined): unknown => {
    shownObserver?.();
    if (!way) return shallowMember(value);
    if (way.whole || value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const [index, next] of way.beneath) if (Number(index) in value) out[Number(index)] = show(value[Number(index)], next);
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [key, member] of Object.entries(value)) out[key] = show(member, way.beneath.get(key));
    return out;
  };
  return new ShownDeclaration(show(declaration, root) as Record<string, any>);
}
