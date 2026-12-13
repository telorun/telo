import type { ViewModel } from "@telorun/editor-protocol";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { EngineKinds, KindSchemaStore } from "../language/kind-schema-store";

/** The module's kinds as its engine reads them, asking for each schema not held
 *  yet; null when the engine does not serve kind schemas or no model is ready.
 *  The same object until what it reads changes. */
export function useEngineKinds(
  store: KindSchemaStore | null,
  modulePath: string | null | undefined,
  model: ViewModel | null,
): EngineKinds | null {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!store) return () => undefined;
      const subscription = store.subscribe(onChange);
      return () => subscription.dispose();
    },
    [store],
  );
  useSyncExternalStore(subscribe, () => store?.version ?? 0);
  const serves = !!store && !!modulePath && !!model && store.serves(modulePath);
  useEffect(() => {
    if (serves) store!.request(modulePath!, model!);
  }, [serves, store, modulePath, model]);
  const latest = useRef(model);
  latest.current = model;
  const signature = serves ? store!.signatureOf(model!) : null;
  return useMemo(
    () => (signature === null ? null : store!.kindsOf(latest.current!)),
    [signature, store],
  );
}
