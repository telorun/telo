import {
  type BrowserContext,
  BrowserFailure,
  type DriverCall,
  type DriverInputs,
  type OperationName,
  type OperationOutput,
  type TabEntry,
  type TabState,
} from "@telorun/playwright";
import type { ResourceContext } from "@telorun/sdk";
import { randomBytes } from "node:crypto";
import type { BrowserContext as PlaywrightContext, Page, Request } from "playwright-core";
import { closeOrKill } from "./browser-closing.js";
import { Deadline } from "./deadline.js";
import type { EgressGate } from "./egress-gate.js";
import { mainFrameNavigation } from "./main-frame-navigation.js";
import { isHttpUrl, type OriginRules, originRefusal } from "./origin-rules.js";
import { PageCall, type PageOperation } from "./page-operations.js";
import type { ScriptRunner } from "./script-runner.js";
import { listConsole, listRequests, readRequest } from "./tab-listings.js";
import { Tab } from "./tab.js";

/** A reference as a snapshot prints it, `f1e12` inside a frame. */
const SNAPSHOT_REF = /^(f\d+)?e\d+$/;
/** How long naming the tabs waits for a page that does not answer. */
const TITLE_MS = 5_000;
/** How long the browser has to open the tab that replaces the last one. */
const REPLACING_MS = 30_000;
/** Inputs that name an element. */
const TARGETS = ["target", "startTarget", "endTarget"] as const;
/** Operations a dialog does not stand in the way of. */
const BESIDE_DIALOGS = new Set<OperationName>([
  "handle-dialog",
  "open-tab",
  "close-tab",
  "select-tab",
  "list-tabs",
  "list-console-messages",
  "list-network-requests",
  "get-network-request",
]);

/** Anything an operation's inputs may name that this class reads. */
interface NamedInputs {
  tab?: string;
  url?: string;
  target?: string;
  fields?: Array<{ target: string }>;
}

/** One session's browser context: its tabs in the order they were created. */
export class LocalContext implements BrowserContext {
  /** Binds a list cursor to this browser context. */
  private readonly lifetime = randomBytes(6).toString("base64url");
  private readonly tabsInOrder: Tab[] = [];
  private selected: Tab | undefined;
  private created = 0;
  /** A blank tab is being opened because the last one went. */
  private replacement: Promise<unknown> | undefined;
  private readonly ended = new AbortController();
  private lost: (() => void) | undefined;
  /** Requests of new windows whose page is not known yet, and whether each has ended. */
  private readonly early = new Map<Request, boolean>();

  private constructor(
    private readonly context: PlaywrightContext,
    private readonly ctx: Pick<ResourceContext, "clock" | "log">,
    private readonly rules: OriginRules,
    private readonly egress: EgressGate,
    private readonly scripts: ScriptRunner,
  ) {
    context.on("page", (page) => this.adopt(page));
    context.on("request", (request) => {
      if (request.serviceWorker() === null && !pageOf(request)) this.early.set(request, false);
    });
    const ended = (request: Request): void => {
      if (this.early.has(request)) this.early.set(request, true);
    };
    context.on("requestfinished", ended);
    context.on("requestfailed", ended);
    context.on("close", () => this.end("The browser ended."));
  }

  static async open(
    context: PlaywrightContext,
    ctx: Pick<ResourceContext, "clock" | "log">,
    rules: OriginRules,
    egress: EgressGate,
    scripts: ScriptRunner,
  ): Promise<LocalContext> {
    const opened = new LocalContext(context, ctx, rules, egress, scripts);
    await context.newPage();
    return opened;
  }

  async tabs(): Promise<TabEntry[]> {
    await this.replacement;
    if (this.ended.signal.aborted) throw this.ended.signal.reason;
    const elapsed = new AbortController();
    const disarm = this.ctx.clock.schedule(TITLE_MS, () => elapsed.abort());
    try {
      return await Promise.all(
        this.tabsInOrder.map(async (tab) => ({ ...(await tab.state(elapsed.signal)), selected: tab === this.selected })),
      );
    } catch (err) {
      if (this.ended.signal.aborted) throw this.ended.signal.reason;
      if (this.context.browser()?.isConnected() === false) throw gone("The browser ended.");
      // Only a title is asked of a page here.
      throw new BrowserFailure(
        { type: "operation", reason: "other", tab: null },
        `The tabs could not be named: ${(err as Error).message.split(/\r?\n/, 1)[0]}`,
      );
    } finally {
      disarm();
      elapsed.abort();
    }
  }

  resolve<O extends OperationName>(operation: O, inputs: DriverInputs<O>, call: DriverCall): Promise<DriverInputs<O>> {
    return this.within(call, async (deadline) => {
      const named = inputs as NamedInputs;
      if (named.url !== undefined && (!isHttpUrl(named.url) || !this.rules.permits(named.url))) {
        throw originRefusal(named.url);
      }
      if (operation === "open-tab" || operation === "list-tabs") return inputs;
      const tab = this.tab(named.tab);
      if (tab.dialog && !BESIDE_DIALOGS.has(operation)) {
        throw tab.failure("dialogOpen", `A ${tab.dialog.type()} dialog blocks the page; answer it first.`);
      }
      if (operation === "handle-dialog" && !tab.dialog) throw tab.failure("noDialog", "No dialog is open.");
      if (operation === "upload-files" && named.target === undefined && !tab.chooser) {
        throw tab.failure("noFileChooser", "No file chooser is open.");
      }
      return { ...(await deadline.within(resolveTargets(tab, inputs))), tab: tab.id };
    });
  }

  perform<O extends OperationName>(operation: O, inputs: DriverInputs<O>, call: DriverCall): Promise<OperationOutput<O>> {
    return this.within(call, async (deadline) => {
      const output = await this.do(operation as OperationName, inputs as DriverInputs<OperationName>, deadline);
      await this.settleWindows(deadline);
      return output as OperationOutput<O>;
    });
  }

  onLost(listener: () => void): void {
    this.lost = listener;
  }

  async close(): Promise<void> {
    this.lost = undefined;
    this.end("The browser context was closed.");
    try {
      await this.closeContext();
    } catch (err) {
      // It went with its browser, which is all a close is for.
      if (!/has been closed/.test((err as Error).message)) throw err;
    }
  }

  private closeContext(): Promise<void> {
    return closeOrKill(this.ctx, this.context.browser()!, () => this.context.close());
  }

  private async do(operation: OperationName, inputs: DriverInputs<OperationName>, deadline: Deadline): Promise<unknown> {
    if (operation === "list-tabs") return { tabs: await deadline.within(this.tabs()) };
    if (operation === "open-tab") return this.openTab((inputs as NamedInputs).url, deadline);
    const tab = await this.awaitTab((inputs as NamedInputs).tab, deadline);
    switch (operation) {
      case "select-tab":
        this.selected = tab;
        return this.stateOf(tab, deadline);
      case "close-tab":
        await deadline.within(tab.page.close());
        await deadline.within(this.replacement ?? Promise.resolve());
        return this.stateOf(this.selected!, deadline);
      case "list-console-messages":
        return listConsole(tab, this.lifetime, inputs as DriverInputs<"list-console-messages">);
      case "list-network-requests":
        return listRequests(tab, this.lifetime, inputs as DriverInputs<"list-network-requests">);
      case "get-network-request":
        return deadline.within(readRequest(tab, inputs as DriverInputs<"get-network-request">));
      default: {
        const answer = await new PageCall(tab, deadline, this.ctx.clock, this.scripts).run(operation as PageOperation, inputs as DriverInputs<PageOperation>);
        // The step closed its own tab: the answer is the one selected instead.
        return tab.page.isClosed() ? { ...(answer as object), ...(await this.survivorState(deadline)) } : answer;
      }
    }
  }

  private async openTab(url: string | undefined, deadline: Deadline): Promise<unknown> {
    const page = await deadline.within(this.context.newPage());
    const tab = this.tabsInOrder.find((candidate) => candidate.page === page)!;
    this.selected = tab;
    if (url === undefined) return this.stateOf(tab, deadline);
    return new PageCall(tab, deadline, this.ctx.clock, this.scripts).run("navigate", { url });
  }

  /** The tab selected after a step closed its own. The step is done, so this cannot
   *  overrun: a title not given in {@link TITLE_MS} is left as last known. */
  private async survivorState(deadline: Deadline): Promise<TabState> {
    await deadline.within(this.replacement ?? Promise.resolve());
    const elapsed = new AbortController();
    const disarm = this.ctx.clock.schedule(TITLE_MS, () => elapsed.abort());
    try {
      return await deadline.within(this.selected!.state(AbortSignal.any([elapsed.signal, deadline.signal])));
    } finally {
      disarm();
    }
  }

  private stateOf(tab: Tab, deadline: Deadline): Promise<TabState> {
    return deadline.within(tab.state(deadline.signal));
  }

  /** A window the step opened is a tab before the step answers, so the next call finds it. */
  private async settleWindows(deadline: Deadline): Promise<void> {
    if (this.early.size === 0) return;
    deadline.met();
    const elapsed = new AbortController();
    const disarm = this.ctx.clock.schedule(TITLE_MS, () => elapsed.abort());
    try {
      await deadline.within(this.windowsKnown(elapsed.signal));
    } finally {
      disarm();
      this.early.clear();
    }
  }

  private windowsKnown(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const arrived = (): void => {
        if (this.early.size > 0 && !signal.aborted) return;
        this.context.off("page", arrived);
        resolve();
      };
      this.context.on("page", arrived);
      signal.addEventListener("abort", arrived, { once: true });
    });
  }

  private async within<T>(call: DriverCall, work: (deadline: Deadline) => Promise<T>): Promise<T> {
    const deadline = new Deadline(this.ctx.clock, call, this.ended.signal);
    try {
      await deadline.within(this.replacement ?? Promise.resolve());
      deadline.signal.throwIfAborted();
      return await work(deadline);
    } catch (err) {
      // A page's failure and the news of its browser's end race each other.
      if (this.ended.signal.aborted) throw this.ended.signal.reason;
      if (this.context.browser()?.isConnected() === false) throw gone("The browser ended.");
      throw err;
    } finally {
      deadline.dispose();
    }
  }

  private tab(id: string | undefined): Tab {
    const tab = id === undefined ? this.selected : this.tabsInOrder.find((candidate) => candidate.id === id);
    if (!tab) throw new BrowserFailure({ type: "operation", reason: "tabNotFound", tab: id ?? null }, `The session has no tab ${id}.`);
    return tab;
  }

  /** The tab a call names. A replayed call may be sooner than the window it names. */
  private async awaitTab(id: string | undefined, deadline: Deadline): Promise<Tab> {
    const known = (): Tab | undefined => (id === undefined ? this.selected : this.tabsInOrder.find((tab) => tab.id === id));
    if (known() || this.wasCreated(id)) return this.tab(id);
    let arrived = (): void => {};
    try {
      await deadline.awaiting(
        "tabNotFound",
        `The session has no tab ${id}.`,
        new Promise<void>((resolve) => {
          arrived = () => {
            if (known()) resolve();
          };
          this.context.on("page", arrived);
        }),
      );
    } finally {
      this.context.off("page", arrived);
    }
    return this.tab(id);
  }

  private wasCreated(id: string | undefined): boolean {
    return id === undefined || Number(id.slice(1)) <= this.created;
  }

  private adopt(page: Page): void {
    const tab = new Tab(`t${++this.created}`, page, this.rules, this.egress, mainFrameNavigation(page));
    this.tabsInOrder.push(tab);
    this.selected ??= tab;
    const begun = [...this.early].filter(([request]) => pageOf(request) === page);
    for (const [request] of begun) this.early.delete(request);
    if (begun.length > 0) tab.begun(begun.map(([request, ended]) => ({ request, ended })));
    page.on("close", () => this.remove(tab));
    // A crashed page answers nothing any more; its session starts over in a new context.
    page.on("crash", () => this.discard("A page of the session crashed."));
  }

  private remove(tab: Tab): void {
    const at = this.tabsInOrder.indexOf(tab);
    this.tabsInOrder.splice(at, 1);
    if (this.selected !== tab) return;
    this.selected = this.tabsInOrder[at] ?? this.tabsInOrder[at - 1];
    if (this.selected || this.ended.signal.aborted) return;
    // A frozen browser never answers; closing the context ends it, which settles this.
    const disarm = this.ctx.clock.schedule(REPLACING_MS, () => this.discard("The browser did not open a tab in time."));
    this.replacement = this.context
      .newPage()
      .then(
        () => (this.replacement = undefined),
        // The last tab closed because its browser is ending.
        () => this.end("The browser ended."),
      )
      .finally(disarm);
  }

  /** End a context that cannot go on, and close it. */
  private discard(message: string): void {
    this.end(message);
    this.closeContext().catch((err: unknown) => this.ctx.log.warn("A browser context failed to close.", {}, { error: err }));
  }

  private end(message: string): void {
    if (this.ended.signal.aborted) return;
    this.ended.abort(gone(message));
    this.lost?.();
  }
}

function gone(message: string): BrowserFailure {
  return new BrowserFailure({ type: "browserUnavailable" }, message);
}

/** The page a request belongs to; reading the frame of one whose page is not known yet
 *  throws. */
function pageOf(request: Request): Page | undefined {
  try {
    return request.frame().page();
  } catch {
    return undefined;
  }
}

/** `inputs` with every snapshot reference as a locator that finds its element again after
 *  the page is loaded anew. */
async function resolveTargets<T extends object>(tab: Tab, inputs: T): Promise<T> {
  const resolved = { ...inputs } as Record<string, unknown>;
  for (const name of TARGETS) {
    if (typeof resolved[name] === "string") resolved[name] = await locatorOf(tab, resolved[name]);
  }
  if (Array.isArray(resolved.fields)) {
    resolved.fields = await Promise.all(
      (resolved.fields as Array<{ target: string }>).map(async (field) => ({ ...field, target: await locatorOf(tab, field.target) })),
    );
  }
  return resolved as T;
}

async function locatorOf(tab: Tab, target: string): Promise<string> {
  if (!SNAPSHOT_REF.test(target)) return target;
  try {
    const locator = await tab.page.getByRef(target).normalize();
    // Untyped, and what Playwright's own tools read a locator's selector with.
    return (locator as unknown as { selectorForQuery(): string }).selectorForQuery();
  } catch (err) {
    if (!/No element matching/.test((err as Error).message)) throw err;
    throw new BrowserFailure({ type: "snapshotRefStale", target }, `${target} is not in the tab's latest snapshot.`);
  }
}
