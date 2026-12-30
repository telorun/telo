/**
 * What one source was asked for at its current trigger: each value once,
 * whatever came of it, until something reads the source again — a change of its
 * question, a write announced for it, its reader back in sight.
 */
export class AskedOnce {
  private trigger?: string;
  private readonly asked = new Set<string>();

  /** The keys of `wanted` to ask for now: every one at a new trigger, then each not asked yet that is not `labelled` already. */
  next(trigger: string, wanted: readonly string[], labelled: (key: string) => boolean = () => false): string[] {
    const fresh = this.trigger !== trigger;
    if (fresh) this.asked.clear();
    this.trigger = trigger;
    const due = [...new Set(wanted)].filter((key) => fresh || (!this.asked.has(key) && !labelled(key)));
    for (const key of due) this.asked.add(key);
    return due;
  }

  /** Whether nothing read the source again since `trigger`, so an answer to what was asked at it still counts. */
  standsAt(trigger: string): boolean {
    return this.trigger === trigger;
  }

  /** Nothing more is asked for these until the next trigger. */
  settle(keys: readonly string[]): void {
    for (const key of keys) this.asked.add(key);
  }

  /** What is no longer wanted is forgotten: wanted again, it is asked for again. */
  keep(wanted: ReadonlySet<string>): void {
    for (const key of this.asked) if (!wanted.has(key)) this.asked.delete(key);
  }
}
