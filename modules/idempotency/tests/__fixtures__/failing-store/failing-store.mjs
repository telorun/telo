import { InvokeError } from "@telorun/sdk";

const isStore = (value) => typeof value?.putIfAbsent === "function";
const down = () => new InvokeError("ERR_STORE_DOWN", "the store is down");

export const Store = {
  async create(resource, ctx) {
    const left = Object.fromEntries(Object.entries(resource).map(([name, value]) => [name, Number(value)]));
    const store = () => ctx.resolveRef(resource.store, isStore, () => "'store'", "KvStore.Store");
    /** `write`, failing before it reaches the store while `failed` is left, then after it did while `unreported` is. */
    const scripted = async (failed, unreported, write) => {
      if (left[failed] > 0) {
        left[failed]--;
        throw down();
      }
      const written = await write();
      if (left[unreported] > 0) {
        left[unreported]--;
        throw down();
      }
      return written;
    };
    return {
      get: (key) => store().get(key),
      putIfAbsent: (...args) => scripted("failures", "unreportedClaims", () => store().putIfAbsent(...args)),
      compareAndSet: (key, version, value, ttlMs) =>
        scripted("failedSettlements", undefined, async () => {
          if (!resource.losesClaims) return store().compareAndSet(key, version, value, ttlMs);
          await store().compareAndDelete(key, version);
          return null;
        }),
      compareAndDelete: (...args) => scripted("failedReleases", "unreportedReleases", () => store().compareAndDelete(...args)),
    };
  },
};
