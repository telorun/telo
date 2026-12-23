import { ManualClock, celTimestampFromMillis, type ResourceContext } from "@telorun/sdk";
import { describe, expect, it } from "vitest";
import {
  ERR_JOURNAL_KEY_BUSY,
  Journal,
  type JournalStore,
  MemoryJournalStoreController,
} from "../src/index.js";

const WRITER_TIMEOUT_MS = 30_000;

class StoreJournal extends Journal {
  constructor(private readonly backing: JournalStore) {
    super({ markerRetentionMs: 3_600_000, writerTimeoutMs: WRITER_TIMEOUT_MS });
  }

  protected get store(): JournalStore {
    return this.backing;
  }
}

/** The store with one interruption: the next call of a write runs `hook`, handed
 *  that write, in its place. */
function interruptible(store: JournalStore) {
  let armed: { method: keyof JournalStore; hook: (write: () => Promise<unknown>) => Promise<unknown> } | undefined;
  const interrupted = new Proxy(store, {
    get(target, property) {
      const member = Reflect.get(target, property) as (...args: unknown[]) => Promise<unknown>;
      return (...args: unknown[]) => {
        const write = () => member.apply(target, args);
        if (armed?.method !== property) return write();
        const { hook } = armed;
        armed = undefined;
        return hook(write);
      };
    },
  });
  return {
    store: interrupted,
    interrupt: (method: keyof JournalStore, hook: (write: () => Promise<unknown>) => Promise<unknown>) => {
      armed = { method, hook };
    },
  };
}

async function setup() {
  const clock = new ManualClock(1_700_000_000_000);
  const ctx = { clock, now: () => celTimestampFromMillis(clock.now()) } as unknown as ResourceContext;
  const { store, interrupt } = interruptible(await MemoryJournalStoreController.create({}, ctx));
  // Two replicas over one store.
  return { clock, interrupt, journal: new StoreJournal(store), other: new StoreJournal(store) };
}

const landsThenThrows = async (write: () => Promise<unknown>) => {
  await write();
  throw new Error("connection reset");
};

// What only an interrupted store write can stage; the rest of the versioned members
// is the shared suite's, on every store (`tests/__fixtures__/journal-suite`).
describe("JournalWriter.resync", () => {
  it("regains the key after an append that landed but was reported failed, answering its id", async () => {
    const { journal, interrupt } = await setup();
    const writer = await journal.claim("k");
    interrupt("compareAndAppend", landsThenThrows);
    await expect(writer.append("a")).rejects.toThrow("connection reset");
    await expect(writer.resync()).resolves.toBe(1);
    await expect(writer.append("b")).resolves.toBe(2);
  });

  it("regains the key after a heartbeat whose reply was lost", async () => {
    const { journal, interrupt } = await setup();
    const writer = await journal.claim("k");
    interrupt("compareAndSet", landsThenThrows);
    await expect(writer.touch()).rejects.toThrow("connection reset");
    await expect(writer.resync()).resolves.toBe(0);
    await expect(writer.touch()).resolves.toBeUndefined();
  });

  it("leaves an append still on its way to the store refused when it arrives", async () => {
    const { journal, interrupt } = await setup();
    const writer = await journal.claim("k");
    let late: (() => Promise<unknown>) | undefined;
    interrupt("compareAndAppend", async (write) => {
      late = write;
      throw new Error("timed out");
    });
    await expect(writer.append("late")).rejects.toThrow("timed out");
    await expect(writer.resync()).resolves.toBe(0);
    await expect(late!()).resolves.toBeNull();
    expect((await journal.read("k", 0)).entries).toEqual([]);
  });

  it("counts an append that lands between its read and its write", async () => {
    const { journal, interrupt } = await setup();
    const writer = await journal.claim("k");
    let late: (() => Promise<unknown>) | undefined;
    interrupt("compareAndAppend", async (write) => {
      late = write;
      throw new Error("timed out");
    });
    await expect(writer.append("late")).rejects.toThrow("timed out");
    interrupt("compareAndSet", async (write) => {
      await late!();
      return write();
    });
    await expect(writer.resync()).resolves.toBe(1);
  });

  it.each(["the holder", "the replica"])("has one winner when a replica takes the stale key as it resyncs: %s", async (first) => {
    const { clock, journal, other, interrupt } = await setup();
    const writer = await journal.claim("k");
    clock.advance(WRITER_TIMEOUT_MS + 1);
    const { version } = await other.read("k", 0, 0);
    const taking = () => other.claimAt("k", version!);
    const regaining = () => writer.resync();
    const [winner, loser] = first === "the holder" ? [regaining, taking] : [taking, regaining];
    // The winner's write lands after the loser read the key and before it writes.
    interrupt("compareAndSet", async (write) => {
      await winner();
      return write();
    });
    await expect(loser()).rejects.toMatchObject({ code: ERR_JOURNAL_KEY_BUSY });
    expect((await journal.read("k", 0, 0)).state).toBe("open");
  });
});
