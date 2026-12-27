import type { UrlValue } from "@telorun/sdk";
import type { OperationInputs, OperationName, OperationOutput, TabEntry } from "../operation-contract.js";
import type { OperationFailureReason } from "../playwright-error.js";
import type { ResolvedSessionOptions } from "./session-options.js";

/** Values as a driver takes them: a `Telo.Url` as its text, an int64 as a number. */
type Plain<T> = T extends Uint8Array
  ? T
  : T extends bigint
    ? never
    : T extends UrlValue
      ? never
      : T extends object
        ? { [K in keyof T]: Plain<T[K]> }
        : T;

/** An operation's inputs as a driver takes them; the engine turned `timeout` into
 *  {@link DriverCall.timeoutMs} and holds the answer to `maxBytes`. */
export type DriverInputs<O extends OperationName> = Plain<Omit<OperationInputs<O>, "timeout">>;

export interface DriverCall {
  /** Aborted when nobody waits for the call any more or its context is closed: the
   *  driver stops and settles without waiting for the browser. */
  readonly signal: AbortSignal;
  /** How long the call may take before it fails with reason `timeout` or `targetNotFound`. */
  readonly timeoutMs: number;
}

/**
 * What the session engine drives. A driver knows a browser and nothing of sessions,
 * journals or replay; every failure it raises is a {@link BrowserFailure}.
 */
export interface BrowserDriver {
  /** The browser engine, recorded with a session: another one never replays it. */
  readonly engine: string;
  /** An isolated context holding one blank tab, `t1`, selected. Launches the browser when needed. */
  openContext(options: ResolvedSessionOptions, signal: AbortSignal): Promise<BrowserContext>;
}

/** One session's isolated browser context. The engine makes one call at a time. */
export interface BrowserContext {
  /** Every tab in id order; exactly one is selected. */
  tabs(): Promise<TabEntry[]>;
  /**
   * Judge a call without acting: answer its inputs with `tab` filled in and every
   * snapshot reference replaced by a locator, so the answer can be performed on a
   * replayed page. An unknown tab, a stale reference or a refused origin is raised here.
   */
  resolve<O extends OperationName>(operation: O, inputs: DriverInputs<O>, call: DriverCall): Promise<DriverInputs<O>>;
  /** Perform inputs {@link resolve} answered, in this context or an earlier one. */
  perform<O extends OperationName>(operation: O, inputs: DriverInputs<O>, call: DriverCall): Promise<OperationOutput<O>>;
  /** Call `listener` once when the context is gone without {@link close}, a crash included. */
  onLost(listener: () => void): void;
  /** Close the context and its tabs; a call in progress is rejected. */
  close(): Promise<void>;
}

export type BrowserFailureDetail =
  | { type: "operation"; reason: OperationFailureReason; tab: string | null }
  | { type: "snapshotRefStale"; target: string }
  | { type: "originRefused"; origin: string }
  /** The page was led to `url`, which the host may not connect to. */
  | { type: "egressDenied"; url: string }
  /** No browser could be started, or it is gone. */
  | { type: "browserUnavailable" };

const BROWSER_FAILURE = Symbol.for("telo.playwright.browserFailure");

/** A driver's failure. The first line of `message` reaches callers and the journal, so
 *  it never quotes typed text, file content or a header. */
export class BrowserFailure extends Error {
  readonly [BROWSER_FAILURE] = true;

  constructor(
    readonly detail: BrowserFailureDetail,
    message: string,
  ) {
    super(message);
    this.name = "BrowserFailure";
  }
}

export function isBrowserFailure(err: unknown): err is BrowserFailure {
  return (err as { [BROWSER_FAILURE]?: unknown } | undefined)?.[BROWSER_FAILURE] === true;
}
