import {
  BrowserFailure,
  type DriverInputs,
  type FormField,
  type MainResponse,
  type OperationName,
  type OperationOutput,
} from "@telorun/playwright";
import type { Clock } from "@telorun/sdk";
import type { Locator } from "playwright-core";
import type { Deadline } from "./deadline.js";
import { type FailurePhase, pageFailure } from "./page-failure.js";
import { isScriptTimeout, type ScriptRunner } from "./script-runner.js";
import { type LineMatcher, patternMatcher, searchSnapshot, textMatcher } from "./snapshot-search.js";
import { type Activity, isDocumentGone, showsErrorPage, type Tab } from "./tab.js";

/** How long a finished action is waited for: the page it opened, the requests it sent. */
const SETTLE_MS = 5_000;
const JPEG_QUALITY = 90;

/** Runs inside the page: `source` evaluated, and called with the element when it is a
 *  function. */
const EVALUATE_SOURCE = `async (source, element) => {
  const value = (0, eval)("(" + source + ")");
  return typeof value === "function" ? await (element ? value(element) : value()) : value;
}`;

/** The operations that change or read what one tab shows. */
export type PageOperation = Exclude<
  OperationName,
  | "open-tab"
  | "close-tab"
  | "select-tab"
  | "list-tabs"
  | "list-console-messages"
  | "list-network-requests"
  | "get-network-request"
>;

type Handler<O extends PageOperation> = (call: PageCall, inputs: DriverInputs<O>) => Promise<Omit<OperationOutput<O>, "tab" | "url" | "title">>;

/** One operation on one tab, within its deadline. */
export class PageCall {
  private phase: FailurePhase = "acting";

  constructor(
    readonly tab: Tab,
    readonly deadline: Deadline,
    private readonly clock: Clock,
    private readonly scripts: ScriptRunner,
  ) {}

  /** What every page call takes: the deadline is this class's to keep, not Playwright's. */
  get options(): { timeout: 0; signal: AbortSignal } {
    return { timeout: 0, signal: this.deadline.signal };
  }

  async run<O extends PageOperation>(operation: O, inputs: DriverInputs<O>): Promise<OperationOutput<O>> {
    const { tab, deadline } = this;
    try {
      if (tab.dialog && operation !== "handle-dialog") {
        throw tab.failure("dialogOpen", `A ${tab.dialog.type()} dialog blocks the page; answer it first.`);
      }
      const answer = await deadline.within((HANDLERS[operation] as Handler<O>)(this, inputs));
      if (operation === "take-screenshot") return answer as OperationOutput<O>;
      deadline.met();
      return { ...(await this.settling((signal) => tab.state(signal))), ...answer } as OperationOutput<O>;
    } catch (err) {
      throw pageFailure(err, tab, this.phase, textsOf(inputs));
    }
  }

  /** `work` with a signal that aborts after {@link SETTLE_MS}, or with the call. */
  private async settling<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const elapsed = new AbortController();
    const disarm = this.clock.schedule(SETTLE_MS, () => elapsed.abort());
    try {
      return await this.deadline.within(work(AbortSignal.any([elapsed.signal, this.deadline.signal])));
    } finally {
      disarm();
      elapsed.abort();
    }
  }

  /** The one element `target` names, once it is on the page. */
  async locate(target: string): Promise<Locator> {
    const locator = this.tab.page.locator(target);
    this.deadline.arm();
    this.phase = "locating";
    await this.deadline.awaiting(
      "targetNotFound",
      `No element matches ${target}`,
      locator.waitFor({ state: "attached", ...this.options }),
    );
    this.phase = "acting";
    return locator;
  }

  /**
   * Do something to the page and wait for what it set off. A dialog ends it early: the
   * page stands still until it is answered, and `action` with it; the action answering it
   * takes over the `activity`.
   */
  async act<T>(action: () => Promise<T>, phase: FailurePhase = "acting", activity = this.tab.activity()): Promise<T | undefined> {
    const { deadline } = this;
    deadline.arm();
    this.phase = phase;
    let outcome: { value: T } | undefined;
    try {
      outcome = await this.unlessBlocked(action(), activity);
    } catch (err) {
      const origin = isDocumentGone(err) ? activity.refusedOrigin() : undefined;
      throw origin === undefined ? err : refusedNavigation(origin);
    }
    deadline.met();
    this.phase = "acting";
    if (outcome) await this.settle(activity);
    return outcome?.value;
  }

  /** What `work` answers, or undefined when a dialog blocks the page under it: `work` is
   *  then kept for the operation answering the dialog. A tab `work` closed is done with. */
  private async unlessBlocked<T>(work: Promise<T>, activity: Activity): Promise<{ value: T } | undefined> {
    const { tab, deadline } = this;
    const outcome = await deadline.within(tab.whileRunning(work.then((value) => ({ value })), deadline.signal));
    if (outcome) return outcome;
    // Whoever answers the dialog awaits it, and nobody a closed tab's.
    work.catch(() => undefined);
    if (tab.dialog) tab.interrupted = { work, activity };
    return undefined;
  }

  /** What the page set off has ended, or {@link SETTLE_MS} have passed. */
  private async settle(activity: Activity): Promise<void> {
    const { tab } = this;
    await this.settling(async (signal) => {
      // A round trip through the page: a navigation its script began has been asked for by
      // then. A step in its history is put to the browser first, so that takes another.
      for (let turns = 0; turns < 2 && !tab.idle && !signal.aborted; turns++) {
        const turn = tab.page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
        await tab.whileRunning(turn.catch(ignoreGone(tab)), signal);
        if (tab.navigating) break;
      }
      await activity.settled(signal);
    });
    const origin = activity.refusedOrigin();
    if (origin !== undefined) throw refusedNavigation(origin);
  }

  async navigate(load: () => Promise<unknown>): Promise<void> {
    const { tab, deadline } = this;
    const activity = tab.activity();
    this.phase = "navigating";
    try {
      await this.unlessBlocked(load(), activity);
    } catch (err) {
      const origin = activity.refusedOrigin();
      deadline.met();
      if (showsErrorPage((err as Error).message)) {
        await this.settling((signal) => tab.until(() => tab.idle || tab.page.url().startsWith("chrome-error:"), signal));
      }
      throw origin === undefined ? err : refusedNavigation(origin);
    }
    deadline.met();
    await this.settling((signal) => activity.settled(signal));
    const origin = activity.refusedOrigin();
    if (origin !== undefined) throw refusedNavigation(origin);
  }

  /** `read` again when the document it read went under it. */
  async reading<T>(read: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await read();
      } catch (err) {
        if (!isDocumentGone(err) || this.tab.idle) throw err;
        await this.tab.page.waitForLoadState("domcontentloaded", this.options);
      }
    }
  }

  async press(locator: Locator | undefined, key: string): Promise<void> {
    await this.act(() => (locator ? locator.press(key, this.options) : this.tab.page.keyboard.press(key)));
  }

  async fillField({ type, value }: FormField, locator: Locator): Promise<unknown> {
    switch (type) {
      case "textbox":
      case "slider":
        return locator.fill(value, this.options);
      case "checkbox":
      case "radio":
        return locator.setChecked(value === "true", this.options);
      case "combobox":
        return locator.selectOption({ label: value }, this.options);
    }
  }

  async evaluate(source: string, target: string | undefined): Promise<unknown> {
    const { page } = this.tab;
    const locator = target === undefined ? undefined : await this.locate(target);
    return this.act(async () => {
      if (!locator) return page.evaluate(`(${EVALUATE_SOURCE})(${JSON.stringify(source)})`);
      const element = await locator.elementHandle(this.options);
      try {
        return await element!.evaluate(
          (node, [evaluate, text]) => ((0, eval)(`(${evaluate})`) as (text: string, node: unknown) => unknown)(text!, node),
          [EVALUATE_SOURCE, source],
        );
      } finally {
        await element!.dispose();
      }
    }, "scripting");
  }

  runCode(code: string): Promise<unknown> {
    const { tab, deadline } = this;
    const timeoutMs = Math.max(1, deadline.leftMs);
    // What a script that is cut off left running ends about when it does.
    tab.page.setDefaultTimeout(timeoutMs);
    return this.act(async () => {
      try {
        return await this.scripts.run(code, tab.page, timeoutMs);
      } catch (err) {
        if (!isScriptTimeout(err)) throw err;
        throw tab.failure("timeout", "The script did not finish in time.");
      }
    }, "scripting");
  }

  async snapshot(target: string | undefined, options: { depth?: number; boxes?: boolean }): Promise<string> {
    const root = target === undefined ? this.tab.page : await this.locate(target);
    return this.reading(() => root.ariaSnapshot({ mode: "ai", ...options, ...this.options }));
  }

  /** Until a text appears, another disappears or the time has passed. */
  async waitFor({ time, text, textGone }: DriverInputs<"wait-for">): Promise<void> {
    const ended = new AbortController();
    const signal = AbortSignal.any([ended.signal, this.deadline.signal]);
    const waits: Array<Promise<unknown>> = [];
    const visibility = (wanted: string, state: "visible" | "hidden"): Promise<unknown> =>
      this.tab.page.getByText(wanted).first().waitFor({ state, timeout: 0, signal });
    if (text !== undefined) waits.push(visibility(text, "visible"));
    if (textGone !== undefined) waits.push(visibility(textGone, "hidden"));
    let disarm = (): void => {};
    if (time !== undefined) {
      waits.push(new Promise<void>((resolve) => (disarm = this.clock.schedule(time * 1000, resolve))));
      // The time asked for is up before the call's: it cannot overrun.
      if (time * 1000 <= this.deadline.leftMs) this.deadline.met();
    }
    try {
      await Promise.race(waits);
    } finally {
      disarm();
      ended.abort();
    }
  }
}

const HANDLERS: { [O in PageOperation]: Handler<O> } = {
  navigate: async (call, { url }) => {
    await call.navigate(() => call.tab.page.goto(url, { waitUntil: "domcontentloaded", ...call.options }));
    return {};
  },
  "navigate-back": async (call) => {
    await call.navigate(() => call.tab.page.goBack({ waitUntil: "domcontentloaded", ...call.options }));
    return {};
  },
  click: async (call, { target, doubleClick, button, modifiers }) => {
    const locator = await call.locate(target);
    const options = { button, modifiers, ...call.options };
    await call.act(() => (doubleClick ? locator.dblclick(options) : locator.click(options)));
    return {};
  },
  hover: async (call, { target }) => {
    const locator = await call.locate(target);
    await call.act(() => locator.hover(call.options));
    return {};
  },
  drag: async (call, { startTarget, endTarget }) => {
    const start = await call.locate(startTarget);
    const end = await call.locate(endTarget);
    await call.act(() => start.dragTo(end, call.options));
    return {};
  },
  drop: async (call, { target, files, data }) => {
    const locator = await call.locate(target);
    await call.act(() => locator.drop({ ...(files?.length ? { files: filePayloads(files) } : {}), data: data ?? {} }, call.options));
    return {};
  },
  "type-text": async (call, { target, text, slowly, submit }) => {
    const locator = await call.locate(target);
    await call.act(async () => {
      if (!slowly) return locator.fill(text, call.options);
      await locator.fill("", call.options);
      await locator.pressSequentially(text, call.options);
    });
    if (submit && !call.tab.idle) await call.press(locator, "Enter");
    return {};
  },
  "press-key": async (call, { key }) => {
    await call.press(undefined, key);
    return {};
  },
  "fill-form": async (call, { fields }) => {
    for (const field of fields as FormField[]) {
      const locator = await call.locate(field.target);
      await call.act(() => call.fillField(field, locator));
    }
    return {};
  },
  "select-option": async (call, { target, values }) => {
    const locator = await call.locate(target);
    await call.act(() => locator.selectOption(values as string[], call.options));
    return {};
  },
  "upload-files": async (call, { target, files = [] }) => {
    const { tab, deadline } = call;
    const payloads = filePayloads(files);
    if (target !== undefined) {
      const locator = await call.locate(target);
      await call.act(() => locator.setInputFiles(payloads, call.options));
      return {};
    }
    await deadline.awaiting(
      "noFileChooser",
      "No file chooser is open.",
      tab.until(() => tab.chooser !== undefined, deadline.signal),
    );
    const chooser = tab.chooser!;
    tab.chooser = undefined;
    // An open chooser nobody answers is a cancelled one.
    if (payloads.length > 0) await call.act(() => chooser.setFiles(payloads, { timeout: 0 }));
    return {};
  },
  "handle-dialog": async (call, { accept, promptText }) => {
    const { tab, deadline } = call;
    await deadline.awaiting(
      "noDialog",
      "No dialog is open.",
      tab.until(() => tab.dialog !== undefined, deadline.signal),
    );
    const dialog = tab.dialog!;
    const interrupted = tab.interrupted;
    tab.dialog = undefined;
    tab.interrupted = undefined;
    await call.act(
      async () => {
        await (accept ? dialog.accept(promptText) : dialog.dismiss());
        await interrupted?.work;
      },
      "acting",
      interrupted?.activity,
    );
    return {};
  },
  "resize-viewport": async (call, { width, height }) => {
    await call.tab.page.setViewportSize({ width: width!, height: height! });
    return {};
  },
  "emulate-media": async (call, { colorScheme, reducedMotion, forcedColors, contrast, media }) => {
    await call.tab.page.emulateMedia({ colorScheme, reducedMotion, forcedColors, contrast, media });
    return {};
  },
  evaluate: async (call, inputs) => ({ value: await call.evaluate(inputs.function, inputs.target) }),
  "run-code": async (call, { code }) => ({ value: await call.runCode(code) }),
  "wait-for": async (call, inputs) => {
    await call.waitFor(inputs);
    return {};
  },
  "get-content": async (call) => {
    const { tab } = call;
    const html = await call.reading(() => tab.page.content());
    const { response } = tab.document;
    return {
      html,
      response:
        response && ({ url: response.url(), status: response.status(), headers: await response.allHeaders() } satisfies MainResponse),
    };
  },
  "take-snapshot": async (call, { target, depth, boxes }) => ({ snapshot: await call.snapshot(target, { depth, boxes }) }),
  "find-elements": async (call, { text, regex, maxResults }) => {
    const matches = text === undefined ? compiled(call.tab, regex!) : textMatcher(text);
    const { total, excerpt } = searchSnapshot(await call.snapshot(undefined, {}), matches, maxResults);
    return { total, snapshot: excerpt };
  },
  "take-screenshot": async (call, { target, type = "png", fullPage, scale, omitBackground }) => {
    const options = { type, scale, omitBackground, ...(type === "jpeg" ? { quality: JPEG_QUALITY } : {}), ...call.options };
    const image =
      target === undefined
        ? await call.tab.page.screenshot({ ...options, fullPage })
        : await (await call.locate(target)).screenshot(options);
    return { content: new Uint8Array(image), mediaType: `image/${type}` };
  },
};

/** `pattern` compiled, a refusal being the caller's. */
export function compiled(tab: Tab, pattern: string): LineMatcher {
  try {
    return patternMatcher(pattern);
  } catch (err) {
    throw tab.failure("other", (err as Error).message);
  }
}

function filePayloads(files: ReadonlyArray<{ name: string; mediaType: string; content: Uint8Array }>): Array<{ name: string; mimeType: string; buffer: Buffer }> {
  return files.map(({ name, mediaType, content }) => ({
    name,
    mimeType: mediaType,
    buffer: Buffer.from(content.buffer, content.byteOffset, content.byteLength),
  }));
}

function refusedNavigation(origin: string): BrowserFailure {
  return new BrowserFailure({ type: "originRefused", origin }, `${origin} is not allowed.`);
}

/** A failure of the page's own turn says only that its document went, which is what the
 *  turn waits for. */
function ignoreGone(tab: Tab): (err: unknown) => void {
  return (err) => {
    if (!isDocumentGone(err) && !tab.idle && !tab.page.isClosed()) throw err;
  };
}

/** Every text of a call that a failure must not quote: what is typed, chosen or run. */
function textsOf(inputs: object): string[] {
  const { text, promptText, key, values, fields } = inputs as Record<string, unknown>;
  return [text, promptText, key, ...((values as unknown[]) ?? []), ...((fields as FormField[]) ?? []).map(({ value }) => value)].filter(
    (value): value is string => typeof value === "string",
  );
}
