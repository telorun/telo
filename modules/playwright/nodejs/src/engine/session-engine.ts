import type { Journal } from "@telorun/record-stream";
import type { InvokeContext } from "@telorun/sdk";
import { type PerformRequest, PLAYWRIGHT_HOST_ABI, type PlaywrightHost, type SessionOptions } from "../host-contract.js";
import type { OperationName, OperationOutput, TabEntry } from "../operation-contract.js";
import { browserUnavailable, encryptionKeyMissing, hostOverloaded, sessionConflict, sessionNotFound } from "../playwright-error.js";
import type { BrowserDriver } from "./browser-driver.js";
import { BrowserSession, type SessionHost, type SessionLimits } from "./browser-session.js";
import { armBackground } from "./clock-timer.js";
import { SessionJournal } from "./session-journal.js";
import { resolveSessionOptions } from "./session-options.js";
import { RecordCipher } from "./session-record.js";
import { type EngineContext, SessionTelemetry } from "./session-telemetry.js";

const EXPIRY_INTERVAL_MS = 60_000;

/** Bounds of a host; durations are milliseconds. */
export interface SessionEngineSettings {
  /** The host resource: `name` is recorded with each session, and a host declared under
   *  another name never replays it. */
  host: { kind: string; name: string };
  driver: BrowserDriver;
  /** Sessions are journaled and replayed when set; `encryptionKey` (32 bytes) is then required. */
  journal?: Journal;
  encryptionKey?: Uint8Array;
  /** How long a session no call uses is kept. Default 30 minutes. */
  idleTimeoutMs?: number;
  /** How long a session is kept at most. Default 24 hours. */
  absoluteLifetimeMs?: number;
  /** Sessions held at once. Default 16. */
  maxSessions?: number;
  /** Calls waiting on one session, the one a replay runs for included. Default 8, at least 1. */
  maxQueued?: number;
  /** Journaled steps of one session. Default 1000. */
  maxSteps?: number;
  /** Bytes of all files one session's journaled steps upload. Default 10485760. */
  maxUploadBytes?: number;
  /** How long one operation may take when it names no `timeout`. Default 30 seconds. */
  timeoutMs?: number;
}

/**
 * A `Playwright.Host` over a {@link BrowserDriver}: it holds browser sessions, bounds
 * them, and journals and replays them. A host resource creates one, answers the host
 * contract by forwarding to it, and returns {@link stop} as what undoes it.
 */
export class SessionEngine implements PlaywrightHost {
  private readonly sessions = new Map<string, BrowserSession>();
  private readonly occupying = new Set<BrowserSession>();
  /** Ended unjournaled sessions, by the instant they are forgotten, oldest first. */
  private readonly retired = new Map<string, number>();
  private readonly journal: SessionJournal | undefined;
  private readonly host: SessionHost;
  private readonly maxSessions: number;
  private stopping: Promise<void> | undefined;
  private expiry: { disarm(): void; pass: Promise<void> } | undefined;

  constructor(
    private readonly ctx: EngineContext,
    settings: SessionEngineSettings,
  ) {
    const { host, driver, journal, encryptionKey } = settings;
    if (journal && !encryptionKey) throw encryptionKeyMissing(`${host.kind} "${host.name}"`);
    this.journal = journal && new SessionJournal(journal, new RecordCipher(encryptionKey!));
    this.maxSessions = settings.maxSessions ?? 16;
    const limits: SessionLimits = {
      idleTimeoutMs: settings.idleTimeoutMs ?? 30 * 60_000,
      absoluteLifetimeMs: settings.absoluteLifetimeMs ?? 24 * 3_600_000,
      maxQueued: settings.maxQueued ?? 8,
      maxSteps: settings.maxSteps ?? 1000,
      maxUploadBytes: settings.maxUploadBytes ?? 10_485_760,
      timeoutMs: settings.timeoutMs ?? 30_000,
    };
    this.host = {
      name: host.name,
      driver,
      limits,
      journal: this.journal,
      clock: ctx.clock,
      log: ctx.log,
      telemetry: new SessionTelemetry(ctx, host, ctx.clock),
      occupy: (session) => {
        if (this.occupying.has(session)) return;
        if (this.occupying.size >= this.maxSessions) throw hostOverloaded(this.maxSessions);
        this.occupying.add(session);
      },
      vacate: (session) => void this.occupying.delete(session),
      retire: (id) => this.retire(id),
      forget: (session) => {
        if (this.sessions.get(session.id) === session) this.sessions.delete(session.id);
      },
    };
  }

  abi(): string {
    return PLAYWRIGHT_HOST_ABI;
  }

  async open({ session, options }: { session: string; options: SessionOptions }, ctx: InvokeContext): Promise<{ tabs: TabEntry[] }> {
    this.admit();
    if (this.isRetired(session)) throw sessionConflict(session, "ended");
    return this.sessionOf(session).open(resolveSessionOptions(options), ctx);
  }

  /** Runs to its end whatever becomes of the caller: a session half closed would hold its browser. */
  async close({ session }: { session: string }, ctx: InvokeContext): Promise<void> {
    this.admit();
    ctx.cancellation.throwIfCancelled();
    if (this.isRetired(session)) throw sessionNotFound(session);
    if (await this.sessions.get(session)?.close()) return;
    const { name, driver } = this.host;
    if (!(await this.journal?.close(session, name, driver.engine))) throw sessionNotFound(session);
  }

  async perform<O extends OperationName>(
    { session, operation, inputs, replay }: PerformRequest<O>,
    ctx: InvokeContext,
  ): Promise<OperationOutput<O>> {
    this.admit();
    if (this.isRetired(session)) throw sessionNotFound(session);
    return this.sessionOf(session).perform(operation, inputs, replay ?? true, ctx);
  }

  /** Admit nothing more, end every session here and release the journaled ones, which
   *  the next host holding the journal replays without waiting. */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      this.expiry?.disarm();
      await Promise.all([...this.sessions.values()].map((session) => session.release()));
      await this.expiry?.pass;
    })();
    return this.stopping;
  }

  private admit(): void {
    if (this.stopping) throw browserUnavailable("The browser host is stopping.");
    if (this.journal && !this.expiry) this.startExpiry(this.journal.journal);
  }

  private sessionOf(id: string): BrowserSession {
    let session = this.sessions.get(id);
    if (!session) {
      session = new BrowserSession(id, this.host);
      this.sessions.set(id, session);
    }
    return session;
  }

  private startExpiry(journal: Journal): void {
    const expiry = { disarm: (): void => {}, pass: Promise.resolve() };
    this.expiry = expiry;
    const run = (): void => {
      expiry.pass = journal.expire().then(
        () => undefined,
        (err: unknown) =>
          this.ctx.log.warn("Ended browser sessions could not be expired from the journal; it is tried again.", {}, { error: err }),
      );
      void expiry.pass.then(() => {
        if (!this.stopping) expiry.disarm = armBackground(this.ctx.clock, EXPIRY_INTERVAL_MS, run);
      });
    };
    // Detached: the loop outlives the call that starts it, so it belongs to no unit of work.
    this.ctx.runDetached(async () => run());
  }

  private retire(id: string): void {
    const now = this.ctx.clock.monotonicNow();
    for (const [ended, until] of this.retired) {
      if (until > now) break;
      this.retired.delete(ended);
    }
    this.retired.set(id, now + this.host.limits.idleTimeoutMs);
  }

  private isRetired(id: string): boolean {
    const until = this.retired.get(id);
    return until !== undefined && until > this.ctx.clock.monotonicNow();
  }
}
