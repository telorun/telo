/** A map holding at most `limit` entries, dropping the least recently used; `evicted` hears each one dropped. */
export class BoundedCache<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(
    private readonly limit: number,
    private readonly evicted?: (value: V) => void,
  ) {}

  get(key: K): V | undefined {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }

  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.limit) {
      const [oldest, dropped] = this.entries.entries().next().value as [K, V];
      this.entries.delete(oldest);
      this.evicted?.(dropped);
    }
  }

  /** Empties the cache, each entry heard as evicted. */
  clear(): void {
    const dropped = [...this.entries.values()];
    this.entries.clear();
    for (const value of dropped) this.evicted?.(value);
  }
}
