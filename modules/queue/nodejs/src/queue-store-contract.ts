import {
  getRefIdentity,
  InvokeError,
  type CelDuration,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
} from "@telorun/sdk";

/** The contract generation this module reads; `abi()` of every store answers it.
 *  A change a store must honour moves it to `queue_store-2`. */
export const QUEUE_STORE_ABI = "queue_store-1";
export const ERR_QUEUE_STORE_ABI_UNSUPPORTED = "ERR_QUEUE_STORE_ABI_UNSUPPORTED";

/**
 * The queue store contract (normative: `docs/store-contract.md`).
 *
 * A store stores. Every error code, every retry and dead-letter decision, the
 * byte bound, id minting and the body encoding are the operation kinds' —
 * decided once for every backend. A method answers with an OUTCOME, never a
 * code; a failure of the storage itself is thrown as it arrives, and the
 * operation raises it as `ERR_QUEUE_UNAVAILABLE`.
 *
 * Every method takes the calling invocation's context last, so a remote call
 * can be cancelled with it. Every instant is the STORE's clock: a backend is
 * handed durations and renders "now plus this" itself.
 */
export interface QueueStore {
  /** The contract generation this store implements: `QUEUE_STORE_ABI`. */
  abi(): string;
  /** What the queue was configured with, as the operations need it. A backend
   *  computes it once at creation — `queueSettingsOf` does that for it. */
  settings(): QueueSettings;
  /** Store a batch, one outcome per item in order. An item is `stored` once it
   *  is durable; on an addressable store an id already holding a message (not
   *  expired) is `duplicate` when the digests agree and `conflict` otherwise.
   *  A base store never answers `duplicate` or `conflict`. */
  enqueue(items: readonly EnqueueRequest[], ctx?: InvokeContext): Promise<EnqueueOutcome[]>;
  /** Claim up to `limit` visible messages under a lease of `lease`, each claim
   *  counting as an attempt. May purge settled rows past retention in the same
   *  transaction, in a bounded batch. Answers no message when none is visible. */
  claim(request: ClaimRequest, ctx?: InvokeContext): Promise<ClaimOutcome>;
  /** Extend a held claim's lease to now + `lease`. `cancelled` means a cancel
   *  was requested for the message: the store has settled it `cancelled` in
   *  the same step, and the claim is over. */
  renew(claim: string, lease: CelDuration, ctx?: InvokeContext): Promise<RenewOutcome>;
  /** Settle a held claim as completed: a base store removes the message, an
   *  addressable one keeps it until `retention` has passed. */
  complete(claim: string, ctx?: InvokeContext): Promise<SettleOutcome>;
  /** Hand a held claim back, visible again after `visibleAfter`. */
  release(claim: string, release: ReleaseRequest, ctx?: InvokeContext): Promise<SettleOutcome>;
  /** Settle a held claim as dead, recording `error`. A dead message is never
   *  claimed again and is kept. */
  kill(claim: string, error: QueueError, ctx?: InvokeContext): Promise<SettleOutcome>;
  /** Counts per state and the age of the oldest pending message. */
  stats(request: StatsRequest, ctx?: InvokeContext): Promise<QueueStats>;
  /** Whether any message is pending, scheduled for later or running — a lapsed
   *  claim included — across every consumer. Always exact: a drain returns on
   *  the first `false`. Dead, completed and cancelled messages are not work. */
  hasWork(request: HasWorkRequest, ctx?: InvokeContext): Promise<boolean>;
}

/** The addressable level: an id names at most one message until `retention`
 *  has passed after it completed or was cancelled. */
export interface AddressableQueueStore extends QueueStore {
  /** The message under `id`, or absent (a settled message past retention is
   *  absent). */
  get(id: string, ctx?: InvokeContext): Promise<StoredMessageFound | StoredMessageAbsent>;
  /** A page of the messages in `state`: oldest first, or in id order when
   *  `idPrefix` is given. `after` is a tail this store returned as `next` for a
   *  request with the same `idPrefix`; one it cannot read as its own is
   *  `cursorInvalid`. */
  list(request: ListRequest, ctx?: InvokeContext): Promise<ListOutcome>;
  /** Cancel the message under `id`. */
  cancel(id: string, reason: string | null, ctx?: InvokeContext): Promise<CancelOutcome>;
  /** Make a dead message pending again, its attempts reset and its place in
   *  its group kept. */
  requeue(id: string, ctx?: InvokeContext): Promise<RequeueOutcome>;
}

export interface QueueSettings {
  /** The resolved JSON Schema every message has. */
  readonly messageType: Record<string, unknown>;
  /** The largest encoded body, in UTF-8 bytes. */
  readonly maxMessageBytes: number;
  /** The queue's durable identity, for a backend that has one: what a consumer
   *  keys state of its own by, so renaming the resource keeps it. */
  readonly name?: string;
}

/** A failure as it is recorded with a message. */
export interface QueueError {
  readonly code: string;
  readonly message: string;
  readonly data?: unknown;
}

export interface EnqueueRequest {
  readonly id: string;
  /** The body: canonical plain JSON text of the message. Opaque to the store. */
  readonly body: string;
  /** Lower-case hex SHA-256 of `body`: what "the same message" compares. */
  readonly digest: string;
  /** The envelope generation the body was written under. */
  readonly generation: number;
  /** When it first becomes visible: a duration from the store's now, or an
   *  instant. Absent: now. */
  readonly after?: CelDuration | CelTimestamp;
  /** W3C Trace Context of the enqueuing span, absent when tracing was off. */
  readonly traceparent?: string;
  readonly tracestate?: string;
}

export type EnqueueOutcome =
  | { readonly status: "stored" }
  | { readonly status: "duplicate" }
  | { readonly status: "conflict" };

export interface ClaimRequest {
  /** The most messages to claim; at least 1. */
  readonly limit: number;
  /** How long each claim holds its message before it lapses. */
  readonly lease: CelDuration;
  /** Claim only messages whose id starts with this; never empty. */
  readonly idPrefix?: string;
}

export interface HasWorkRequest {
  /** Ask only about messages whose id starts with this; never empty. */
  readonly idPrefix?: string;
}

export interface StatsRequest {
  /** Count only messages whose id starts with this; never empty. */
  readonly idPrefix?: string;
  /** Read at most this many rows per state for every figure, at least 1. A count
   *  reaching it is reported as `limit` with `exact: false`, and `oldestPendingAge`
   *  is then a lower bound (the oldest among the rows read). */
  readonly limit?: number;
}

export interface ClaimOutcome {
  readonly messages: readonly ClaimedMessage[];
}

export interface ClaimedMessage {
  readonly id: string;
  /** Opaque token naming this claim; renew / complete / release / kill take it. */
  readonly claim: string;
  readonly body: string;
  readonly generation: number;
  /** This claim's attempt number: every claim counts, the first is 1. */
  readonly attempt: number;
  readonly enqueuedAt: CelTimestamp;
  /** Whether the previous claim's lease lapsed with the message unsettled. */
  readonly lapsed: boolean;
  /** Set when a previous claim decided the message is dead and its dead-letter
   *  handler did not finish: the failure that decided it. */
  readonly dying?: QueueError;
  readonly traceparent?: string;
  readonly tracestate?: string;
}

export type RenewOutcome =
  | { readonly status: "held" }
  /** The claim is no longer this one's: its lease lapsed and another may hold
   *  the message, or it was settled. Nothing must be settled through it. */
  | { readonly status: "lost" }
  | { readonly status: "cancelled" };

export type SettleOutcome = { readonly status: "settled" } | { readonly status: "lost" };

export interface ReleaseRequest {
  /** Visible again after this, from the store's now. */
  readonly visibleAfter: CelDuration;
  /** The failure of the attempt being handed back; null records none. */
  readonly error: QueueError | null;
  /** Do not count this claim's attempt: the message was handed back unfinished
   *  at shutdown. */
  readonly giveBack: boolean;
  /** The message is dead and its dead-letter handler did not finish: the next
   *  claim carries it as `dying`. */
  readonly dying?: QueueError;
}

export interface QueueStats {
  readonly pending: number;
  readonly scheduled: number;
  readonly running: number;
  readonly dead: number;
  readonly oldestPendingAge: CelDuration | null;
  /** Whether the figures are exact: false for an estimate, or when a count
   *  reached the request's `limit` (the age is then a lower bound). */
  readonly exact: boolean;
}

export type MessageState = "scheduled" | "pending" | "running" | "completed" | "dead" | "cancelled";

export interface StoredMessage {
  readonly id: string;
  readonly state: MessageState;
  readonly attempts: number;
  readonly enqueuedAt: CelTimestamp;
  readonly visibleAt?: CelTimestamp;
  readonly settledAt?: CelTimestamp;
  readonly lastError?: QueueError;
  readonly reason?: string;
  readonly body: string;
  readonly generation: number;
}

export interface StoredMessageFound {
  readonly status: "found";
  readonly message: StoredMessage;
}

export interface StoredMessageAbsent {
  readonly status: "absent";
}

export interface ListRequest {
  readonly state: MessageState;
  readonly limit: number;
  readonly after?: string;
  /** List only messages whose id starts with this, in id order; never empty. */
  readonly idPrefix?: string;
}

export type ListOutcome =
  | {
      readonly status: "page";
      readonly messages: readonly Omit<StoredMessage, "body" | "generation" | "reason">[];
      /** The tail the next page starts after; absent on the last page. */
      readonly next?: string;
    }
  | { readonly status: "cursorInvalid" };

export type CancelOutcome =
  /** Cancelled now (it was scheduled, pending or dead). */
  | { readonly status: "cancelled" }
  /** Running: cancelled at its handler's next lease renewal. */
  | { readonly status: "requested" }
  /** Completed or already cancelled: nothing changed. */
  | { readonly status: "unchanged"; readonly state: MessageState }
  | { readonly status: "absent" };

export type RequeueOutcome =
  | { readonly status: "requeued" }
  | { readonly status: "unchanged"; readonly state: MessageState }
  | { readonly status: "absent" };

const QUEUE_METHODS = [
  "settings",
  "enqueue",
  "claim",
  "renew",
  "complete",
  "release",
  "kill",
  "stats",
  "hasWork",
] as const;
const ADDRESSABLE_METHODS = ["get", "list", "cancel", "requeue"] as const;

function hasMethods(value: unknown, methods: readonly string[]): boolean {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return methods.every((method) => typeof candidate[method] === "function");
}

/** The generation a method-complete store answers, or null when it has no
 *  `abi()` or answers no text. */
function answeredAbi(value: object): string | null {
  const abi = (value as { abi?: unknown }).abi;
  if (typeof abi !== "function") return null;
  const answer: unknown = abi.call(value);
  return typeof answer === "string" ? answer : null;
}

/** A store is recognised by its methods and the contract generation it answers —
 *  never by its class or by having imported this file, since a backend may live
 *  in another repository. */
export function isQueueStore(value: unknown): value is QueueStore {
  return hasMethods(value, QUEUE_METHODS) && answeredAbi(value as object) === QUEUE_STORE_ABI;
}

export function isAddressableQueueStore(value: unknown): value is AddressableQueueStore {
  return isQueueStore(value) && hasMethods(value, ADDRESSABLE_METHODS);
}

export type QueueStoreLevel = "Queue.Queue" | "Queue.AddressableQueue";

/**
 * The one reader of a queue store at a reference slot. A value lacking a method
 * of `level` is the reference's refusal; a method-complete store answering
 * another contract generation, or none, is `ERR_QUEUE_STORE_ABI_UNSUPPORTED`.
 */
export function resolveQueueStore(
  ctx: Pick<ResourceContext, "resolveRef">,
  value: unknown,
  describe: () => string,
  level: "Queue.AddressableQueue",
): AddressableQueueStore;
export function resolveQueueStore(
  ctx: Pick<ResourceContext, "resolveRef">,
  value: unknown,
  describe: () => string,
  level: "Queue.Queue",
): QueueStore;
export function resolveQueueStore(
  ctx: Pick<ResourceContext, "resolveRef">,
  value: unknown,
  describe: () => string,
  level: QueueStoreLevel,
): QueueStore {
  const methods = level === "Queue.Queue" ? QUEUE_METHODS : [...QUEUE_METHODS, ...ADDRESSABLE_METHODS];
  const store = ctx.resolveRef(
    value,
    (candidate: unknown): candidate is object => hasMethods(candidate, methods),
    describe,
    level,
  );
  const abi = answeredAbi(store);
  if (abi === QUEUE_STORE_ABI) return store as QueueStore;
  const identity = getRefIdentity(store);
  const named = identity ? `${identity.kind} "${identity.name}"` : "the referenced resource";
  throw new InvokeError(
    ERR_QUEUE_STORE_ABI_UNSUPPORTED,
    `${describe()}: the queue's storage, ${named}, answers the store contract ` +
      `${abi === null ? "of no generation (it has no abi())" : `'${abi}'`}, and this queue module reads only ` +
      `'${QUEUE_STORE_ABI}'. A store of '${QUEUE_STORE_ABI}' honours every member the operations send — ` +
      `the "Id prefixes" and "stats" sections of the queue module's docs/store-contract.md above all; ` +
      `use a backend version answering '${QUEUE_STORE_ABI}'.`,
    { abi, supported: [QUEUE_STORE_ABI] },
  );
}
