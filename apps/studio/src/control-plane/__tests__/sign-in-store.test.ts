import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";

import { indexedDbSignInStore } from "../sign-in-store";

const ADDRESS = "https://telo.apps.test";

describe("the control plane sign-in store", () => {
  it("keeps one non-extractable key and the refresh token per address across page loads, and forgets both", async () => {
    const factory = new IDBFactory();
    const first = indexedDbSignInStore(() => factory);
    const key = await first.key(ADDRESS);
    await first.setRefreshToken(ADDRESS, "trt_a");

    const reloaded = indexedDbSignInStore(() => factory);
    expect((await reloaded.key(ADDRESS)).publicJwk).toEqual(key.publicJwk);
    expect(await reloaded.refreshToken(ADDRESS)).toBe("trt_a");
    expect(await reloaded.refreshToken("https://other.test")).toBeNull();

    await reloaded.forget(ADDRESS);
    expect(await reloaded.refreshToken(ADDRESS)).toBeNull();
    expect((await reloaded.key(ADDRESS)).publicJwk).not.toEqual(key.publicJwk);
  });

  it("refuses to keep a refresh token with no key it is bound to", async () => {
    const store = indexedDbSignInStore(() => new IDBFactory());
    await expect(store.setRefreshToken(ADDRESS, "trt_a")).rejects.toThrow(/no sign-in key/);
  });
});
