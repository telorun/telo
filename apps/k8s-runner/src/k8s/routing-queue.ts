import type { PortMapping } from "@telorun/runner-core";

interface WaitingAnnouncement {
  declared: PortMapping[];
  settled: Promise<void>;
  discard(): void;
}

/**
 * The routing changes of one pod, one whole change at a time. A change's failure
 * belongs to whoever awaits it and never stops the next one.
 */
export class RoutingQueue {
  private tail: Promise<unknown> = Promise.resolve();
  /** The announcement each app has waiting: at most one, the newest. */
  private readonly waiting = new Map<string, WaitingAnnouncement>();

  /** Run a change once every one before it settled; settles with it. */
  turn(change: () => Promise<void>): Promise<void> {
    const settled = this.tail.then(change);
    this.tail = settled.catch(() => undefined);
    return settled;
  }

  /** Take a turn for an app's declared set. One still waiting takes the newer
   *  set in its place, so both callers settle with the one change. */
  announce(
    app: string,
    declared: PortMapping[],
    apply: (declared: PortMapping[]) => Promise<void>,
  ): Promise<void> {
    const waiting = this.waiting.get(app);
    if (waiting) {
      waiting.declared = declared;
      return waiting.settled;
    }
    let discard!: () => void;
    const discarded = new Promise<void>((resolve) => (discard = resolve));
    const entry: WaitingAnnouncement = { declared, settled: discarded, discard };
    this.waiting.set(app, entry);
    const applied = this.turn(async () => {
      if (this.waiting.get(app) !== entry) return;
      this.waiting.delete(app);
      await apply(entry.declared);
    });
    entry.settled = Promise.race([applied, discarded]);
    return entry.settled;
  }

  /** Drop every announcement still waiting; each settles now. */
  discardAnnouncements(): void {
    for (const { discard } of this.waiting.values()) discard();
    this.waiting.clear();
  }
}
