/**
 * Registering modules with one hub. The one layer that retries a request to it:
 * the status is read before anything is registered, a rate limit and a refused
 * key are the hub's rather than a module's, a hub that does not answer is left
 * at once, and a registration nothing has settled is never taken as not sent.
 */
import { networkCauseCode } from "@telorun/sdk";
import { HubClient, type HubRegistrationStatus } from "./hub-client.js";
import { HubRequestFailure } from "./hub-request-failure.js";
import type {
  RegistrationError,
  RegistrationIndexing,
  RegistrationResult,
} from "./registration.js";
import type { RegistrationTiming } from "./registration-timing.js";

const BACKOFF_MS = 1_000;
const FIRST_POLL_MS = 2_000;
const LONGEST_POLL_MS = 15_000;

export interface RegistrarPolicy {
  /** Statuses are read; nothing is registered. */
  readonly dryRun: boolean;
  /** Attempts per request. */
  readonly attempts: number;
  readonly statusTimeoutMs: number;
  readonly registerTimeoutMs: number;
  /** How long the attempts of one request may take together. */
  readonly requestWindowMs: number;
  /** Whether a rate limit ending before the deadline is waited out. */
  readonly waitForRateLimit: boolean;
  /** Whether a rate-limited registration uses up one of the `attempts`. */
  readonly rateLimitIsAttempt: boolean;
}

export interface RegistrarOptions {
  readonly address: string;
  readonly key: string | null;
  readonly policy: RegistrarPolicy;
  readonly timing: RegistrationTiming;
  /** The invocation's cancellation. */
  readonly signal: AbortSignal;
  readonly fetch?: typeof fetch;
}

/** Whether a module the hub does not know has a release to register. */
export type PublicationCheck = () => Promise<RegistrationResult | null>;

/** A request whose attempts ran out. */
class AttemptsExhausted extends Error {
  constructor(readonly failure: HubRequestFailure, attempts: number) {
    const code = networkCauseCode(failure.cause);
    super(
      attempts === 0
        ? failure.message
        : failure.failure === "unreachable"
        ? `no answer after ${counted(attempts)}${code ? ` (${code})` : ""}`
        : `${failure.message}, after ${counted(attempts)}`,
    );
  }
}

/** A rate limit that is not waited out; `attempts` when it used up the last of them. */
class HubRateLimited extends Error {
  constructor(readonly failure: HubRequestFailure, attempts?: number) {
    super(attempts === undefined ? failure.message : `${failure.message}, after ${counted(attempts)}`);
  }
}

const counted = (attempts: number): string => `${attempts} attempt${attempts === 1 ? "" : "s"}`;

/** What is known of the registrations sent for one module. */
interface Sending {
  /** A `POST /register` went out, and neither its answer nor the status has said what became of it. */
  unsettled: boolean;
}

const indexingOf = (status: HubRegistrationStatus): RegistrationIndexing => ({
  status: status.status,
  latestVersion: status.latestVersion,
  error: status.error,
});

const failed = (error: RegistrationError, indexing: RegistrationIndexing | null = null): RegistrationResult => ({
  outcome: "failed",
  indexing,
  error,
});

const notAttempted = (error: RegistrationError | null): RegistrationResult => ({
  outcome: "not-attempted",
  indexing: null,
  error,
});

/** A registration that was sent and that nothing settled before it was given up on. */
const outcomeUnknown = (why: string): RegistrationResult =>
  failed({ code: "hub_unavailable", message: `${why}; whether it was registered is unknown`, temporary: true });

export class HubRegistrar {
  /** The wait the hub last asked for, in seconds. */
  retryAfter: number | null = null;
  private readonly client: HubClient;
  /** Set once the hub's work has ended; every request under way is then aborted. */
  private ended: RegistrationError | null = null;
  private readonly leave = new AbortController();
  private readonly signal: AbortSignal;
  /** A rate limit being waited out: nothing is asked of the hub before this. */
  private limitedUntil = 0;
  /** A registration's rate limit that is not waited out: nothing more is registered. */
  private limit: RegistrationError | null = null;

  constructor(private readonly options: RegistrarOptions) {
    this.client = new HubClient(options.address, {
      deadline: (ms) => options.timing.deadline(ms),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    this.signal = AbortSignal.any([options.signal, this.leave.signal]);
  }

  /** Registers `ref` unless the hub knows it. `deadline` is on the timing's clock. */
  async register(ref: string, deadline: number, unpublished: PublicationCheck): Promise<RegistrationResult> {
    if (this.options.signal.aborted) return notAttempted(null);
    if (this.ended) return notAttempted(this.ended);
    const sending: Sending = { unsettled: false };
    try {
      const status = await this.readStatus(ref, deadline);
      if (status.status !== "unknown") {
        return { outcome: "already-registered", indexing: indexingOf(status), error: null };
      }
      const leftOut = await unpublished();
      if (leftOut) return leftOut;
      // Another module may have ended the hub's work meanwhile.
      this.signal.throwIfAborted();
      if (this.options.policy.dryRun) return { outcome: "would-register", indexing: null, error: null };
      return await this.send(ref, deadline, sending);
    } catch (error) {
      return this.settle(error, sending);
    }
  }

  /**
   * Polls each ref until the hub has indexed it or failed to, and answers what
   * became of each. At the deadline, or once a registration's rate limit has
   * ended the wait, one still pending is `indexing_timeout`; once the hub's work
   * has ended, it carries what ended it.
   */
  async awaitIndexing(
    pending: ReadonlyMap<string, RegistrationResult>,
    deadline: number,
    concurrency: number,
  ): Promise<Map<string, RegistrationResult>> {
    const results = new Map(pending);
    let waiting: string[] = [];
    const judge = (ref: string, result: RegistrationResult): void => {
      const status = result.indexing?.status;
      if (status === "ready") return;
      if (status === "failed") {
        results.set(
          ref,
          failed(
            {
              code: "indexing_failed",
              message: `the hub failed to index it${result.indexing?.error ? `: ${result.indexing.error}` : ""}`,
              temporary: false,
            },
            result.indexing,
          ),
        );
        return;
      }
      waiting.push(ref);
    };
    for (const [ref, result] of pending) judge(ref, result);

    for (let poll = FIRST_POLL_MS; waiting.length > 0; poll = Math.min(poll * 1.5, LONGEST_POLL_MS)) {
      if (this.ended || this.limit || this.options.signal.aborted) break;
      if (this.options.timing.now() + poll >= deadline) break;
      try {
        await this.options.timing.sleep(poll, this.signal);
      } catch (error) {
        if (!this.signal.aborted) throw error;
        break;
      }
      const round = waiting;
      waiting = [];
      await eachAtMost(concurrency, round, async (ref) => {
        const before = results.get(ref)!;
        try {
          const status = await this.readStatus(ref, deadline);
          const next = { ...before, indexing: indexingOf(status) };
          results.set(ref, next);
          judge(ref, next);
        } catch (error) {
          if (this.options.signal.aborted) return;
          // A request cut short by the deadline says nothing about the hub.
          if (this.options.timing.now() >= deadline) waiting.push(ref);
          else results.set(ref, failed(this.ended ?? this.settle(error).error!, before.indexing));
        }
      });
    }

    // A cancelled wait leaves each registration as it stands.
    if (this.options.signal.aborted) return results;
    for (const ref of waiting) {
      results.set(
        ref,
        failed(
          this.ended ?? { code: "indexing_timeout", message: "the hub had not indexed it when the wait ended", temporary: true },
          results.get(ref)!.indexing,
        ),
      );
    }
    return results;
  }

  private readStatus(ref: string, deadline: number): Promise<HubRegistrationStatus> {
    return this.attempting(
      this.options.policy.statusTimeoutMs,
      deadline,
      (timeoutMs) => this.askStatus(ref, timeoutMs()),
      // The status route itself is limited: nothing more can be asked.
      (limit) => this.end(limit),
    ).catch((error: unknown) => {
      // The status is the hub's own to answer: without it, no module can be handled.
      const unusable =
        error instanceof AttemptsExhausted || (error instanceof HubRequestFailure && error.failure === "unexpected");
      if (unusable && this.options.timing.now() < deadline) {
        this.end(this.errorOf(error));
      }
      throw error;
    });
  }

  private askStatus(ref: string, timeoutMs: number): Promise<HubRegistrationStatus> {
    return this.client.registrationStatus(ref, { signal: this.signal, timeoutMs, ...this.redaction() });
  }

  /**
   * One registration. Each attempt first asks the status while an earlier
   * `POST` is unsettled, since its answer may be all that was lost.
   */
  private send(ref: string, deadline: number, sending: Sending): Promise<RegistrationResult> {
    const { policy, key } = this.options;
    let asking = false;
    return this.attempting(
      policy.registerTimeoutMs,
      deadline,
      async (timeoutMs): Promise<RegistrationResult> => {
        asking = sending.unsettled;
        if (asking) {
          const status = await this.askStatus(ref, Math.min(policy.statusTimeoutMs, timeoutMs()));
          if (status.status !== "unknown") {
            return { outcome: "registered", indexing: indexingOf(status), error: null };
          }
          asking = false;
        }
        // Another module may have ended the hub's work, or its registrations, meanwhile.
        this.signal.throwIfAborted();
        if (this.limit) {
          return sending.unsettled ? outcomeUnknown(this.limit.message) : notAttempted(this.limit);
        }
        const before = sending.unsettled;
        sending.unsettled = true;
        try {
          // One under way is left to finish when the hub's work ends: only the invocation cancels it.
          const registration = await this.client.register(ref, {
            signal: this.options.signal,
            timeoutMs: timeoutMs(),
            ...(key === null ? {} : { key }),
          });
          sending.unsettled = false;
          return {
            outcome: "registered",
            indexing: { status: registration.status, latestVersion: null, error: null },
            error: null,
          };
        } catch (error) {
          if (error instanceof HubRequestFailure) {
            // A 429, and a request that never left, say nothing of an earlier one; a 5xx or
            // silence settles nothing; any other answer says it was not registered.
            const saysNothing = error.status === 429 || (error.status === undefined && !error.temporary);
            sending.unsettled = saysNothing ? before : error.temporary;
          }
          throw error;
        }
      },
      (limit) => {
        if (asking) this.end(limit);
        else this.limit = limit;
      },
    );
  }

  /** The jittered wait after the `count`th failure in a row. */
  private backoff(count: number): number {
    return BACKOFF_MS * 2 ** (count - 1) * (0.75 + this.options.timing.random() / 2);
  }

  private redaction(): { redact?: string } {
    return this.options.key === null ? {} : { redact: this.options.key };
  }

  /**
   * Runs `attempt` until it answers. A failure that may pass is retried with
   * backoff; a rate limit is waited out, or reported to `limited` and ends the
   * attempts. `attempt` asks for each request's timeout as it sends it: what is
   * left shrinks as it runs.
   */
  private async attempting<T>(
    limitMs: number,
    deadline: number,
    attempt: (timeoutMs: () => number) => Promise<T>,
    limited: (error: RegistrationError) => void,
  ): Promise<T> {
    const { timing, policy } = this.options;
    const windowEnd = (): number => Math.min(deadline, timing.now() + policy.requestWindowMs);
    let end = windowEnd();
    let used = 0;
    let limits = 0;
    let last: HubRequestFailure | undefined;
    for (;;) {
      // Read again after each sleep: another module's answer may have extended the limit.
      for (let wait: number; (wait = this.limitedUntil - timing.now()) > 0; ) {
        await timing.sleep(wait, this.signal);
        // A wait the hub asked for is no part of the attempts' time.
        end = windowEnd();
      }
      const left = end - timing.now();
      if (left <= 0) {
        if (last) throw new AttemptsExhausted(last, used);
        throw new AttemptsExhausted(
          new HubRequestFailure("unreachable", `no time was left to ask ${this.options.address}`, { temporary: true }),
          0,
        );
      }
      try {
        return await attempt(() => Math.max(1, Math.ceil(Math.min(limitMs, end - timing.now()))));
      } catch (error) {
        if (!(error instanceof HubRequestFailure) || !error.temporary) throw error;
        last = error;
        if (error.status === 429) {
          limits++;
          if (policy.rateLimitIsAttempt) used++;
          const exhausted = used >= policy.attempts;
          const until = this.waitsUntil(error, limits, exhausted, deadline);
          if (until === undefined) {
            limited({ code: "rate_limited", message: error.message, temporary: true });
            throw new HubRateLimited(error, exhausted ? used : undefined);
          }
          this.limitedUntil = Math.max(this.limitedUntil, until);
        } else {
          limits = 0;
          used++;
          const delay = this.backoff(used);
          if (used >= policy.attempts || timing.now() + delay >= end) throw new AttemptsExhausted(error, used);
          await timing.sleep(delay, this.signal);
        }
      }
    }
  }

  /** When a rate-limited request may be made again; `undefined` when it is not waited out. */
  private waitsUntil(
    failure: HubRequestFailure,
    limits: number,
    exhausted: boolean,
    deadline: number,
  ): number | undefined {
    const { timing, policy } = this.options;
    // A hub saying 0, or less, is still waited on.
    const seconds = failure.retryAfterSeconds === undefined ? undefined : Math.max(1, failure.retryAfterSeconds);
    this.retryAfter = seconds ?? this.retryAfter;
    const until = timing.now() + Math.max((seconds ?? 1) * 1000, this.backoff(limits));
    return !policy.waitForRateLimit || exhausted || until >= deadline ? undefined : until;
  }

  private end(error: RegistrationError): void {
    if (this.ended) return;
    this.ended = error;
    this.leave.abort();
  }

  private errorOf(error: AttemptsExhausted | HubRateLimited | HubRequestFailure): RegistrationError {
    if (error instanceof HubRateLimited) {
      return { code: "rate_limited", message: error.message, temporary: true };
    }
    if (error instanceof AttemptsExhausted) {
      return { code: "hub_unavailable", message: error.message, temporary: true };
    }
    // Only a lost or busy hub is worth another try; a TLS or egress refusal is not.
    if (error.failure === "unreachable" || error.failure === "temporary") {
      return {
        code: error.temporary ? "hub_unavailable" : "hub_answer_unexpected",
        message: error.message,
        temporary: error.temporary,
      };
    }
    const code =
      error.refused === "key" ? "api_key_refused" : error.refused === "ref" ? "module_rejected" : "hub_answer_unexpected";
    return { code, message: error.message, temporary: false };
  }

  /** What a request's failure means for the module it was about, ending the hub's work where it must. */
  private settle(error: unknown, sending?: Sending): RegistrationResult {
    const cancelled = this.options.signal.aborted;
    const answered =
      error instanceof HubRequestFailure || error instanceof AttemptsExhausted || error instanceof HubRateLimited;
    // What was sent and not settled is never "not attempted".
    if (cancelled || !answered) {
      // Anything else here is the abort of a hub whose work another module ended.
      if (!cancelled && !this.ended) throw error;
      if (sending?.unsettled) {
        const why = cancelled ? "cancelled" : "the hub's work ended";
        return outcomeUnknown(`${why} with a registration under way at ${this.options.address}`);
      }
      return notAttempted(cancelled ? null : this.ended);
    }
    const failure = this.errorOf(error);
    const request = error instanceof HubRequestFailure ? error : error.failure;
    if (request.failure === "unreachable" || request.refused === "key") this.end(failure);
    if (sending?.unsettled) return outcomeUnknown(failure.message);
    return error instanceof HubRateLimited ? notAttempted(failure) : failed(failure);
  }
}

/** Runs `work` over every item, at most `limit` at a time. */
export async function eachAtMost<T>(limit: number, items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await work(items[next++]!);
    }),
  );
}
