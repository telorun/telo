import { type ConsoleMessage, BrowserFailure, type OperationFailureReason, type TabState } from "@telorun/playwright";
import type { ConsoleMessage as PageMessage, Dialog, FileChooser, Page, Request, Response } from "playwright-core";
import type { EgressGate, Moment } from "./egress-gate.js";
import type { MainFrameNavigation } from "./main-frame-navigation.js";
import { type OriginRules, originRefusal } from "./origin-rules.js";
import { RecentEntries } from "./recent-entries.js";

/** How many console messages and requests a tab keeps. */
const KEPT_ENTRIES = 1000;
/** Longer texts and addresses are cut in the lists. */
export const LISTED_TEXT_LENGTH = 8192;
/** What a finished action is waited for: requests its page may still depend on. */
const AWAITED_RESOURCES = new Set(["document", "stylesheet", "script", "xhr", "fetch"]);

/** The document a tab shows. */
interface ShownDocument {
  /** The main-frame response that loaded it; null when none did. */
  response: Response | null;
  /** Entries up to these belong to earlier documents. */
  consoleBefore: number;
  requestsBefore: number;
}

/** A main-frame navigation that has not replaced the document yet. */
interface PendingNavigation {
  request: Request;
  requestsBefore: number;
  /** What it was begun by. */
  begunBy: Refusals;
}

/** What the page was refused since an action began. */
interface Refusals {
  since: Moment;
  last: BrowserFailure | undefined;
}

/** One page of a session, with what happened in it. */
export class Tab {
  readonly console = new RecentEntries<ConsoleMessage>(KEPT_ENTRIES);
  readonly requests = new RecentEntries<Request>(KEPT_ENTRIES);
  readonly finished = new WeakSet<Request>();
  document: ShownDocument = { response: null, consoleBefore: 0, requestsBefore: 0 };
  dialog: Dialog | undefined;
  chooser: FileChooser | undefined;
  /** An action a dialog interrupted; it goes on once the dialog is answered. */
  interrupted: { work: Promise<unknown>; activity: Activity } | undefined;
  private navigation: PendingNavigation | undefined;
  /** Navigations that replaced the document; one that failed loads nothing to wait for. */
  private navigations = 0;
  /** A navigation waited for in vain; its end may never be told. */
  private abandoned: object | undefined;
  /** The browser's own page for a failed navigation is still to come. */
  private errorPageDue = false;
  private committed = false;
  private refusals: Refusals;
  private readonly inFlight = new Set<Request>();
  private lastTitle = "";
  private readonly watchers = new Set<() => void>();

  constructor(
    readonly id: string,
    readonly page: Page,
    private readonly rules: OriginRules,
    private readonly egress: EgressGate,
    private readonly mainFrame: MainFrameNavigation,
  ) {
    this.refusals = { since: egress.now(), last: undefined };
    mainFrame.onEnded(() => this.change(() => {}));
    page.on("console", (message) => this.log(consoleEntry(message)));
    page.on("pageerror", (error) => this.log({ level: "error", text: error.message, url: null, line: null }));
    page.on("request", (request) => this.requested(request));
    page.on("requestfinished", (request) => this.ended(request));
    page.on("requestfailed", (request) => this.ended(request));
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) this.navigated();
    });
    page.on("domcontentloaded", () => this.loaded());
    page.on("dialog", (dialog) => this.change(() => (this.dialog = dialog)));
    page.on("dialogclosed", (dialog) =>
      this.change(() => {
        if (this.dialog === dialog) this.dialog = undefined;
      }),
    );
    page.on("filechooser", (chooser) => this.change(() => (this.chooser = chooser)));
    page.on("close", () => this.change(() => {}));
  }

  /** Take over the requests a new window sent before its page was known, `ended` those
   *  that are done; its first document may be shown already. */
  begun(requests: ReadonlyArray<{ request: Request; ended: boolean }>): void {
    for (const { request, ended } of requests) {
      this.requested(request);
      if (ended) this.ended(request);
    }
    this.navigated();
    if (!this.committed) return;
    this.page.waitForLoadState("domcontentloaded", { timeout: 0 }).then(
      () => (this.committed = false),
      // The window closed first.
      () => undefined,
    );
  }

  failure(reason: OperationFailureReason, message: string): BrowserFailure {
    return new BrowserFailure({ type: "operation", reason, tab: this.id }, message);
  }

  /** Resolves once `held` is, which is judged at every event of the page, or once
   *  `signal` aborts. */
  until(held: () => boolean, signal: AbortSignal): Promise<void> {
    if (held() || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const leave = (): void => {
        this.watchers.delete(judge);
        signal.removeEventListener("abort", leave);
        resolve();
      };
      const judge = (): void => {
        if (held()) leave();
      };
      this.watchers.add(judge);
      signal.addEventListener("abort", leave, { once: true });
    });
  }

  /** `work`, or undefined as soon as the page stops running scripts under it. */
  async whileRunning<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
    const done = new AbortController();
    try {
      return await Promise.race([work, this.until(() => this.idle, AbortSignal.any([signal, done.signal])).then(() => undefined)]);
    } finally {
      done.abort();
    }
  }

  /** What the page starts from here on, to be waited for by {@link Activity.settled}. */
  activity(): Activity {
    const navigations = this.navigations;
    const before = this.requests.last;
    const refusals: Refusals = { since: this.egress.now(), last: undefined };
    this.refusals = refusals;
    return {
      settled: async (signal) => {
        const started = new Set(
          this.requests
            .page(before, KEPT_ENTRIES, (request) => this.inFlight.has(request) && AWAITED_RESOURCES.has(request.resourceType()))
            .entries.map(({ value }) => value),
        );
        await this.until(
          () => this.idle || (!this.navigating && ![...started].some((request) => this.inFlight.has(request))),
          signal,
        );
        if (signal.aborted) {
          this.abandoned = this.mainFrame.pending();
          this.errorPageDue = false;
        }
        if (!this.idle && !signal.aborted && this.navigations !== navigations) {
          await this.whileRunning(this.page.waitForLoadState("load", { timeout: 0, signal }), signal);
        }
      },
      refusal: () => {
        // Its end may be told after the failure of whoever waited for it.
        if (this.navigation?.begunBy === refusals) this.judge(this.navigation);
        return refusals.last;
      },
    };
  }

  /** The page is on its way to another document. */
  get navigating(): boolean {
    const pending = this.mainFrame.pending();
    return this.navigation !== undefined || this.errorPageDue || (pending !== undefined && pending !== this.abandoned);
  }

  /** The page runs no script: it is closed, or a dialog blocks it. */
  get idle(): boolean {
    return this.page.isClosed() || this.dialog !== undefined;
  }

  /** The tab as answers describe it, with its last known title when the page does not
   *  give one before `signal` aborts. */
  async state(signal: AbortSignal): Promise<TabState> {
    if (!this.idle) this.lastTitle = (await this.whileRunning(this.title(), signal)) ?? this.lastTitle;
    return { tab: this.id, url: this.page.url() || "about:blank", title: this.lastTitle };
  }

  /** Undefined when the document went, or a dialog opened, while it was read. */
  private async title(): Promise<string | undefined> {
    try {
      return await this.page.title();
    } catch (err) {
      if (this.idle || isDocumentGone(err)) return undefined;
      throw err;
    }
  }

  private log(entry: ConsoleMessage): void {
    this.console.add({ ...entry, text: entry.text.slice(0, LISTED_TEXT_LENGTH), url: entry.url?.slice(0, LISTED_TEXT_LENGTH) ?? null });
  }

  private requested(request: Request): void {
    const requestsBefore = this.requests.last;
    this.requests.add(request);
    this.inFlight.add(request);
    if (request.isNavigationRequest() && request.frame() === this.page.mainFrame()) {
      const first = request.redirectedFrom() !== null && this.navigation ? this.navigation.requestsBefore : requestsBefore;
      this.navigation = { request, requestsBefore: first, begunBy: this.refusals };
      this.errorPageDue = false;
      if (!this.rules.permits(request.url())) this.refusals.last = originRefusal(request.url());
    }
    this.change(() => {});
  }

  private ended(request: Request): void {
    this.change(() => {
      this.finished.add(request);
      this.inFlight.delete(request);
      const failure = request.failure();
      if (this.navigation?.request !== request || !failure) return;
      this.judge(this.navigation);
      this.navigation = undefined;
      this.errorPageDue = showsErrorPage(failure.errorText);
    });
  }

  /** Record the refused connection a navigation that did not replace the document met, if any. */
  private judge({ request, begunBy }: PendingNavigation): void {
    const url = request.url();
    if (this.rules.permits(url) && this.egress.refusedSince(url, begunBy.since)) begunBy.last = egressRefusal(url);
  }

  /** The main frame's address changed: a new document, or a move within the shown one. */
  private navigated(): void {
    if (this.page.url().startsWith("chrome-error:")) this.change(() => (this.errorPageDue = false));
    const { navigation } = this;
    if (!navigation || withoutFragment(navigation.request.url()) !== withoutFragment(this.page.url())) return;
    this.change(() => {
      this.show(navigation.request.existingResponse(), navigation.requestsBefore);
      this.committed = true;
      this.navigations++;
      this.navigation = undefined;
    });
  }

  /** Every new document gets here, one with no request of its own too. */
  private loaded(): void {
    if (!this.committed) this.show(null, this.requests.last);
    this.committed = false;
  }

  private show(response: Response | null, requestsBefore: number): void {
    this.document = { response, consoleBefore: this.console.last, requestsBefore };
    this.chooser = undefined;
  }

  private change(apply: () => void): void {
    apply();
    for (const watcher of [...this.watchers]) watcher();
  }
}

export interface Activity {
  /** Resolves when the navigation and the requests begun since have ended, a dialog
   *  blocks the page, or `signal` aborts. */
  settled(signal: AbortSignal): Promise<void>;
  /** Why a main-frame navigation begun since was refused, by its origin or its address. */
  refusal(): BrowserFailure | undefined;
}

function egressRefusal(url: string): BrowserFailure {
  return new BrowserFailure(
    // Userinfo goes before the cut: one cut through it would leave text that is no URL.
    { type: "egressDenied", url: url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, "$1***@").slice(0, LISTED_TEXT_LENGTH) },
    `A connection to '${new URL(url).hostname}' is not admitted by the host's egress list.`,
  );
}

/** Chromium shows its own page for a navigation that failed so, a moment after reporting it. */
export function showsErrorPage(failure: string): boolean {
  return /net::(?!ERR_ABORTED)/.test(failure);
}

/** The document an evaluation ran in was replaced under it. */
export function isDocumentGone(err: unknown): boolean {
  return err instanceof Error && /context was destroyed|because the page is navigating|frame was detached/i.test(err.message);
}

function withoutFragment(url: string): string {
  return url.split("#", 1)[0]!;
}

function consoleEntry(message: PageMessage): ConsoleMessage {
  const { url, lineNumber } = message.location();
  return { level: levelOf(message.type()), text: message.text(), url: url || null, line: url ? lineNumber + 1 : null };
}

function levelOf(type: string): ConsoleMessage["level"] {
  switch (type) {
    case "error":
    case "assert":
      return "error";
    case "warning":
      return "warning";
    case "debug":
    case "verbose":
    case "trace":
    case "clear":
    case "startGroup":
    case "startGroupCollapsed":
    case "endGroup":
    case "profile":
    case "profileEnd":
      return "debug";
    default:
      return "info";
  }
}
