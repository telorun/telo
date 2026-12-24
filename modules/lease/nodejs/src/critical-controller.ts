import {
  type CancellationSource,
  type ControllerContext,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
  SEVERITY,
  isCancellationError,
  durationMs,
  resolveInvocableDispatcher,
  timestampMillis,
} from "@telorun/sdk";
import type { KvStore } from "@telorun/kv-store";
import { randomUUID } from "node:crypto";
import { Mutex } from "./mutex.js";

function isKvStore(value: unknown): value is KvStore {
  const candidate = value as KvStore | undefined;
  return (
    !!candidate &&
    typeof candidate.get === "function" &&
    typeof candidate.putIfAbsent === "function" &&
    typeof candidate.compareAndSet === "function" &&
    typeof candidate.compareAndDelete === "function"
  );
}

interface CriticalResource {
  metadata: { name: string; module?: string };
  store?: unknown;
  ttl: unknown;
  detach?: boolean;
  invoke?: unknown;
}

interface CriticalInputs {
  op?: "run" | "cancel";
  key: string;
  holder?: string;
  inputs?: Record<string, unknown>;
}

interface CriticalResult {
  acquired: boolean;
  holder?: unknown;
  result?: unknown;
  cancelled?: boolean;
}

/** A detached body currently running under this instance's lease for a key. */
interface ActiveRun {
  holder: unknown;
  source: CancellationSource;
}

/**
 * Lease.Critical — a declarative critical section. Acquires a keyed lease, runs
 * the wrapped `invoke` body under it, and releases automatically; the caller
 * never issues acquire/release. Synchronous mode releases when the body returns
 * (or throws); `detach` mode dispatches the body detached, holds the lease
 * across it, and releases on its terminal — so a lease can span a background
 * operation that outlives the call while the acquire outcome is still returned
 * synchronously (for a 200-vs-409 branch).
 *
 * A detached body runs under an instance-owned cancellation scope, so a later
 * `op: cancel` for the same key cancels it cooperatively (every honoring leaf —
 * a model call, a timer, a fetch — aborts and the lease releases on the body's
 * terminal). Cancellation state is process-local: the cancel must reach the
 * instance that dispatched the body.
 */
class LeaseCritical implements ResourceInstance<CriticalInputs, CriticalResult> {
  private readonly ttlMs: number;
  private readonly active = new Map<string, ActiveRun>();
  /** One for the instance's life: it remembers the leases the store failed to
   *  free, which the next call through this resource frees. */
  private mutex?: Mutex;

  constructor(
    private readonly resource: CriticalResource,
    private readonly ctx: ResourceContext,
  ) {
    const ttlMs = durationMs(resource.ttl);
    if (ttlMs === undefined) {
      throw new Error(`Lease.Critical "${resource.metadata.name}": 'ttl' must be a duration`);
    }
    this.ttlMs = ttlMs;
  }

  async invoke(inputs: CriticalInputs, invokeCtx?: InvokeContext): Promise<CriticalResult> {
    const name = this.resource.metadata.name;
    if (!inputs || typeof inputs.key !== "string" || inputs.key.length === 0) {
      // Fail closed: an empty key must not collapse every caller into one lease.
      // The caller sees `acquired: false`, which is also what genuine contention
      // looks like — so without this the body silently never runs.
      this.ctx.log.warn(
        "Refused a call with a missing or empty 'key'; the body never runs until the caller " +
          "supplies one",
      );
      return { acquired: false };
    }
    if (inputs.op === "cancel") return this.cancelActive(inputs);

    const mutex = this.keyedMutex();
    // What a caller that finds the key held is told — the 409 payload.
    const holder = inputs.holder ?? randomUUID();

    const acq = await mutex.acquire(inputs.key, holder);
    if (!acq.acquired) {
      // `debug`, not `info`: contention is the steady state of a mutex, not an
      // anomaly. The documented cross-replica pattern — a cron body wrapped in
      // Lease.Critical — produces N−1 of these every single tick, forever, so at
      // `info` the normal case would drown the log. An operator asking "why did
      // nothing happen" raises this module's import to `level: debug`.
      if (this.ctx.log.enabled(SEVERITY.debug)) {
        this.ctx.log.debug("Lease is held elsewhere; the body did not run", {
          "lease.key": inputs.key,
          "lease.holder": String(acq.holder ?? ""),
        });
      }
      return { acquired: false, holder: acq.holder ?? null };
    }
    const token = acq.token!;
    if (this.ctx.log.enabled(SEVERITY.debug)) {
      this.ctx.log.debug("Lease acquired", { "lease.key": inputs.key, "lease.holder": holder });
    }

    const dispatch = resolveInvocableDispatcher(
      this.resource.invoke,
      this.ctx,
      () => `Lease.Critical "${name}"`,
    );
    const bodyInputs = inputs.inputs ?? {};

    if (this.resource.detach) {
      // Hold the lease across a detached body — the lease resource owns the
      // detach so the hold outlives this call; release on the body's terminal.
      // The body runs under an instance-owned cancellation scope so `op: cancel`
      // for this key can end it early.
      const source = this.ctx.createCancellationSource();
      this.active.set(inputs.key, { holder, source });
      this.ctx.runDetached(async () => {
        try {
          // The lease's zone is layered onto the DETACHED body's own context,
          // never the caller's: `runDetached` sheds the ambient, and the hold
          // this zone advertises belongs to the body that outlives this call.
          await this.ctx.withZone(
            "invoke",
            (zoneCtx) => dispatch(bodyInputs, zoneCtx),
            source.context,
          );
        } catch (err) {
          // A body ending because this instance cancelled it is the expected
          // `op: cancel` terminal, not a failure; every other error still
          // propagates to the detached error route.
          if (!(source.token.isCancelled && isCancellationError(err))) throw err;
        } finally {
          this.active.delete(inputs.key);
          source.dispose();
          await this.release(mutex, inputs.key, token, holder, "the detached body reached its terminal");
        }
      });
      return { acquired: true, holder: null };
    }

    try {
      // "You are inside my body" — the relation the schema declares with
      // `x-telo-provides-zone`, opened here so a `noSuspend` reader (a durable
      // parking kind) finds the lease on the ambient stack and refuses with the
      // manifest's own reason. Uncorrelated: the lease holds a key it minted,
      // not a resource a pointer could name.
      const result = await this.ctx.withZone(
        "invoke",
        (zoneCtx) => dispatch(bodyInputs, zoneCtx),
        invokeCtx,
      );
      return { acquired: true, holder: null, result };
    } finally {
      await this.release(mutex, inputs.key, token, holder, "the body returned");
    }
  }

  private keyedMutex(): Mutex {
    const name = this.resource.metadata.name;
    return (this.mutex ??= new Mutex(
      this.ctx.resolveRef(
        this.resource.store,
        isKvStore,
        () => `Lease.Critical "${name}": 'store'`,
        "KvStore.Store",
      ),
      name,
      this.ttlMs,
      () => timestampMillis(this.ctx.now()),
    ));
  }

  /** Free the lease of a body that ended. The body's outcome is the call's, so a
   *  store that cannot free it is a warning and never replaces a result or an error.
   *
   *  `debug` when it is freed: a release is the routine half of an acquire, and the
   *  pair is what makes a hold's duration readable when a later caller finds the key
   *  held. */
  private async release(
    mutex: Mutex,
    key: string,
    token: string,
    holder: string,
    because: string,
  ): Promise<void> {
    try {
      await mutex.release(key, token);
    } catch (err) {
      this.ctx.log.warn(
        "The lease could not be released; the next call through this resource releases it, any " +
          "other waits for it to expire",
        { "lease.key": key, "lease.holder": holder },
        { error: err },
      );
      return;
    }
    if (!this.ctx.log.enabled(SEVERITY.debug)) return;
    this.ctx.log.debug(`Lease released — ${because}`, {
      "lease.key": key,
      "lease.holder": holder,
    });
  }

  /** `op: cancel` — cancel the detached body running under `key`, if any. When
   *  `holder` is supplied it must match the running holder (so a stale caller
   *  can't kill a newer occupant); the current holder is reported either way. */
  private cancelActive(inputs: CriticalInputs): CriticalResult {
    const name = this.resource.metadata.name;
    const run = this.active.get(inputs.key);
    if (!run) {
      if (this.ctx.log.enabled(SEVERITY.debug)) {
        this.ctx.log.debug("Cancel requested for a key with no running body", {
          "lease.key": inputs.key,
        });
      }
      return { acquired: false, cancelled: false };
    }
    if (inputs.holder != null && inputs.holder !== run.holder) {
      // `info`: a stale caller tried to end a NEWER occupant's work. The refusal
      // is the correct outcome, but it is indistinguishable from "nothing was
      // running" in the returned value, and the two want opposite follow-ups.
      this.ctx.log.info("Refused a cancel from a stale holder; the running body was left alone", {
        "lease.key": inputs.key,
        "lease.holder": String(run.holder),
        "lease.requested_holder": String(inputs.holder),
      });
      return { acquired: false, cancelled: false, holder: run.holder };
    }
    this.ctx.log.info("Cancelling the detached body holding this lease", {
      "lease.key": inputs.key,
      "lease.holder": String(run.holder),
    });
    run.source.cancel(`Lease.Critical "${name}": '${inputs.key}' cancelled by caller`);
    return { acquired: false, cancelled: true, holder: run.holder };
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

export function register(_ctx: ControllerContext): void {}

export async function create(
  resource: CriticalResource,
  ctx: ResourceContext,
): Promise<LeaseCritical> {
  return new LeaseCritical(resource, ctx);
}
