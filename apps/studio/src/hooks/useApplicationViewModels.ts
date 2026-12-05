import { useEffect, useMemo, useRef, useState } from "react";
import type { ViewModelStatus, ViewModelStore } from "../language/view-model-store";

/** The view model of each module in `modulePaths`, read for as long as the
 *  calling component is mounted. The map keeps its identity until a status
 *  changes, so an effect depending on it runs once per change. */
export function useApplicationViewModels(
  store: ViewModelStore | null,
  modulePaths: readonly string[],
): ReadonlyMap<string, ViewModelStatus> {
  const [version, setVersion] = useState(0);
  const key = JSON.stringify(modulePaths);
  useEffect(() => {
    if (!store) return;
    const subscriptions = (JSON.parse(key) as string[]).map((path) =>
      store.subscribe(path, () => setVersion((v) => v + 1)),
    );
    return () => subscriptions.forEach((subscription) => subscription.dispose());
  }, [store, key]);
  const held = useRef<ReadonlyMap<string, ViewModelStatus>>(new Map());
  return useMemo(() => {
    const next = new Map<string, ViewModelStatus>();
    if (store) for (const path of modulePaths) next.set(path, store.get(path));
    const same =
      next.size === held.current.size && [...next].every(([path, status]) => held.current.get(path) === status);
    if (!same) held.current = next;
    return held.current;
    // `version` is what moves when a status does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, key, version]);
}
