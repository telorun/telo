import {
  type CancellationToken,
  type InvokeContext,
  InvokeError,
  type ResourceContext,
  isInvokeError,
  readUrlText,
} from "@telorun/sdk";
import type { PlaywrightHost, SessionOptions } from "./host-contract.js";
import type { TabEntry } from "./operation-contract.js";
import {
  ERR_PLAYWRIGHT_HOST_ABI_UNSUPPORTED,
  ERR_PLAYWRIGHT_HOST_OVERLOADED,
  ERR_PLAYWRIGHT_HOST_REFUSED,
  ERR_PLAYWRIGHT_HOST_UNREACHABLE,
  ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE,
  ERR_PLAYWRIGHT_OUTCOME_UNKNOWN,
  ERR_PLAYWRIGHT_SESSION_MISDIRECTED,
  ERR_PLAYWRIGHT_SESSION_NOT_FOUND,
  outcomeUnknown,
} from "./playwright-error.js";
import { mintSessionId } from "./session-id.js";

const CLOSE_TIMEOUT_MS = 30_000;
const FIRST_BACKOFF_MS = 250;
const LONGEST_BACKOFF_MS = 5_000;

/** The open is repeat-safe, so what may pass is asked again under the same id. */
const RETRIED = new Set([
  ERR_PLAYWRIGHT_OUTCOME_UNKNOWN,
  ERR_PLAYWRIGHT_SESSION_MISDIRECTED,
  ERR_PLAYWRIGHT_JOURNAL_UNAVAILABLE,
]);

/** An open failing with one of these left no session behind. */
const NEVER_OPENED = new Set([
  ERR_PLAYWRIGHT_HOST_ABI_UNSUPPORTED,
  ERR_PLAYWRIGHT_HOST_UNREACHABLE,
  ERR_PLAYWRIGHT_HOST_REFUSED,
  ERR_PLAYWRIGHT_HOST_OVERLOADED,
]);

type ControllerContext = Pick<ResourceContext, "clock" | "createCancellationSource" | "log" | "runDetached">;

/** How long a host call may take, and what is raised past it. */
export interface Deadline {
  /** The instant on `clock.monotonicNow()`. */
  readonly at: number;
  overrun(): Error;
}

/** Run a host call until `deadline`; past it, or once `caller` is cancelled, the call is
 *  cancelled and answered at once, whether the host settles or not. */
export function bounded<T>(
  ctx: ControllerContext,
  deadline: Deadline,
  call: (invocation: InvokeContext) => Promise<T>,
  caller?: CancellationToken,
): Promise<T> {
  caller?.throwIfCancelled();
  const left = deadline.at - ctx.clock.monotonicNow();
  if (left <= 0) return Promise.reject(deadline.overrun());
  const source = ctx.createCancellationSource();
  return new Promise<T>((resolve, reject) => {
    const disarm = ctx.clock.schedule(left, () => {
      source.cancel("deadline-exceeded");
      reject(deadline.overrun());
    });
    const unlink = caller?.onCancelled((reason) => {
      source.cancel(reason);
      reject(cancellationOf(caller));
    });
    call(source.context)
      .then(resolve, reject)
      .finally(() => {
        disarm();
        unlink?.();
        source.dispose();
      });
  });
}

/**
 * A browser session a controller opens for itself: its id, minted here, the tries to
 * open it, and its close. Until it is closed nobody but the controller knows the id, so
 * an open that fails is followed by {@link close} unless no try can have opened it.
 */
export class OwnedSession {
  readonly id = mintSessionId();
  private mayBeOpen = false;

  constructor(
    private readonly ctx: ControllerContext,
    private readonly host: PlaywrightHost,
    private readonly options: SessionOptions,
  ) {}

  /** Open it once. A failure closes the id first; a cancelled caller does not wait for that. */
  openOnce(invocation: InvokeContext): Promise<TabEntry[]> {
    return this.closedOnFailure(() => this.attempt(invocation), invocation.cancellation);
  }

  /** Open it, asking again with a growing pause while the host may yet answer, and raise
   *  the last failure once no time is left for another try. */
  openWithin(deadline: Deadline, caller?: CancellationToken): Promise<TabEntry[]> {
    return this.closedOnFailure(async () => {
      const { clock } = this.ctx;
      for (let backoffMs = FIRST_BACKOFF_MS; ; backoffMs = Math.min(backoffMs * 2, LONGEST_BACKOFF_MS)) {
        try {
          return await bounded(this.ctx, deadline, (invocation) => this.attempt(invocation), caller);
        } catch (err) {
          const retried = isInvokeError(err) && RETRIED.has(err.code) && clock.monotonicNow() + backoffMs < deadline.at;
          if (!retried) throw err;
          await this.pause(backoffMs, caller);
        }
      }
    }, caller);
  }

  /** Run `use` on the session just opened; its failure closes the id as a failed open's does. */
  async closedOnFailure<T>(use: () => T | Promise<T>, caller?: CancellationToken): Promise<T> {
    try {
      return await use();
    } catch (err) {
      if (this.mayBeOpen) await this.closeQuietly(caller);
      throw err;
    }
  }

  /** Close it within its own 30 seconds. A session its host no longer knows is closed. */
  async close(): Promise<void> {
    const deadline = {
      at: this.ctx.clock.monotonicNow() + CLOSE_TIMEOUT_MS,
      overrun: () => outcomeUnknown(this.id, `closing it took longer than ${CLOSE_TIMEOUT_MS / 1000}s`),
    };
    try {
      await bounded(this.ctx, deadline, (invocation) => this.host.close({ session: this.id }, invocation));
    } catch (err) {
      if (!isInvokeError(err) || err.code !== ERR_PLAYWRIGHT_SESSION_NOT_FOUND) throw err;
    }
  }

  /** Close it where a failure to must not replace the call's own answer: it is logged.
   *  A cancelled `caller` is not kept waiting. */
  async closeQuietly(caller?: CancellationToken): Promise<void> {
    if (caller?.isCancelled) return this.ctx.runDetached(() => this.closeOrWarn());
    const closing = this.closeOrWarn();
    if (!caller) return closing;
    await new Promise<void>((resolve) => {
      const unlink = caller.onCancelled(() => {
        this.ctx.runDetached(() => closing);
        resolve();
      });
      void closing.then(() => {
        unlink();
        resolve();
      });
    });
  }

  private async closeOrWarn(): Promise<void> {
    try {
      await this.close();
    } catch (err) {
      this.ctx.log.warn("A browser session could not be closed; its host closes it once it is idle.", {}, { error: err });
    }
  }

  private async attempt(invocation: InvokeContext): Promise<TabEntry[]> {
    // Set while the host works on it too: a try nobody waits for any more may still open it.
    const before = this.mayBeOpen;
    this.mayBeOpen = true;
    try {
      return (await this.host.open({ session: this.id, options: this.options }, invocation)).tabs;
    } catch (err) {
      if (isInvokeError(err) && NEVER_OPENED.has(err.code)) this.mayBeOpen = before;
      throw err;
    }
  }

  private pause(ms: number, caller?: CancellationToken): Promise<void> {
    return new Promise((resolve, reject) => {
      const disarm = this.ctx.clock.schedule(ms, () => {
        unlink?.();
        resolve();
      });
      const unlink = caller?.onCancelled(() => {
        disarm();
        reject(cancellationOf(caller));
      });
    });
  }
}

function cancellationOf(caller: CancellationToken): unknown {
  try {
    caller.throwIfCancelled();
  } catch (err) {
    return err;
  }
  throw new Error("The call is not cancelled.");
}

/** A host's tabs as the kinds answer them. */
export function answeredTabs(tabs: TabEntry[]): Array<Record<string, unknown>> {
  return tabs.map((tab) => ({ ...tab, url: answeredUrl(tab.url) }));
}

/** A tab's address as the `Telo.Url` the kinds answer. */
export function answeredUrl(text: string): unknown {
  const read = readUrlText(text);
  if ("refusal" in read) throw new InvokeError("ERR_INVALID_VALUE", `The browser's address is not a URL: ${read.refusal}.`);
  return read.value;
}
