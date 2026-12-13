import type { ViewModelStatus, ViewModelStore } from "./view-model-store";

/** The wait was ended from outside — cancelled, or its store disposed — before
 *  the module was analysed. */
export interface ViewModelWaitEnded {
  state: "ended";
}

/** Whether the engine has not yet analysed the module: `loading` while it is
 *  asked, `absent` until its first analysis lands. Both are transient. */
export function isAwaitingAnalysis(status: ViewModelStatus): boolean {
  return status.state === "loading" || status.state === "absent";
}

/** The module's view-model status once the engine has answered for it: read as
 *  it stands, else waited for until it is `ready`, `unsupported`, `remote` or
 *  `failed`. `undefined` with no store; `ended` when `signal` aborts or the
 *  store is disposed first, so a wait never outlives what it waits on. */
export function settledViewModel(
  store: ViewModelStore | null,
  modulePath: string,
  signal?: AbortSignal,
): Promise<ViewModelStatus | ViewModelWaitEnded | undefined> {
  if (!store) return Promise.resolve(undefined);
  const now = store.get(modulePath);
  if (!isAwaitingAnalysis(now)) return Promise.resolve(now);
  if (signal?.aborted) return Promise.resolve({ state: "ended" });
  return new Promise((resolve) => {
    let disposal: { dispose(): void } | undefined;
    const finish = (result: ViewModelStatus | ViewModelWaitEnded) => {
      subscription.dispose();
      disposal?.dispose();
      signal?.removeEventListener("abort", abort);
      resolve(result);
    };
    const abort = () => finish({ state: "ended" });
    const subscription = store.subscribe(modulePath, () => {
      const status = store.get(modulePath);
      if (!isAwaitingAnalysis(status)) finish(status);
    });
    signal?.addEventListener("abort", abort, { once: true });
    disposal = store.onDispose(abort);
  });
}
