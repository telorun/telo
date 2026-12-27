import { type BrowserContext, type BrowserDriver, BrowserFailure, type ResolvedSessionOptions } from "@telorun/playwright";
import type { ResourceContext } from "@telorun/sdk";
import type { Browser, BrowserContext as PlaywrightContext, LaunchOptions } from "playwright-core";
import { closeOrKill } from "./browser-closing.js";
import { downloadedBrowser } from "./browser-download.js";
import type { EgressGate } from "./egress-gate.js";
import { LocalContext } from "./local-context.js";
import { OriginProxy } from "./origin-proxy.js";
import type { OriginRules } from "./origin-rules.js";
import { type EngineName, loadPlaywright } from "./playwright-library.js";
import { ScriptRunner } from "./script-runner.js";

/** Which browser a host starts. */
export type BrowserSource =
  | { channel: string }
  | { path: string }
  /** The build playwright-core is made for, kept in this directory. */
  | { directory: string };

/** The downloaded builds, named as playwright-core's registry does. Every browser is
 *  headless, and Chromium has a smaller build for that. */
const DOWNLOADED_BUILDS: Record<EngineName, string> = {
  chromium: "chromium-headless-shell",
  firefox: "firefox",
  webkit: "webkit",
};

/** How long a running browser has to open a context. */
const OPENING_MS = 30_000;

/** How long a browser that refused a context has to end. */
const ENDING_MS = 2_000;

/** Browsers of one host: one process, started at the first session and again after it ended. */
export class LocalDriver implements BrowserDriver {
  private running: Promise<Browser> | undefined;
  private proxy: OriginProxy | undefined;
  private readonly stopped = new AbortController();
  private readonly scripts: ScriptRunner;

  constructor(
    private readonly ctx: Pick<ResourceContext, "clock" | "log" | "resolveControllerFile">,
    readonly engine: EngineName,
    private readonly source: BrowserSource,
    private readonly rules: OriginRules,
    private readonly egress: EgressGate,
  ) {
    this.scripts = new ScriptRunner(ctx.log);
  }

  async openContext(options: ResolvedSessionOptions, signal: AbortSignal): Promise<BrowserContext> {
    const browser = await unlessAborted(this.browser(), signal);
    try {
      return await this.contextWithin(browser, options, signal);
    } catch (err) {
      signal.throwIfAborted();
      // A browser that did not answer in time is being given up on, not asked again.
      if (err instanceof BrowserFailure) throw err;
      if (!(await this.ends(browser))) throw unavailable((err as Error).message, err);
    }
    // The browser was on its way out, which it tells only once it is gone.
    const next = await unlessAborted(this.browser(), signal);
    try {
      return await this.contextWithin(next, options, signal);
    } catch (err) {
      signal.throwIfAborted();
      if (err instanceof BrowserFailure) throw err;
      throw unavailable((err as Error).message, err);
    }
  }

  /** {@link contextOf}, given up as soon as `caller` aborts or {@link OPENING_MS} have
   *  passed: a browser may answer late or never. A context that arrives afterwards is
   *  closed, and a browser that does not answer in the closing time is ended. */
  private async contextWithin(browser: Browser, options: ResolvedSessionOptions, caller: AbortSignal): Promise<BrowserContext> {
    const late = new AbortController();
    const disarm = this.ctx.clock.schedule(OPENING_MS, () =>
      late.abort(unavailable("The browser did not open a session in time.", undefined)),
    );
    const signal = AbortSignal.any([caller, late.signal]);
    const opening = this.contextOf(browser, options, signal);
    try {
      return await unlessAborted(opening, signal);
    } catch (err) {
      if (signal.aborted) {
        // With no session open nothing else would ever find this browser frozen.
        void closeOrKill(this.ctx, browser, () => opening.then((context) => context.close())).catch((failure: unknown) => {
          if (failure !== signal.reason) this.ctx.log.warn("A browser context given up on failed.", {}, { error: failure });
        });
      }
      throw err;
    } finally {
      disarm();
    }
  }

  private async contextOf(browser: Browser, options: ResolvedSessionOptions, signal: AbortSignal): Promise<BrowserContext> {
    const context = await browser.newContext({
      acceptDownloads: false,
      viewport: options.viewport,
      userAgent: options.userAgent,
      locale: options.locale,
      timezoneId: options.timeZone,
      extraHTTPHeaders: options.extraHeaders,
    });
    try {
      signal.throwIfAborted();
      if (this.proxy) await admit(context, this.proxy.admissionUrl);
      return await LocalContext.open(context, this.ctx, this.rules, this.egress, this.scripts);
    } catch (err) {
      await closeOrKill(this.ctx, browser, () => context.close()).catch((failure: unknown) =>
        this.ctx.log.warn("A browser context failed to close.", {}, { error: failure }),
      );
      throw err;
    }
  }

  /** Whether a browser that refused a context is ending. */
  private ends(browser: Browser): Promise<boolean> {
    if (!browser.isConnected()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const settle = (ended: boolean) => (): void => {
        disarm();
        browser.off("disconnected", gone);
        resolve(ended);
      };
      const gone = settle(true);
      const disarm = this.ctx.clock.schedule(ENDING_MS, settle(false));
      browser.on("disconnected", gone);
    });
  }

  /** Ends the browser and whatever is being started. */
  async stop(): Promise<void> {
    this.stopped.abort(new BrowserFailure({ type: "browserUnavailable" }, "The browser host is stopping."));
    // A start that failed raised its failure to whoever asked for it.
    const browser = await this.running?.catch(() => undefined);
    if (browser) await closeOrKill(this.ctx, browser, () => browser.close());
    await this.proxy?.stop();
    await this.scripts.stop();
  }

  /** The start belongs to the host, not to the session asking first: one that stops
   *  waiting leaves it to the next. */
  private browser(): Promise<Browser> {
    if (this.stopped.signal.aborted) return Promise.reject(this.stopped.signal.reason as Error);
    if (this.running) return this.running;
    const running = this.launch();
    this.running = running;
    const forget = (): void => {
      if (this.running === running) this.running = undefined;
    };
    running.then((browser) => {
      browser.on("disconnected", forget);
      if (!browser.isConnected()) forget();
    }, forget);
    return running;
  }

  private async launch(): Promise<Browser> {
    const { engine, source, rules, egress, ctx } = this;
    try {
      const library = await loadPlaywright(ctx);
      const options: LaunchOptions = {
        headless: true,
        // The application decides when it ends; Playwright would exit the process itself.
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      };
      if ("channel" in source) options.channel = source.channel;
      else if ("path" in source) options.executablePath = source.path;
      else {
        options.executablePath = await downloadedBrowser(library, DOWNLOADED_BUILDS[engine], source.directory, ctx, this.stopped.signal);
      }
      if (rules.restrict || egress.restrict) {
        this.proxy ??= await OriginProxy.start(rules, egress, ctx.log);
        options.proxy = { server: this.proxy.url, ...this.proxy.credentials };
        // WebRTC would reach peers beside the proxy.
        options.args = engine === "chromium" ? ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] : [];
        if (engine === "firefox") options.firefoxUserPrefs = { "media.peerconnection.enabled": false };
      }
      this.stopped.signal.throwIfAborted();
      return await library[engine].launch(options);
    } catch (err) {
      if (err instanceof BrowserFailure) throw err;
      throw unavailable(launchFailure(engine, source, err as Error), err);
    }
  }
}

/**
 * Have `context` give the proxy its credential before the session's first page exists. A
 * browser sends it only after being asked, and a WebSocket cannot be asked: Chromium
 * fails one that is a context's first connection, and in Firefox it ends this process.
 */
async function admit(context: PlaywrightContext, url: string): Promise<void> {
  const page = await context.newPage();
  await page.goto(url);
  await page.close();
}

function unavailable(message: string, cause: unknown): BrowserFailure {
  const failure = new BrowserFailure({ type: "browserUnavailable" }, message);
  failure.cause = cause;
  return failure;
}

/** What to put right for the browser to start, on one line. */
function launchFailure(engine: EngineName, source: BrowserSource, { message }: Error): string {
  const library = /error while loading shared libraries: ([^:\s]+)/.exec(message)?.[1];
  if (library) return `${engine} could not start: this machine lacks ${library}, which the browser needs.`;
  if ("channel" in source && /is not found|not supported/.test(message)) {
    return `${source.channel} is not installed on this machine; install it, or change \`executable\`.`;
  }
  if ("path" in source && /executable doesn't exist|ENOENT/i.test(message)) {
    return `No browser is at ${source.path}, which \`executable\` names.`;
  }
  return `${engine} could not start: ${message.split(/\r?\n/, 1)[0]!.replace(/^(?:[a-zA-Z]+\.)?[a-z][a-zA-Z]*: /, "")}`;
}

function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason as Error);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    void work.then(resolve, reject).then(() => signal.removeEventListener("abort", stop));
  });
}
