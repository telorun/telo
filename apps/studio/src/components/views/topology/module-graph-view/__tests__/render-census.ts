/**
 * Counts the components React renders, per commit, by component name.
 *
 * Installed as React's DevTools hook — the one door React opens to read what a
 * commit rendered — so it must be imported before `react-dom` is. A fiber
 * rendered when it mounted or performed work in that commit; a subtree whose
 * children are the previous commit's fibers was skipped whole.
 */

interface Fiber {
  type: unknown;
  elementType: unknown;
  flags: number;
  alternate: Fiber | null;
  child: Fiber | null;
  sibling: Fiber | null;
}

const PERFORMED_WORK = 1;
let counts = new Map<string, number>();

function nameOf(fiber: Fiber): string | undefined {
  for (const type of [fiber.type, fiber.elementType]) {
    if (typeof type === "function") {
      const fn = type as { displayName?: string; name?: string };
      return fn.displayName || fn.name || undefined;
    }
    if (type && typeof type === "object") {
      const wrapper = type as { displayName?: string; type?: unknown; render?: unknown };
      if (wrapper.displayName) return wrapper.displayName;
      const inner = wrapper.type ?? wrapper.render;
      if (typeof inner === "function") {
        const fn = inner as { displayName?: string; name?: string };
        return fn.displayName || fn.name || undefined;
      }
    }
  }
  return undefined;
}

function walk(fiber: Fiber | null): void {
  for (let at = fiber; at; at = at.sibling) {
    const rendered = at.alternate === null || (at.flags & PERFORMED_WORK) !== 0;
    const name = rendered ? nameOf(at) : undefined;
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    if (at.alternate && at.child === at.alternate.child) continue;
    walk(at.child);
  }
}

const hook = {
  supportsFiber: true,
  isDisabled: false,
  renderers: new Map(),
  inject: () => 1,
  checkDCE: () => undefined,
  onScheduleFiberRoot: () => undefined,
  onCommitFiberUnmount: () => undefined,
  onPostCommitFiberRoot: () => undefined,
  onCommitFiberRoot: (renderer: number, root: { current: Fiber }) => {
    const current = root.current;
    if (current.alternate && current.child === current.alternate.child) return;
    walk(current.child);
  },
};

(globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: unknown }).__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;

/** Starts counting afresh. */
export function resetCensus(): void {
  counts = new Map();
}

/** How many times each component rendered since the last reset. */
export function census(): ReadonlyMap<string, number> {
  return counts;
}
