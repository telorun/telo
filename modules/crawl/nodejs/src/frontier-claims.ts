/**
 * Which crawler works each frontier in one kernel. Two crawlers on one frontier
 * would each drain the other's entries under their own configuration, so the
 * second to claim one is refused. Keyed by kernel: several kernels share a process.
 */
const claims = new Map<string, Map<object, symbol>>();

/** Claims `frontier` for `crawler`; answers the release, or undefined when another holds it. */
export function claimFrontier(kernel: string, frontier: object, crawler: symbol): (() => void) | undefined {
  let held = claims.get(kernel);
  if (!held) claims.set(kernel, (held = new Map()));
  const holder = held.get(frontier);
  if (holder !== undefined && holder !== crawler) return undefined;
  held.set(frontier, crawler);
  return () => {
    const current = claims.get(kernel);
    if (current?.get(frontier) !== crawler) return;
    current.delete(frontier);
    if (current.size === 0) claims.delete(kernel);
  };
}
