import type { ViewModelStatus, ViewModelStore } from "./view-model-store";

/** The module's view-model status once it is no longer loading: read as it
 *  stands, else waited for. `undefined` with no store. */
export function settledViewModel(
  store: ViewModelStore | null,
  modulePath: string,
): Promise<ViewModelStatus | undefined> {
  if (!store) return Promise.resolve(undefined);
  const now = store.get(modulePath);
  if (now.state !== "loading") return Promise.resolve(now);
  return new Promise((resolve) => {
    const subscription = store.subscribe(modulePath, () => {
      const status = store.get(modulePath);
      if (status.state === "loading") return;
      subscription.dispose();
      resolve(status);
    });
  });
}
