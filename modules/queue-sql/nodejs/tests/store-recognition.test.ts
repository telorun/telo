import { isAddressableQueueStore, QUEUE_STORE_ABI } from "@telorun/queue";
import { describe, expect, it } from "vitest";
import { SqlQueueStore } from "../src/sql-queue-store.js";

describe("the SQL queue store", () => {
  it("answers the store contract generation the queue operations read", () => {
    const store = Object.create(SqlQueueStore.prototype) as SqlQueueStore;
    expect(store.abi()).toBe(QUEUE_STORE_ABI);
    expect(isAddressableQueueStore(store)).toBe(true);
  });
});
