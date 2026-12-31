/**
 * How a request to a hub can fail, classified once for every command.
 */

/**
 * - `unreachable`: no answer — a connection failure or a timeout.
 * - `temporary`: the hub answered 429 or 5xx.
 * - `refused`: the hub refused the key, or the ref it was asked to register.
 * - `unexpected`: an answer that is not a hub's.
 */
export type HubFailureKind = "unreachable" | "temporary" | "refused" | "unexpected";

export interface HubFailureDetail {
  /** Whether trying again later may succeed. */
  readonly temporary: boolean;
  readonly status?: number;
  /** A 429's wait, when the hub said one. */
  readonly retryAfterSeconds?: number;
  /** What a `refused` answer refused. */
  readonly refused?: "key" | "ref";
  readonly cause?: unknown;
}

export class HubRequestFailure extends Error {
  readonly temporary: boolean;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  readonly refused?: "key" | "ref";

  constructor(
    readonly failure: HubFailureKind,
    message: string,
    detail: HubFailureDetail,
  ) {
    super(message, detail.cause === undefined ? undefined : { cause: detail.cause });
    this.name = "HubRequestFailure";
    this.temporary = detail.temporary;
    if (detail.status !== undefined) this.status = detail.status;
    if (detail.retryAfterSeconds !== undefined) this.retryAfterSeconds = detail.retryAfterSeconds;
    if (detail.refused !== undefined) this.refused = detail.refused;
  }
}
