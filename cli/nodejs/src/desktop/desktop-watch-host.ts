import { SECRET_SEED_HOST_VALUE, STATE_DIR_HOST_VALUE } from "@telorun/analyzer";
import type { Logger as RecordLogger } from "@telorun/sdk";

import type { InputPrompter } from "../application-input-prompt.js";
import type { Logger } from "../logger.js";
import type { PackagedInput } from "../manifest-input.js";
import { outErrLine } from "../output.js";
import { desktopAppDirectory } from "./desktop-app-directory.js";
import { readDesktopHostNeed, type DesktopHostNeed } from "./desktop-host-need.js";
import { startDesktopHost, type DesktopHostSession } from "./desktop-host-session.js";
import { DesktopHostUnavailable } from "./desktop-host-unavailable.js";
import { applyDesktopHostValues } from "./desktop-host-values.js";
import { enterPackagedDesktopStart } from "./desktop-packaged-start.js";
import { teeOutput } from "./refusal-capture.js";

/**
 * `telo run --watch` as the desktop host (`kernel/specs/desktop-host.md` §5.10):
 * one host session for every kernel generation, read again from each
 * generation's desktop need. A need whose host parameters changed restarts the
 * host; one that disappeared stops it and the session goes on as a plain watch;
 * one that appeared starts it.
 */

export type WatchedNeedReading =
  | { kind: "none" }
  | { kind: "host"; need: DesktopHostNeed }
  /** The load was refused; its refusals are printed, and `text` is what was printed. */
  | { kind: "refused"; text: string };

export interface WatchedDesktopHostOptions {
  /** The environment as the session began, env files included: a booted kernel hides the names it binds from `process.env`. */
  startEnv: NodeJS.ProcessEnv;
  /** Names the env files set, which the helper is not handed. */
  envApplied: ReadonlySet<string>;
  /** `TELO_HOST_STATE_DIR` while no host runs, unless the environment names one. */
  plainStateDirectory: string;
  /** What the session runs, told to a second start. */
  source: string;
  /** The CLI's version, which the helper must report; unknown, nothing can be hosted. */
  version?: string;
  packaged?: PackagedInput;
  packagedHelperPath?: string;
  openExternal: (url: string) => void;
  log: Logger;
  /** The host's graceful stop: `Host.Quit`, an OS quit, the last window gone, a helper that ended. */
  onStop: () => void;
}

export class WatchedDesktopHost {
  private current?: DesktopHostSession;
  private packagedEntered = false;

  constructor(private readonly options: WatchedDesktopHostOptions) {}

  get host(): DesktopHostSession | undefined {
    return this.current;
  }

  /** The exit status the host asks for: 1 when the helper ended unasked. */
  get exitCode(): number {
    return this.current?.exitCode ?? this.lastExitCode;
  }
  private lastExitCode = 0;

  /** The next generation's desktop need, read before its kernel is built. */
  async read(manifest: string, entryPath: string): Promise<WatchedNeedReading> {
    const exitCode = process.exitCode;
    const { result, text } = await teeOutput((out) => readDesktopHostNeed(manifest, entryPath, this.options.startEnv, this.options.log, out));
    // A refused generation fails, the session goes on.
    process.exitCode = exitCode;
    return result.kind === "refused" ? { kind: "refused", text } : result;
  }

  /**
   * Brings the host in line with the generation about to be built: kept when its
   * parameters are the same, restarted when they differ, started or stopped when
   * the need appeared or disappeared. `running` when another start holds the
   * application's lock: its windows are shown and `line` says so.
   */
  async apply(reading: Exclude<WatchedNeedReading, { kind: "refused" }>): Promise<{ kind: "ready" } | { kind: "running"; line: string }> {
    if (reading.kind === "none") {
      await this.stop();
      this.applyPlainValues();
      return { kind: "ready" };
    }
    if (this.current && hostKey(this.current.need) === hostKey(reading.need)) {
      this.current.useNeed(reading.need);
      this.current.replaceGeneration();
      return { kind: "ready" };
    }
    await this.stop();
    const { version } = this.options;
    if (!version) throw new DesktopHostUnavailable("this telo does not know its own version, so it cannot choose its helper");
    const hidden = new Set([...this.options.envApplied, ...reading.need.declaredEnv]);
    const start = await startDesktopHost({
      need: reading.need,
      source: this.options.source,
      version,
      env: this.options.startEnv,
      helperEnv: Object.fromEntries(Object.entries(this.options.startEnv).filter(([name]) => !hidden.has(name))),
      openExternal: this.options.openExternal,
      watch: true,
      ...(this.options.packagedHelperPath ? { packagedHelperPath: this.options.packagedHelperPath } : {}),
    });
    if (start.kind === "running") return start;
    try {
      this.applyHostValues(reading.need.identifier);
    } catch (err) {
      await start.host.close();
      throw err;
    }
    this.current = start.host;
    this.lastExitCode = 0;
    start.host.onStop(this.options.onStop);
    return { kind: "ready" };
  }

  /**
   * Asks through the host's startup window while one runs, else at the terminal
   * (when a person is there): one input session serves every generation.
   */
  prompter(terminal: InputPrompter | undefined): InputPrompter {
    const asking = () => this.current?.inputPrompter() ?? terminal;
    return {
      ask: (input) => asking()!.ask(input),
      get askAll() {
        return asking()?.askAll;
      },
      confirm: (question, options) => asking()?.confirm(question, options) ?? Promise.resolve(false),
      say: (line) => asking()?.say(line),
    };
  }

  /** The running generation is going down unasked: its windows and tray icons stay for the next. */
  keepOpen(): void {
    this.current?.keepOpen();
  }

  /** Closes the host: its windows and tray icons, the helper, the channel, the origins and the lock. */
  async stop(): Promise<void> {
    const host = this.current;
    if (!host) return;
    this.current = undefined;
    this.lastExitCode = host.exitCode;
    await host.close();
    // Records made while no kernel was there to take them: the session can end between kernels.
    host.drainLog(TERMINAL_RECORDS);
  }

  /** The state directory and seed of the application's per-user directory, unless the environment names them. */
  private applyHostValues(identifier: string): void {
    const { startEnv } = this.options;
    const scratch: NodeJS.ProcessEnv = { ...startEnv };
    const appDirectory = desktopAppDirectory(identifier, { env: startEnv });
    if (appDirectory) applyDesktopHostValues(appDirectory, scratch);
    if (this.options.packaged?.index.desktopHost && !this.packagedEntered) {
      enterPackagedDesktopStart({ identifier, env: scratch });
      this.packagedEntered = true;
    }
    for (const name of [STATE_DIR_HOST_VALUE, SECRET_SEED_HOST_VALUE]) {
      if (!named(startEnv, name) && scratch[name] !== undefined) process.env[name] = scratch[name];
    }
  }

  private applyPlainValues(): void {
    const { startEnv } = this.options;
    if (!named(startEnv, STATE_DIR_HOST_VALUE)) process.env[STATE_DIR_HOST_VALUE] = this.options.plainStateDirectory;
    if (!named(startEnv, SECRET_SEED_HOST_VALUE)) delete process.env[SECRET_SEED_HOST_VALUE];
  }
}

/** The host's records with no kernel to write them, on stderr; debug detail (the helper's own lines) is left out. */
const TERMINAL_RECORDS: RecordLogger = {
  enabled: () => true,
  log: (severity, message) => {
    if (severity > 8) outErrLine(message);
  },
  with: () => TERMINAL_RECORDS,
  flush: async () => undefined,
  trace: () => undefined,
  debug: () => undefined,
  info: (message) => outErrLine(message),
  warn: (message) => outErrLine(message),
  error: (message) => outErrLine(message),
  fatal: (message) => outErrLine(message),
};

function named(env: NodeJS.ProcessEnv, name: string): boolean {
  return env[name] !== undefined && env[name] !== "";
}

/** The need's parameters a host session is keyed by: a generation that changes any of them restarts the host. */
function hostKey(need: DesktopHostNeed): string {
  return JSON.stringify([
    need.identifier,
    need.productName,
    need.icon ?? null,
    need.portKey,
    need.showInDock,
    need.callbackPaths,
    need.splashScreen,
  ]);
}
