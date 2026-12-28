import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { parseAllDocuments } from "yaml";
import { DashboardEditor } from "../src/editor/dashboard-editor.js";
import { HostContext } from "./page-host.js";
import type { StoredDashboards } from "./stored-dashboards.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// What the editor asks of a browser that jsdom does not have.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
globalThis.CSS ??= { escape: (text: string) => text.replace(/[^\w-]/g, "\\$&") } as typeof CSS;
window.matchMedia ??= ((query: string) => ({ matches: true, media: query })) as typeof window.matchMedia;
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
};

/** The editor's words, in English. */
const { texts } = parseAllDocuments(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../telo.yaml"), "utf8"), { logLevel: "silent" })
  .map((document) => document.toJS() as { metadata: { name: string }; base: { texts: Record<string, string> } })
  .find(({ metadata }) => metadata.name === "Editor")!.base;

/** Longest a page is waited for; an answer takes milliseconds. */
const DEADLINE = 10_000;

/** A page holding the editor, used as its reader does: by what is written on it. */
export class EditorPage {
  readonly container = document.body.appendChild(document.createElement("div"));
  private readonly root = createRoot(this.container);
  /** How many hold input the page asks about before it is left. */
  private unsaved = 0;

  /** Opens the editor and waits for its forms, or for the field `shown`. */
  static async open(server: StoredDashboards, props: { dashboard?: string; copy?: boolean } = {}, shown = "Title"): Promise<EditorPage> {
    const page = new EditorPage();
    const Page = () => {
      const [search, setSearch] = useState("");
      page.search = search;
      const host = {
        location: { path: "/-/edit", search, hash: "" },
        href: (to: string) => to,
        navigate: (to: string) => setSearch(to),
        fetch: server.fetch,
        notifyChanged() {},
        toast: () => ({ dismiss() {} }),
        draw: () => null,
        holdUnsaved: () => {
          page.unsaved += 1;
          return () => void (page.unsaved -= 1);
        },
      };
      return (
        <HostContext.Provider value={host}>
          <DashboardEditor basePath="" texts={texts} {...props} />
        </HostContext.Provider>
      );
    };
    await act(async () => page.root.render(<Page />));
    await page.until(() => page.field(shown) !== undefined);
    return page;
  }

  /** The query of the page's address. */
  search = "";

  /** Whether leaving now asks first. */
  get asksBeforeLeaving(): boolean {
    return this.unsaved > 0;
  }

  get text(): string {
    return this.container.textContent!;
  }

  /** Waits for what an answer of the server brings about. */
  async until(holds: () => boolean): Promise<void> {
    const end = Date.now() + DEADLINE;
    while (!holds()) {
      if (Date.now() > end) throw new Error(`Never came about: ${holds}\nThe page says: ${this.text}`);
      await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    }
  }

  button(words: string): HTMLButtonElement {
    return found([...this.container.querySelectorAll("button")].findLast(({ textContent }) => textContent === words), `a button "${words}"`);
  }

  async press(words: string): Promise<void> {
    const button = this.button(words);
    await act(async () => button.click());
  }

  /** The field a label names, beside it or within it, the last one where several are called the same. */
  field(label: string): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | undefined {
    const named = [...this.container.querySelectorAll("label")].filter((each) => [each, ...each.childNodes].some(({ textContent }) => textContent === label)).map((each) => each.control);
    const labelled = this.container.querySelectorAll(`[aria-label=${JSON.stringify(label)}]:is(input, textarea, select)`);
    return [...named, ...labelled].findLast((each) => each !== null) as HTMLInputElement | undefined;
  }

  valueOf(label: string): string {
    return found(this.field(label), `a field "${label}"`).value;
  }

  /** What a field offers to choose from, the value it holds first where it is one of them. */
  offered(label: string): string[] {
    return [...(found(this.field(label), `a field "${label}"`) as HTMLSelectElement).options].map(({ text }) => text);
  }

  async type(label: string, value: string): Promise<void> {
    const field = found(this.field(label), `a field "${label}"`);
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
      field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    });
  }

  async choose(label: string, words: string): Promise<void> {
    const option = [...(found(this.field(label), `a field "${label}"`) as HTMLSelectElement).options].find(({ text }) => text === words);
    await this.type(label, found(option, `"${words}" in "${label}"`).value);
  }

  async tick(label: string): Promise<void> {
    const box = found(this.field(label), `a box "${label}"`);
    await act(async () => box.click());
  }

  /** Leaves a field, which is when what is written as YAML is taken. */
  async leave(label: string): Promise<void> {
    const field = found(this.field(label), `a field "${label}"`);
    await act(async () => {
      field.focus();
      field.blur();
    });
  }

  /** The names of the panels on the canvas, in order, each with the columns it takes. */
  panels(): string[] {
    return this.frames().map((frame) => frame.getAttribute("aria-label")!);
  }

  async choosePanel(at: number): Promise<void> {
    await act(async () => this.frames()[at]!.click());
  }

  async key(at: number, key: string, held: KeyboardEventInit = {}): Promise<void> {
    await act(async () => this.frames()[at]!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...held })));
  }

  /** What the page asks, if it asks anything. */
  get question(): string | undefined {
    return this.container.querySelector("dialog h2")?.textContent ?? undefined;
  }

  /** The document as its text dialog shows it. */
  async source(): Promise<string> {
    await this.press("Text");
    const text = this.valueOf("Text");
    await this.press("Close");
    return text;
  }

  async paste(text: string): Promise<void> {
    await this.press("Text");
    await this.type("Text", text);
    await this.press("Use this text");
  }

  close(): void {
    act(() => this.root.unmount());
    this.container.remove();
  }

  private frames(): HTMLElement[] {
    return [...this.container.querySelectorAll<HTMLElement>("[data-panel]")];
  }
}

function found<T>(thing: T | null | undefined, wanted: string): T {
  if (thing === null || thing === undefined) throw new Error(`The page has no ${wanted}: ${document.body.textContent}`);
  return thing;
}
