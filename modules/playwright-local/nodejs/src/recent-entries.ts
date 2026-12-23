/** The latest entries of a growing list, each keeping the ordinal it was added under. */
export class RecentEntries<T> {
  private readonly entries: Array<{ index: number; value: T }> = [];
  private added = 0;

  constructor(private readonly capacity: number) {}

  /** The ordinal of the latest entry, 0 before the first. */
  get last(): number {
    return this.added;
  }

  add(value: T): number {
    this.entries.push({ index: ++this.added, value });
    if (this.entries.length > this.capacity) this.entries.shift();
    return this.added;
  }

  get(index: number): T | undefined {
    return this.entries[index - (this.entries[0]?.index ?? 0)]?.value;
  }

  /** Entries added after `index` that `wanted` keeps, oldest first, `limit` at most;
   *  `next` is the last one's ordinal when more follow. */
  page(
    index: number,
    limit: number,
    wanted: (value: T) => boolean,
  ): { entries: Array<{ index: number; value: T }>; next: number | null } {
    const matching = this.entries.filter((entry) => entry.index > index && wanted(entry.value));
    const entries = matching.slice(0, limit);
    return { entries, next: matching.length > limit ? entries[entries.length - 1]!.index : null };
  }
}
