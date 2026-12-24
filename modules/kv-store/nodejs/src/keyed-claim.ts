import { randomUUID } from "node:crypto";
import type { KvStore } from "./store-contract.js";

/** `new` — this caller now owns the key. `held` — someone else owns it (their
 *  name is in `holder`). `settled` — terminal, `value` is the retained result. */
export type ClaimState = "new" | "held" | "settled";

export interface ClaimResult {
  state: ClaimState;
  /** Who owns the key on `held`; absent otherwise. */
  holder?: string;
  /** The retained value on `settled`; absent otherwise. */
  value?: unknown;
  /** Names the claim this call took, on `new` alone. `renew`, `settle` and
   *  `release` present it, so they act on that claim and no other. */
  token?: string;
}

/** What a key holds: a claim by one owner, optionally carrying a terminal value.
 *  Stored as ONE record so a claim is a single conditional write — splitting the
 *  owner and the value across keys would reopen a window between writing them. */
interface Envelope {
  holder: string;
  /** Minted per claim, unlike `holder`, which a caller may choose and reuse.
   *  Absent from a record an older version wrote, which then matches no claim. */
  token?: string;
  settled: boolean;
  value?: unknown;
}

function asEnvelope(value: unknown): Envelope | null {
  const candidate = value as Envelope | null;
  return candidate && typeof candidate.holder === "string" ? candidate : null;
}

/** Rounds in a row a store may refuse a create and read the key as absent. */
const VANISHED_LIMIT = 5;

/** How a claim's work ended, kept while the store has not confirmed it. */
type Ending =
  | { as: "released" }
  | { as: "settled"; holder: string; value: unknown; ttlMs: number };

interface OwnClaim {
  /** When the record lapses in the store, at the latest. */
  lapsesAt: number;
  /** Set once its work is over and the store failed to record it. */
  ending?: Ending;
}

/**
 * The claim protocol — `claim` → (`renew`…) → `settle` | `release` — over any
 * `KvStore`.
 *
 * It lives here, once, rather than in each backend, so the ownership guard that
 * keeps a second holder out is written once.
 *
 * Every mutating step acts only while the record carries the caller's `token`, so
 * a holder whose claim lapsed cannot touch a record its successor has since
 * written. That guard is what makes TTL-based expiry safe rather than a race.
 *
 * Keep ONE instance per resource: it remembers the claims whose work ended
 * without the store confirming it, and the next `claim` on such a key finishes
 * that first instead of reporting a dead claim as `held`. No other instance knows
 * them, so for it they are held until they lapse.
 */
export class KeyedClaim {
  /** By token, in the order they were last written, so the first to lapse lead. */
  private readonly own = new Map<string, OwnClaim>();

  /** `now` is the caller's clock in epoch milliseconds — the kernel's. */
  constructor(
    private readonly store: KvStore,
    private readonly now: () => number,
  ) {}

  /** Take the key if it is free. One conditional write — no read-then-write gap
   *  for a second caller to slip through. */
  async claim(key: string, holder: string, claimTtlMs: number): Promise<ClaimResult> {
    this.forgetLapsed();
    const token = randomUUID();
    let vanished = 0;
    for (;;) {
      if (await this.take(key, holder, token, claimTtlMs)) return { state: "new", token };

      const current = await this.store.get(key).catch((error: unknown) => {
        // The refused write may have been our own, and nothing will run under it.
        this.remember(token, claimTtlMs, { as: "released" });
        throw error;
      });
      // Freed or lapsed since the write: the key is free again.
      if (!current) {
        if (++vanished >= VANISHED_LIMIT) {
          throw new Error(
            `The store refused to create "${key}" ${vanished} times in a row yet reads it as absent, ` +
              `so the key can be neither claimed nor read as taken.`,
          );
        }
        continue;
      }
      vanished = 0;
      const envelope = asEnvelope(current.value);
      if (!envelope) return { state: "held" };
      // Our own write, which the store applied and then reported as refused (a client
      // re-sending a command after a dropped connection does this).
      if (!envelope.settled && envelope.token === token) {
        this.remember(token, claimTtlMs);
        return { state: "new", token };
      }
      if (envelope.settled) {
        if (envelope.token) this.own.delete(envelope.token);
        return { state: "settled", value: envelope.value };
      }
      const ending = this.endingOf(envelope.token);
      if (!ending) return { state: "held", holder: envelope.holder };
      await this.finish(key, envelope.token!, ending);
    }
  }

  /** Extend a claim this caller took, by rewriting the same record at a new TTL.
   *  `null` when the key no longer holds that claim. */
  async renew(key: string, token: string, claimTtlMs: number): Promise<ClaimResult | null> {
    try {
      const written = await this.writeOwned(key, token, (version, envelope) =>
        this.store.compareAndSet(key, version, envelope, claimTtlMs),
      );
      if (!written) return null;
      this.remember(token, claimTtlMs);
      return { state: "held", holder: written.holder };
    } catch (error) {
      // It may have been stored all the same.
      if (this.own.has(token)) this.remember(token, claimTtlMs);
      throw error;
    }
  }

  /** Turn a claim this caller took into a terminal record retained for `ttlMs`.
   *  `null` when the key no longer holds that claim. When the store fails, the
   *  value is kept and the next `claim` on the key through this instance records
   *  it. */
  async settle(
    key: string,
    token: string,
    holder: string,
    value: unknown,
    ttlMs: number,
  ): Promise<ClaimResult | null> {
    const settled = await this.end(token, { as: "settled", holder, value, ttlMs }, () =>
      // A write the store applied and reported as refused leaves the record settled by us.
      this.writeOwned(key, token, (version) =>
        this.store.compareAndSet(key, version, { holder, token, settled: true, value }, ttlMs),
      ).then((written) => written ?? this.settledBy(key, token)),
    );
    return settled ? { state: "settled", value } : null;
  }

  /** Drop a claim this caller took, freeing the key immediately for a retry.
   *  `false` when the key no longer holds that claim. When the store fails, the
   *  next `claim` on the key through this instance frees it. */
  async release(key: string, token: string): Promise<boolean> {
    return this.end(token, { as: "released" }, () =>
      this.writeOwned(key, token, (version) => this.store.compareAndDelete(key, version)),
    );
  }

  /** Current state without claiming. Advisory: acting on it is a race, so branch
   *  on `claim`'s return instead. */
  async read(key: string): Promise<ClaimResult> {
    const current = await this.store.get(key);
    const envelope = current && asEnvelope(current.value);
    if (!envelope) return { state: "new" };
    return envelope.settled
      ? { state: "settled", value: envelope.value }
      : { state: "held", holder: envelope.holder };
  }

  private async take(key: string, holder: string, token: string, claimTtlMs: number): Promise<boolean> {
    try {
      const taken = await this.store.putIfAbsent(key, { holder, token, settled: false }, claimTtlMs);
      if (!taken) return false;
      this.remember(token, claimTtlMs);
      return true;
    } catch (error) {
      // It may have been stored all the same, and nothing will run under it.
      this.remember(token, claimTtlMs, { as: "released" });
      throw error;
    }
  }

  private async settledBy(key: string, token: string): Promise<Envelope | null> {
    const current = await this.store.get(key);
    const envelope = current && asEnvelope(current.value);
    return envelope && envelope.settled && envelope.token === token ? envelope : null;
  }

  /** Write at the record's current revision while it still carries `token` and is
   *  not settled; answers what it carried, or null when the claim is gone. The
   *  claim's own renewal may move the revision between the read and the write, and
   *  the write is then repeated. */
  private async writeOwned(
    key: string,
    token: string,
    write: (version: string, envelope: Envelope) => Promise<unknown>,
  ): Promise<Envelope | null> {
    let refused: string | undefined;
    for (;;) {
      const current = await this.store.get(key);
      const envelope = current && asEnvelope(current.value);
      if (!current || !envelope || envelope.token !== token || envelope.settled) return null;
      if (current.version === refused) {
        throw new Error(
          `The store refused a conditional write on "${key}" at the revision it reports as ` +
            `current, so the claim on it can be neither renewed nor ended.`,
        );
      }
      if (await write(current.version, envelope)) return envelope;
      refused = current.version;
    }
  }

  /** End a claim: forgotten once the store confirms it or no longer holds it, and
   *  kept with its `ending` when the store fails. */
  private async end(token: string, ending: Ending, write: () => Promise<Envelope | null>): Promise<boolean> {
    try {
      const ended = await write();
      this.own.delete(token);
      return ended !== null;
    } catch (error) {
      const own = this.own.get(token);
      if (own) own.ending = ending;
      throw error;
    }
  }

  /** Repeat what the store failed to confirm. */
  private async finish(key: string, token: string, ending: Ending): Promise<void> {
    if (ending.as === "released") await this.release(key, token);
    else await this.settle(key, token, ending.holder, ending.value, ending.ttlMs);
  }

  private remember(token: string, ttlMs: number, ending = this.own.get(token)?.ending): void {
    this.own.delete(token);
    this.own.set(token, { lapsesAt: this.now() + ttlMs, ending });
  }

  private endingOf(token: string | undefined): Ending | undefined {
    const own = token === undefined ? undefined : this.own.get(token);
    return own && own.lapsesAt > this.now() ? own.ending : undefined;
  }

  private forgetLapsed(): void {
    const now = this.now();
    for (const [token, { lapsesAt }] of this.own) {
      if (lapsesAt > now) return;
      this.own.delete(token);
    }
  }
}

/** A fresh name for a holder that has none of its own: what a losing caller is
 *  told. It guards nothing — the token a claim answers does. */
export function newHolderToken(): string {
  return randomUUID();
}
