import { useInsertionEffect, useRef } from "react";

/**
 * Functions of fixed identity, one per key, each calling the function this
 * render gave that key — for callbacks built per entry in a list and handed to a
 * memoized child, so a parent re-render that rebuilds them does not re-render
 * the child. A relay called while rendering reads the last commit's function.
 */
export function useRelays(): <A extends unknown[], R>(key: string, handler: (...args: A) => R) => (...args: A) => R {
  const latest = useRef(new Map<string, (...args: never[]) => unknown>());
  const relays = useRef(new Map<string, (...args: never[]) => unknown>());
  const given = new Map<string, (...args: never[]) => unknown>();
  useInsertionEffect(() => {
    latest.current = given;
  });
  return <A extends unknown[], R>(key: string, handler: (...args: A) => R) => {
    given.set(key, handler as (...args: never[]) => unknown);
    let relay = relays.current.get(key);
    if (!relay) {
      relay = (...args: never[]) => (latest.current.get(key) ?? given.get(key))?.(...args);
      relays.current.set(key, relay);
    }
    return relay as unknown as (...args: A) => R;
  };
}
