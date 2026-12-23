import { createContext, runInContext } from "node:vm";
import type { ResourceContext } from "@telorun/sdk";
import type { Page } from "playwright-core";

/** What a script reads besides `page`: the web platform's own names, as Playwright's
 *  tools give them. */
const GLOBALS = [
  "AbortController", "AbortSignal", "Blob", "Buffer", "FormData", "Headers", "Request", "Response", "TextDecoder", "TextEncoder",
  "URL", "URLSearchParams", "atob", "btoa", "clearImmediate", "clearInterval", "clearTimeout", "crypto", "fetch", "queueMicrotask",
  "setImmediate", "setInterval", "setTimeout", "structuredClone",
] as const;

/** Running script runners by the file name their scripts' stack frames carry. */
const runners = new Map<string, ScriptRunner>();
let named = 0;

/** Runs the scripts of one host in this process. */
export class ScriptRunner {
  private readonly file = `run-code-${++named}.js`;

  constructor(private readonly log: ResourceContext["log"]) {}

  /**
   * Runs `async (page) => …`. The context only gives the script its names: it is no
   * sandbox, and a script can do whatever the application can.
   */
  async run(code: string, page: Page, timeoutMs: number): Promise<unknown> {
    if (runners.size === 0) process.on("unhandledRejection", onUnhandledRejection);
    runners.set(this.file, this);
    const context = createContext({ page, ...Object.fromEntries(GLOBALS.map((name) => [name, globalThis[name]])) });
    // The time limit reaches what runs before the script first awaits; only it holds the process.
    return runInContext(`(${code}\n)(page)`, context, { timeout: Math.ceil(timeoutMs), filename: this.file }) as unknown;
  }

  async stop(): Promise<void> {
    // What the closing browser failed is told after this turn.
    await new Promise((resolve) => setImmediate(resolve));
    runners.delete(this.file);
    if (runners.size === 0) process.off("unhandledRejection", onUnhandledRejection);
  }

  /** A promise the script did not await failed. Only its type is logged: the message may
   *  quote what the script typed. */
  abandoned(reason: Error): void {
    this.log.warn("A script left a promise that failed unawaited.", { "error.type": reason.name });
  }
}

/** Keeps a script's forgotten `await` from ending the application, as an unhandled
 *  rejection does; anybody else's still does. */
function onUnhandledRejection(reason: unknown): void {
  const stack = (reason as { stack?: unknown } | undefined)?.stack;
  for (const [file, runner] of runners) {
    if (typeof stack === "string" && stack.includes(file)) return runner.abandoned(reason as Error);
  }
  if (process.listenerCount("unhandledRejection") === 1) throw reason;
}

/** The time limit ended a script that never awaited. */
export function isScriptTimeout(err: unknown): boolean {
  return (err as { code?: unknown } | undefined)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT";
}
