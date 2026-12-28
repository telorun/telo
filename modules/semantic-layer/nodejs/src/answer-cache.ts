import { decodeTypedFrame, encodeTypedFrame, TYPED_FRAME_GENERATION, type CancellationToken, type Clock, type Logger } from "@telorun/sdk";
import type { CacheStore } from "@telorun/cache";
import { createHash } from "node:crypto";
import type { DatasetRow, DatasetSettings } from "./dataset-contract.js";
import { answerWithin, STORE_WAIT_MS } from "./store-wait.js";

/** Raised when a rule about buckets or order changes, so that no answer cut by the old one is served. */
const GENERATION = 1;

/** The rows of an answer as they were worked out, times still in milliseconds. */
export interface CachedAnswer {
  rows: DatasetRow[];
  previous?: (DatasetRow | null)[];
  /** The period asked for along each time asked for, null at an open end. */
  domains: Record<string, { min: number | null; max: number | null }>;
}

/**
 * The answers of one dataset, each under the digest of everything that decides it. The key holds
 * no filter as text, which may be personal, and a value is frame text, which tells an int64 from
 * a number in every store.
 */
export class AnswerCache {
  readonly #store: CacheStore;
  readonly #key: string;
  #silent = false;

  constructor(
    private readonly cache: NonNullable<DatasetSettings["cache"]>,
    asked: Record<string, unknown>,
    private readonly clock: Clock,
    private readonly log: Logger,
  ) {
    this.#store = cache.store as CacheStore;
    const digested = encodeTypedFrame({ generation: GENERATION, frame: TYPED_FRAME_GENERATION, dataset: cache.identity, ...asked });
    this.#key = `semantic-layer:${createHash("sha256").update(digested).digest("base64url")}`;
  }

  /**
   * The answer kept, if any. A store that fails, or is silent for a tenth of the question's time,
   * costs a read of the dataset, never the question.
   */
  async get(durationMs: number, cancellation?: CancellationToken): Promise<CachedAnswer | undefined> {
    try {
      const found = await answerWithin(() => this.#store.get(this.#key), Math.min(durationMs / 10, STORE_WAIT_MS), this.clock, cancellation);
      if (!found) {
        this.#silent = true;
        this.log.warn("The cache store does not answer; the dataset is asked instead");
        return undefined;
      }
      const { state, value } = found.value;
      return state === "fresh" && typeof value === "string" ? (decodeTypedFrame(value) as CachedAnswer) : undefined;
    } catch (error) {
      cancellation?.throwIfCancelled();
      this.log.warn("The kept answers cannot be read; the dataset is asked instead", {}, { error });
      return undefined;
    }
  }

  /** Hands an answer to the store, which is not waited for. One that did not answer is given none. */
  set(answer: CachedAnswer): void {
    if (!this.#silent) this.cache.keep(this.#key, encodeTypedFrame(answer));
  }
}
