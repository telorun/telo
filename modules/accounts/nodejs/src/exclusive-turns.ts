import { KeyedClaim, newHolderToken, type KvStore } from "@telorun/kv-store";
import { InvokeError, type InvokeContext, type ResourceContext } from "@telorun/sdk";

const CLAIM_MS = 30_000;
const RECHECK_MS = 100;
const GIVE_UP_MS = 60_000;

/**
 * Work only one caller does at a time, across every replica sharing a store. The
 * claim lapses on its own, so a process killed while holding it blocks nobody
 * for longer than that.
 */
export class ExclusiveTurns {
  private readonly claims: KeyedClaim;

  constructor(
    store: KvStore,
    private readonly realm: string,
    private readonly describe: string,
    private readonly ctx: ResourceContext,
    now: () => number,
  ) {
    this.claims = new KeyedClaim(store, now);
  }

  /**
   * Waits for the turn at `of` and runs `work` in it. `stillOurs` renews the claim
   * and answers false once it has lapsed, when `work` must write nothing more.
   */
  async take<T>(of: string, work: (stillOurs: () => Promise<boolean>) => Promise<T>, invokeCtx?: InvokeContext): Promise<T> {
    const key = `${this.realm}/${of}`;
    const holder = newHolderToken();
    const deadline = this.ctx.clock.monotonicNow() + GIVE_UP_MS;
    let claim = await this.claims.claim(key, holder, CLAIM_MS);
    while (claim.state !== "new") {
      if (this.ctx.clock.monotonicNow() >= deadline) {
        throw new InvokeError(
          "ERR_ONE_TIME_CONTENDED",
          `${this.describe}: another call held the same turn for ${GIVE_UP_MS / 1000} seconds. Repeat the call.`,
        );
      }
      await this.pause(RECHECK_MS, invokeCtx);
      claim = await this.claims.claim(key, holder, CLAIM_MS);
    }
    const token = claim.token!;
    try {
      return await work(async () => (await this.claims.renew(key, token, CLAIM_MS)) !== null);
    } finally {
      // A failed release never replaces the outcome: the claim lapses on its own.
      await this.claims.release(key, token).catch((error: unknown) => {
        this.ctx.log.warn(
          "A claim on a realm's store was not released; it lapses on its own.",
          { "accounts.realm": this.realm },
          { context: invokeCtx, error },
        );
      });
    }
  }

  private pause(ms: number, invokeCtx?: InvokeContext): Promise<void> {
    const cancellation = invokeCtx?.cancellation;
    return new Promise((resolve, reject) => {
      let unsubscribe = () => {};
      const disarm = this.ctx.clock.schedule(ms, () => {
        unsubscribe();
        resolve();
      });
      if (!cancellation) return;
      unsubscribe = cancellation.onCancelled(() => {
        disarm();
        try {
          cancellation.throwIfCancelled();
        } catch (err) {
          reject(err);
        }
      });
    });
  }
}
