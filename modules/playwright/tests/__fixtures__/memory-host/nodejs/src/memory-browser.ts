import {
  type BrowserContext,
  type BrowserDriver,
  BrowserFailure,
  type DriverCall,
  type DriverInputs,
  type OperationFailureReason,
  type OperationName,
  type OperationOutput,
  type ResolvedSessionOptions,
  type TabEntry,
  type TabState,
  type UploadedFile,
} from "@telorun/playwright";
import { type Clock, celDurationFromNanos } from "@telorun/sdk";

export interface MemoryElement {
  /** The locator naming it. */
  target: string;
  text?: string;
  /** Where a click leads. */
  href?: string;
}

export interface MemoryPage {
  title?: string;
  text?: string;
  elements?: MemoryElement[];
  /** 200 when omitted. */
  status?: number;
  headers?: Record<string, string>;
  /** Values `evaluate` and `run-code` answer, by the exact code. */
  scripts?: Record<string, unknown>;
  /** What a script that is not in {@link scripts} throws. */
  scriptFailure?: string;
  console?: Array<{ level: "error" | "warning" | "info" | "debug"; text: string }>;
  /** The document never arrives. */
  hangs?: boolean;
  /** A dialog stands over the page, so its tree cannot be read. */
  dialog?: boolean;
  /** The address the page's script puts in the tab once loaded, as `history.pushState` does. */
  pushes?: string;
  /** The document arrives with no response, as one drawn by a script does. */
  withoutResponse?: boolean;
}

/** One thing a page saw done to it. */
export interface PerformedStep {
  operation: OperationName;
  inputs: Record<string, unknown>;
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * The web as the memory browsers see it: its pages, which a test may change between
 * calls, and every step a page has seen, whichever browser performed it.
 */
export class MemoryWeb {
  readonly performed: PerformedStep[] = [];
  /** Options of every context opened, in order. */
  readonly opened: ResolvedSessionOptions[] = [];
  private readonly gates = new Map<OperationName | "tabs", { reached(): void; open: Promise<void> }>();

  constructor(readonly pages: Record<string, MemoryPage>) {}

  operations(): OperationName[] {
    return this.performed.map(({ operation }) => operation);
  }

  /** Hold the next `operation` in the page after it took effect, or the next naming of
   *  the tabs: `reached` resolves once it is there, `release` lets it go on. */
  hold(operation: OperationName | "tabs"): { reached: Promise<void>; release(): void } {
    let reached!: () => void;
    let release!: () => void;
    const arrival = new Promise<void>((resolve) => (reached = resolve));
    this.gates.set(operation, { reached, open: new Promise<void>((resolve) => (release = resolve)) });
    return { reached: arrival, release };
  }

  async pass(operation: OperationName | "tabs"): Promise<void> {
    const gate = this.gates.get(operation);
    if (!gate) return;
    this.gates.delete(operation);
    gate.reached();
    await gate.open;
  }
}

export class MemoryBrowser implements BrowserDriver {
  private readonly contexts = new Set<MemoryContext>();
  /** Set while no browser can be started. */
  unavailable = false;

  constructor(
    private readonly web: MemoryWeb,
    private readonly clock: Clock,
    readonly engine = "memory",
    private readonly allowedOrigins?: readonly string[],
  ) {}

  /** Contexts open now. */
  get open(): number {
    return this.contexts.size;
  }

  async openContext(options: ResolvedSessionOptions): Promise<BrowserContext> {
    if (this.unavailable) throw new BrowserFailure({ type: "browserUnavailable" }, "No browser is installed.");
    this.web.opened.push(options);
    const context = new MemoryContext(this.web, this.clock, this.allowedOrigins, () => this.contexts.delete(context));
    this.contexts.add(context);
    return context;
  }

  /** The browser process dies with everything in it. */
  crash(): void {
    for (const context of [...this.contexts]) context.crash();
  }
}

interface Tab {
  id: string;
  /** The address the tab shows. */
  url: string;
  /** The addresses its documents were loaded from, the shown one's last. */
  history: string[];
  /** Locators by reference, of the latest snapshot. */
  refs: Map<string, string>;
  fields: Map<string, string>;
}

const REF = /^e\d+$/;

class MemoryContext implements BrowserContext {
  private readonly all: Tab[] = [];
  private selected = "";
  private created = 0;
  private refs = 0;
  private readonly gone = new AbortController();
  private lost = (): void => {};

  constructor(
    private readonly web: MemoryWeb,
    private readonly clock: Clock,
    private readonly allowedOrigins: readonly string[] | undefined,
    private readonly leave: () => void,
  ) {
    this.create("about:blank");
  }

  async tabs(): Promise<TabEntry[]> {
    await this.web.pass("tabs");
    if (this.gone.signal.aborted) throw new BrowserFailure({ type: "browserUnavailable" }, "The browser ended.");
    return this.all.map((tab) => ({ ...this.state(tab), selected: tab.id === this.selected }));
  }

  async resolve<O extends OperationName>(operation: O, inputs: DriverInputs<O>): Promise<DriverInputs<O>> {
    const { url } = inputs as { url?: string };
    if (url !== undefined) this.assertAllowed(url);
    if (operation === "open-tab" || operation === "list-tabs") return inputs;
    const tab = this.tab((inputs as { tab?: string }).tab);
    const { target } = inputs as { target?: string };
    if (target === undefined || !REF.test(target)) return { ...inputs, tab: tab.id };
    const locator = tab.refs.get(target);
    if (locator === undefined) throw new BrowserFailure({ type: "snapshotRefStale", target }, `No reference ${target}.`);
    return { ...inputs, tab: tab.id, target: locator };
  }

  async perform<O extends OperationName>(
    operation: O,
    inputs: DriverInputs<O>,
    call: DriverCall,
  ): Promise<OperationOutput<O>> {
    this.web.performed.push({ operation, inputs: inputs as Record<string, unknown> });
    const aborted = AbortSignal.any([call.signal, this.gone.signal]);
    const output = await settledBefore(
      aborted,
      this.do(operation, inputs as Record<string, never>, call, aborted).then(async (answer) => {
        await this.web.pass(operation);
        return answer;
      }),
    );
    return output as OperationOutput<O>;
  }

  onLost(listener: () => void): void {
    this.lost = listener;
  }

  async close(): Promise<void> {
    this.leave();
    this.gone.abort();
  }

  crash(): void {
    this.leave();
    this.lost();
    this.gone.abort();
  }

  private async do(operation: OperationName, inputs: Inputs, call: DriverCall, aborted: AbortSignal): Promise<unknown> {
    if (operation === "list-tabs") return { tabs: await this.tabs() };
    if (operation === "open-tab") {
      const tab = this.create("about:blank");
      this.selected = tab.id;
      if (inputs.url) await this.load(tab, inputs.url, call, aborted);
      return this.state(tab);
    }
    const tab = this.tab(inputs.tab);
    const page = this.page(tab);
    switch (operation) {
      case "navigate":
        await this.load(tab, inputs.url!, call, aborted);
        break;
      case "navigate-back":
        if (tab.history.length > 1) tab.history.pop();
        this.show(tab, tab.history[tab.history.length - 1]!);
        break;
      case "click": {
        const { href } = this.element(tab, inputs.target!);
        if (href) await this.load(tab, href, call, aborted);
        break;
      }
      case "type-text":
        this.element(tab, inputs.target!);
        tab.fields.set(inputs.target!, inputs.text!);
        break;
      case "fill-form":
        for (const field of inputs.fields!) {
          this.element(tab, field.target);
          tab.fields.set(field.target, field.value);
        }
        break;
      case "hover":
      case "select-option":
      case "drop":
        this.element(tab, inputs.target!);
        break;
      case "drag":
        this.element(tab, inputs.startTarget!);
        this.element(tab, inputs.endTarget!);
        break;
      case "upload-files":
        if (!inputs.target) throw this.failure("noFileChooser", tab, "No file chooser is open.");
        this.element(tab, inputs.target);
        tab.fields.set(inputs.target, (inputs.files ?? []).map(({ name }) => name).join(","));
        break;
      case "handle-dialog":
        throw this.failure("noDialog", tab, "No dialog is open.");
      case "wait-for":
        if (inputs.time !== undefined) await this.elapse(inputs.time * 1000, aborted);
        if (inputs.text !== undefined && !`${page.text ?? ""}`.includes(inputs.text)) {
          await this.overrun(tab, call, aborted, "The text did not appear.");
        }
        break;
      case "evaluate":
      case "run-code": {
        const code = (inputs.function ?? inputs.code)!;
        if (!page.scripts || !(code in page.scripts)) throw this.failure("scriptFailed", tab, page.scriptFailure ?? "The script failed.");
        return { ...this.state(tab), value: page.scripts[code] };
      }
      case "select-tab":
        this.selected = tab.id;
        break;
      case "close-tab":
        this.remove(tab);
        return this.state(this.tab(undefined));
      case "press-key":
      case "resize-viewport":
      case "emulate-media":
        break;
      default:
        return this.read(operation, tab, page, inputs);
    }
    return this.state(tab);
  }

  private read(operation: OperationName, tab: Tab, page: MemoryPage, inputs: Inputs): unknown {
    switch (operation) {
      case "get-content": {
        const url = this.loadedFrom(tab);
        return {
          ...this.state(tab),
          html: this.html(tab, page),
          response:
            url === "about:blank" || page.withoutResponse
              ? null
              : { url, status: page.status ?? 200, headers: page.headers ?? { "content-type": "text/html" } },
        };
      }
      case "take-snapshot":
        if (page.dialog) throw this.failure("dialogOpen", tab, "A dialog is open.");
        return { ...this.state(tab), snapshot: this.snapshot(tab, page, () => true) };
      case "find-elements": {
        const matches = ({ text }: MemoryElement): boolean => (text ?? "").includes(inputs.text ?? "");
        return {
          ...this.state(tab),
          total: (page.elements ?? []).filter(matches).length,
          snapshot: this.snapshot(tab, page, matches),
        };
      }
      case "take-screenshot":
        return { content: Uint8Array.from(PNG), mediaType: "image/png" };
      case "list-console-messages": {
        const messages = (page.console ?? []).map(({ level, text }) => ({ level, text, url: tab.url, line: null }));
        const { entries, next } = this.pageOf(tab, messages, inputs);
        return { messages: entries, next };
      }
      case "list-network-requests": {
        const { entries, next } = this.pageOf(tab, this.requests(tab), inputs);
        return { requests: entries, next };
      }
      case "get-network-request": {
        const request = this.requests(tab)[inputs.index! - 1];
        if (!request) throw this.failure("requestNotFound", tab, `The tab sent no request ${inputs.index}.`);
        const all = inputs.part === undefined;
        return {
          ...request,
          duration: celDurationFromNanos(12_000_000n),
          requestHeaders: all || inputs.part === "request-headers" ? { accept: "text/html" } : null,
          responseHeaders: all || inputs.part === "response-headers" ? { "content-type": "text/html" } : null,
          requestBody: null,
          responseBody:
            all || inputs.part === "response-body" ? new TextEncoder().encode(this.html(tab, this.page(tab))) : null,
        };
      }
      default:
        throw new Error(`The memory browser does not read '${operation}'.`);
    }
  }

  private pageOf<T>(tab: Tab, entries: T[], { cursor, limit }: Inputs): { entries: T[]; next: string | null } {
    const [owner, at = "0"] = cursor?.split(":") ?? [tab.id];
    if (owner !== tab.id) throw this.failure("cursorInvalid", tab, "The cursor is another tab's.");
    const from = Number(at);
    const to = from + (limit ?? entries.length);
    return { entries: entries.slice(from, to), next: to < entries.length ? `${tab.id}:${to}` : null };
  }

  private requests(tab: Tab): Array<Record<string, unknown>> {
    return tab.history
      .filter((url) => url !== "about:blank")
      .map((url, at) => ({
        index: at + 1,
        method: "GET",
        url,
        resourceType: "document",
        status: this.web.pages[url]?.status ?? 200,
        failure: null,
      }));
  }

  private html(tab: Tab, page: MemoryPage): string {
    const fields = [...tab.fields].map(([target, value]) => `<input data-target="${target}" value="${value}">`);
    return `<html><head><title>${page.title ?? ""}</title></head><body>${page.text ?? ""}${fields.join("")}</body></html>`;
  }

  private snapshot(tab: Tab, page: MemoryPage, wanted: (element: MemoryElement) => boolean): string {
    tab.refs.clear();
    return (page.elements ?? [])
      .filter(wanted)
      .map(({ target, text }) => {
        const ref = `e${++this.refs}`;
        tab.refs.set(ref, target);
        return `- "${text ?? target}" [ref=${ref}]`;
      })
      .join("\n");
  }

  private async load(tab: Tab, url: string, call: DriverCall, aborted: AbortSignal): Promise<void> {
    const page = this.web.pages[url];
    if (!page) throw this.failure("navigationFailed", tab, `net::ERR_NAME_NOT_RESOLVED at ${url}`);
    if (page.hangs) await this.overrun(tab, call, aborted, "The page did not load in time.");
    tab.history.push(url);
    this.show(tab, url);
    tab.refs.clear();
    tab.fields.clear();
  }

  /** The tab's address once the document from `url` is shown. */
  private show(tab: Tab, url: string): void {
    tab.url = this.web.pages[url]?.pushes ?? url;
  }

  private loadedFrom(tab: Tab): string {
    return tab.history[tab.history.length - 1]!;
  }

  private async overrun(tab: Tab, { timeoutMs }: DriverCall, aborted: AbortSignal, cause: string): Promise<never> {
    await this.elapse(timeoutMs, aborted);
    throw this.failure("timeout", tab, cause);
  }

  private elapse(ms: number, aborted: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const disarm = this.clock.schedule(ms, resolve);
      aborted.addEventListener("abort", disarm, { once: true });
    });
  }

  private assertAllowed(url: string): void {
    const { origin } = new URL(url);
    if (this.allowedOrigins && !this.allowedOrigins.includes(origin)) {
      throw new BrowserFailure({ type: "originRefused", origin }, `${origin} is not allowed.`);
    }
  }

  private create(url: string): Tab {
    const tab = { id: `t${++this.created}`, url, history: [url], refs: new Map(), fields: new Map() };
    this.all.push(tab);
    if (!this.selected) this.selected = tab.id;
    return tab;
  }

  private remove(tab: Tab): void {
    const at = this.all.indexOf(tab);
    this.all.splice(at, 1);
    if (this.selected !== tab.id) return;
    this.selected = "";
    this.selected = (this.all[at] ?? this.all[at - 1] ?? this.create("about:blank")).id;
  }

  private tab(id: string | undefined): Tab {
    const tab = this.all.find((candidate) => candidate.id === (id ?? this.selected));
    if (!tab) throw new BrowserFailure({ type: "operation", reason: "tabNotFound", tab: id ?? null }, "No such tab.");
    return tab;
  }

  private page(tab: Tab): MemoryPage {
    return this.web.pages[this.loadedFrom(tab)] ?? {};
  }

  private element(tab: Tab, target: string): MemoryElement {
    const element = this.page(tab).elements?.find((candidate) => candidate.target === target);
    if (!element) throw this.failure("targetNotFound", tab, `No element matches ${target}`);
    return element;
  }

  private state(tab: Tab): TabState {
    return { tab: tab.id, url: tab.url, title: this.page(tab).title ?? "" };
  }

  private failure(reason: OperationFailureReason, tab: Tab, message: string): BrowserFailure {
    return new BrowserFailure({ type: "operation", reason, tab: tab.id }, message);
  }
}

interface Inputs {
  tab?: string;
  target?: string;
  startTarget?: string;
  endTarget?: string;
  text?: string;
  url?: string;
  time?: number;
  fields?: Array<{ target: string; value: string }>;
  files?: UploadedFile[];
  function?: string;
  code?: string;
  index?: number;
  part?: string;
  cursor?: string;
  limit?: number;
}

/** `work`, or a rejection as soon as `aborted` is. */
function settledBefore<T>(aborted: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(new BrowserFailure({ type: "operation", reason: "other", tab: null }, "The call was stopped."));
    if (aborted.aborted) stop();
    aborted.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => aborted.removeEventListener("abort", stop));
  });
}
