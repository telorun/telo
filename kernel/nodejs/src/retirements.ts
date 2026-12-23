import type { ResourceInstance, ResourceManifest } from "@telorun/sdk";
import { idle } from "./in-flight.js";

/** An instance another has taken the place of, or whose declaration is gone. */
export interface Retiring {
  readonly resource: ResourceManifest;
  readonly instance: ResourceInstance;
  /** The instances it holds. */
  readonly holds: ReadonlySet<ResourceInstance>;
  /** Those among them it does more with than dispatch. */
  readonly bound: ReadonlySet<ResourceInstance>;
}

interface Pending {
  readonly retiring: Retiring;
  readonly done: Promise<void>;
  /** Unwind it now, whatever it is serving. */
  readonly hurry: () => void;
}

/**
 * The instances a reconcile took out of service and has not unwound: each
 * finishes the dispatches it was serving first, and goes after everything
 * retired that holds it. Nobody waits for one but the kernel's own teardown and
 * a restart of something it is bound to.
 */
export class Retirements {
  private readonly pending = new Map<ResourceInstance, Pending>();

  /**
   * Retire `leaving`, a holder before what it holds. `settled` resolves once
   * the scope runs one opened have ended; `unwind` undoes it and never rejects.
   */
  retire(
    leaving: readonly Retiring[],
    settled: (instance: ResourceInstance) => Promise<void>,
    unwind: (retiring: Retiring) => Promise<void>,
  ): void {
    for (const retiring of leaving) {
      const { instance } = retiring;
      const holders = [...this.pending.values()].filter((each) => each.retiring.holds.has(instance)).map((each) => each.done);
      let hurry!: () => void;
      const hurried = new Promise<void>((resolve) => {
        hurry = resolve;
      });
      const done = (async () => {
        await Promise.all(holders);
        await Promise.race([idle(instance).then(() => settled(instance)), hurried]);
        await unwind(retiring);
        this.pending.delete(instance);
      })();
      this.pending.set(instance, { retiring, done, hurry });
    }
  }

  /** Unwind now what is bound to one of `instances`, which are about to go, with
   *  every retired holder of it, which goes first; everything still retiring
   *  without them. */
  async finish(instances?: ReadonlySet<ResourceInstance>): Promise<void> {
    const going = new Set(instances);
    const finishing = new Map<ResourceInstance, Pending>();
    for (let size = -1; size !== finishing.size; ) {
      size = finishing.size;
      for (const each of this.pending.values()) {
        const { instance, bound, holds } = each.retiring;
        if (instances && ![...bound].some((held) => going.has(held)) && ![...holds].some((held) => finishing.has(held))) continue;
        finishing.set(instance, each);
        going.add(instance);
      }
    }
    for (const { hurry } of finishing.values()) hurry();
    await Promise.all([...finishing.values()].map(({ done }) => done));
  }
}
