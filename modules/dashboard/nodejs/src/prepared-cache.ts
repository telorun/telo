/** A value held for one use of it. */
export interface Lease<T> {
  readonly value: T;
  /** Ends the use; again, it does nothing. */
  release(): Promise<void>;
}

interface Entry<T> {
  readonly value: Promise<T>;
  uses: number;
  evicted: boolean;
}

/**
 * The most recently used values, each made once however many ask for it at
 * once. The one used longest ago leaves first, and a value that left is
 * released once nobody uses it.
 */
export class PreparedCache<T extends { release(): Promise<void> }> {
  /** In order of use, the latest last. */
  private readonly entries = new Map<string, Entry<T>>();

  constructor(private readonly limit: number) {}

  async lease(key: string, make: () => Promise<T>): Promise<Lease<T>> {
    let entry = this.entries.get(key);
    this.entries.delete(key);
    entry ??= { value: make(), uses: 0, evicted: false };
    this.entries.set(key, entry);
    entry.uses++;
    let value: T;
    try {
      value = await entry.value;
    } catch (error) {
      // What could not be made is made again by the next to ask.
      if (this.entries.get(key) === entry) this.entries.delete(key);
      throw error;
    }
    let released = false;
    const lease: Lease<T> = {
      value,
      release: async () => {
        if (released) return;
        released = true;
        entry.uses--;
        if (entry.evicted && entry.uses === 0) await value.release();
      },
    };
    try {
      await this.evict();
    } catch (error) {
      await lease.release();
      throw error;
    }
    return lease;
  }

  private async evict(): Promise<void> {
    const released: Promise<void>[] = [];
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.limit) break;
      this.entries.delete(key);
      entry.evicted = true;
      if (entry.uses === 0) released.push(entry.value.then((value) => value.release()));
    }
    await Promise.all(released);
  }
}
