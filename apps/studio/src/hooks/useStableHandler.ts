import { useCallback, useInsertionEffect, useRef } from "react";

/**
 * A function of fixed identity that calls the latest `handler` — for a callback
 * handed to a memoized child that calls it only in response to an event, so a
 * parent re-render that rebuilds the callback does not re-render the child.
 * Never call it while rendering: it reads the handler of the last commit.
 */
export function useStableHandler<A extends unknown[], R>(handler: (...args: A) => R): (...args: A) => R {
  const latest = useRef(handler);
  // Before any layout effect, so a child's effect never calls a stale handler.
  useInsertionEffect(() => {
    latest.current = handler;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}
