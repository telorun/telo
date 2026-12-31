import { act } from "react";
import { uiText, uiTexts, wireText } from "./ui-texts.js";

export { uiText, uiTexts, wireText };
import { createRoot, type Root } from "react-dom/client";
import { createCollection } from "../../tests/__fixtures__/collection-api/collection.mjs";
import { App } from "../src/browser/app.js";
import type { Embedding } from "../src/browser/identity.js";
import type { ControlsField } from "../src/browser/effective-controls.js";
import type { SpecNode } from "../src/browser/nodes.js";
import { matchPage } from "../src/browser/page-route.js";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// The timer the harness settles on stays real when a test fakes the page's own.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);

// What the primitives ask of a browser that jsdom does not have.
if (typeof Element !== "undefined") {
  (globalThis as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
}

export const BUNDLE = "bundle-1";

/** The members of a node that hold a text a person reads. */
const TEXT_MEMBERS = new Set(["text", "label", "header", "heading", "title", "alt", "confirm", "description"]);
/** The members that hold data, never a text. */
const DATA_MEMBERS = new Set(["schema", "row", "present", "answer", "matches", "value", "inputs", "props", "values", "rows", "visible", "condition", "by", "cases", "buttons", "button", "toggle"]);

/**
 * A page written with plain strings where a person reads text, as a server
 * sends it: each such string a text in English. Lets a test write the page
 * tree as an author would.
 */
export function wire(node: unknown): any {
  if (Array.isArray(node)) return node.map(wire);
  if (!node || typeof node !== "object") return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [
      key,
      DATA_MEMBERS.has(key) ? value : TEXT_MEMBERS.has(key) && typeof value === "string" ? wireText(value) : wire(value),
    ]),
  );
}

/** The parts of a multipart body, in order: a file by its name, media type and size, any other by its value and the media type it declares. */
async function multipartParts(body: Blob, contentType: string | null): Promise<unknown[]> {
  const boundary = /boundary=(.+)$/.exec(contentType ?? "")?.[1];
  if (boundary === undefined) throw new Error(`a multipart body without a boundary: ${contentType}`);
  const text = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(body);
  });
  return text
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((part) => {
      const [head, ...rest] = part.slice(2).split("\r\n\r\n");
      const content = rest.join("\r\n\r\n").slice(0, -2);
      const disposition = /^Content-Disposition: form-data; name="([^"]*)"(?:; filename="([^"]*)")?$/m.exec(head);
      const type = /^Content-Type: (.+)$/m.exec(head)?.[1];
      const [, name, filename] = disposition ?? [];
      return filename === undefined ? { name, ...(type === undefined ? {} : { type }), value: content } : { name, filename, type, size: content.length };
    });
}

/** The event stream, as the test drives it. */
class FakeEventSource extends EventTarget {
  static latest?: FakeEventSource;
  constructor(readonly url: string) {
    super();
    FakeEventSource.latest = this;
  }
  close() {}
}
(globalThis as any).EventSource = FakeEventSource;

export interface Page {
  /** The document title and navigation text; no heading is drawn for it. */
  title?: string;
  /** The query parameters the page declares, by name. */
  query?: Record<string, unknown>;
  /** `contained` when not given. */
  width?: "contained" | "full";
  children: SpecNode[];
  /** The id of the layout the page is drawn in; the default layout when not given, none for `false`. */
  layout?: string | false;
  /** The ids of the layouts the page is drawn in, outermost first; wins over `layout`. */
  layouts?: string[];
}

/** A layout document's members, as a server fills them. */
export interface LayoutParts {
  width?: "contained" | "full";
  header?: unknown[];
  aside?: unknown;
  footer?: unknown[];
}

type Responder = (request: { method: string; url: URL; init?: RequestInit }) => Response | Promise<Response>;

export interface Rendered {
  container: HTMLElement;
  /** Finish loading the stylesheets a render was asked to hold. */
  loadStylesheets(): Promise<void>;
  /** Every request made, as `METHOD url`. */
  requests: string[];
  /** Every request that carried a body, with the body as it was sent. */
  sent: { request: string; contentType: string | null; body: unknown }[];
  /** Every request answered, as `METHOD url`, with the `If-Match` it carried and the `ETag` it was answered with. */
  exchanges: { request: string; ifMatch: string | null; etag: string | null }[];
  /** Replace a page's children, as a server would between two requests. */
  setPage(path: string, page: Page): void;
  /** Replace a layout, as a server would between two requests: its digest changes. */
  setLayout(id: string, layout: LayoutParts): void;
  /** Answer the next requests to a URL prefix with this response. */
  answer(prefix: string, respond: Responder): void;
  /** Make the server report another renderer than the one running. */
  setBundle(bundle: string): void;
  part(name: string): HTMLElement;
  parts(name: string): HTMLElement[];
  fixture(name: string): HTMLElement;
  /** Click, answering whether the application took the click for itself. */
  click(element: Element, init?: MouseEventInit): Promise<boolean>;
  /** Deliver the server's `hello`, as on a connection or a reconnection. */
  hello(bundle?: string): Promise<void>;
  /** Dispatch the live-reload page's `telo:live-reload` event; whether the application cancelled it. */
  liveReload(generation?: string): Promise<boolean>;
  enter(element: Element, value: string): Promise<void>;
  /** Open a choice control's list from the keyboard; jsdom has no pointer events. */
  open(trigger: Element): Promise<void>;
  /** Pick the entry labelled so from a choice control's list, opening it first. */
  choose(trigger: Element, label: string): Promise<void>;
  /** The entries a choice control lists, in order. */
  choices(trigger: Element): Promise<string[]>;
  /** Press Escape where the focus is. */
  escape(): Promise<void>;
  /** Press the pointer down on an element, as a click outside a surface begins. */
  pointerDown(element: Element): Promise<void>;
  /** Step through the browser's history, as its back and forward buttons do. */
  traverse(delta: number): Promise<void>;
  /** The media queries the application asked the viewport about. */
  mediaQueries: string[];
  /** Take the viewport across the application's breakpoint, or back. */
  setNarrow(narrow: boolean): Promise<void>;
  /** Move the keyboard focus to an element. */
  focus(element: HTMLElement): Promise<void>;
  /** Commit what was typed into a field: by Enter, or by leaving it. */
  commit(element: Element, how: "enter" | "blur"): Promise<void>;
  settle(): Promise<void>;
  reloads: number;
  unmount(): void;
}

/** The `telo-clock-now` and `Date` headers the server's answers carry, when a test gives the server a clock. */
let serverClock: (() => string) | undefined;
let serverDate: (() => string) | undefined;

const json = (body: unknown, status = 200) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...(serverClock ? { "telo-clock-now": serverClock() } : {}), ...(serverDate ? { date: serverDate() } : {}) } });

// A browser loads a stylesheet it is given and says so; this document does not.
let holdStylesheets = false;
const heldStylesheets: HTMLLinkElement[] = [];
new MutationObserver((records) => {
  for (const record of records) {
    for (const added of record.addedNodes) {
      if (!(added instanceof HTMLLinkElement)) continue;
      if (holdStylesheets) heldStylesheets.push(added);
      else queueMicrotask(() => added.dispatchEvent(new Event("load")));
    }
  }
}).observe(document.head, { childList: true });

/** The navigation placement `ui` fills when an application names none. */
export const HEADER_NAVIGATION = {
  type: "header",
  compact: {
    type: "overlay",
    surface: { type: "drawer", side: "start", size: "md", modal: true, dismiss: { escape: true, outside: true, closeButton: true } },
  },
};

/** Render the application against pages and collections held in the test. */
export async function render(options: {
  path: string;
  prefix?: string;
  pages: Record<string, Page>;
  /** Where the application serves each page by its declared name. */
  pageAddresses?: Record<string, string | null>;
  /** Collections by app-relative `basePath`, served under the mount. */
  collections?: Record<string, Record<string, unknown>[]>;
  /** Whether the collections answer each record with an `ETag` and hold writes to `If-Match`; true unless false. */
  etags?: boolean;
  required?: string[];
  loadModule?: (url: string) => Promise<Record<string, unknown>>;
  /** Responses fixed before the first request, by URL prefix. */
  answers?: Record<string, Responder>;
  /** Whether the viewport answers that it is below the application's breakpoint. */
  narrow?: boolean;
  /** Leave the application's stylesheets loading until `loadStylesheets`. */
  holdStylesheets?: boolean;
  /** The language the documents are in, and the renderer's own texts in it, by key. */
  lang?: string;
  messages?: Record<string, ReturnType<typeof wireText>>;
  /** The application document's controls: the built-ins' mechanics and a theme's sets. */
  controls?: ControlsField;
  /** The default layout's navbar: its own nodes, by side, and the layout's width (`contained` when not given). */
  header?: { start?: unknown[]; end?: unknown[]; width?: "contained" | "full" };
  /** The default layout's navbar navigation; one entry per titled page, in a header row, when not given. */
  navigation?: { items: unknown[]; placement: unknown };
  /** The layouts by id; the default layout `main` (a navbar over the pages, titled `Test App`) when not given, none for `false`. */
  layouts?: Record<string, LayoutParts> | false;
  /** The nodes the 404 answer carries; the server's built-in ones when not given. */
  notFound?: unknown[];
  /** The ids of the layouts the 404 answer names; the default layout's when not given. */
  notFoundLayouts?: string[];
  /** The query parameters and width the 404 answer carries. */
  notFoundQuery?: Record<string, unknown>;
  notFoundWidth?: "contained" | "full";
  /** The 404 answer is sent once this settles. */
  notFoundHold?: Promise<void>;
  /** The Application's own zone, which the application document delivers when no cookie names a known zone. */
  timeZone?: string;
  /** The zone the application chooses itself, which wins over the cookie. */
  timeZoneChoice?: string;
  /** The server's clock, as the `telo-clock-now` header of every answer; none when not given. */
  serverClock?: () => string;
  /** The `Date` header of every answer, which the page does not read; none when not given. */
  serverDate?: () => string;
  /** What frames the page; nothing when not given. */
  embedding?: Embedding;
  /** Where the page reports; the console when not given. */
  report?: (message: string) => void;
}): Promise<Rendered> {
  serverClock = options.serverClock;
  serverDate = options.serverDate;
  const prefix = options.prefix ?? "";
  const pages = { ...options.pages };
  const defaultNavbar = () => ({
    type: "navbar",
    title: wireText("Test App"),
    start: wire(options.header?.start ?? []),
    end: wire(options.header?.end ?? []),
    navigation: options.navigation ?? {
      items: Object.entries(pages).flatMap(([path, page]) => (page.title === undefined ? [] : [{ type: "page", key: path, path, text: wireText(page.title) }])),
      placement: HEADER_NAVIGATION,
    },
    placement: options.navigation?.placement ?? HEADER_NAVIGATION,
    fill: false,
  });
  const layouts: Record<string, LayoutParts> =
    options.layouts === false ? {} : options.layouts ?? { main: { width: options.header?.width ?? "contained", header: [defaultNavbar()], footer: [] } };
  const layoutVersions: Record<string, number> = {};
  const defaultLayouts = options.layouts === false ? [] : [Object.keys(layouts)[0]];
  const layoutsOf = (page: Page): string[] => page.layouts ?? (page.layout === false ? [] : page.layout === undefined ? defaultLayouts : [page.layout]);
  const versions: Record<string, number> = {};
  const collections = Object.fromEntries(
    Object.entries(options.collections ?? {}).map(([basePath, rows]) => [basePath, createCollection(rows, options.required ?? [], { etags: options.etags !== false })]),
  );
  const answers: [string, Responder][] = Object.entries(options.answers ?? {});
  const requests: string[] = [];
  const sent: Rendered["sent"] = [];
  const exchanges: Rendered["exchanges"] = [];
  let bundle = BUNDLE;
  let reloads = 0;

  holdStylesheets = options.holdStylesheets === true;
  heldStylesheets.length = 0;

  const serve = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    const url = new URL(String(input), window.location.href);
    requests.push(`${method} ${url.pathname}${url.search}`);
    if (init?.body) {
      // A multipart body is recorded as its parts, in order.
      const body = init.body instanceof Blob ? await multipartParts(init.body, new Headers(init.headers).get("content-type")) : JSON.parse(String(init.body));
      sent.push({ request: requests.at(-1) as string, contentType: new Headers(init.headers).get("content-type"), body });
    }
    const forced = answers.find(([start]) => url.pathname.startsWith(start));
    if (forced) return forced[1]({ method, url, init });
    if (url.pathname === `${prefix}/_telo/ui/app`) {
      const reported = /(?:^|;\s*)telo-time-zone=([^;]*)/.exec(new Headers(init?.headers).get("cookie") ?? document.cookie)?.[1];
      const known = reported !== undefined && reported !== "" && Intl.supportedValuesOf("timeZone").includes(reported) ? reported : undefined;
      const zone = options.timeZoneChoice ?? known ?? options.timeZone;
      const digest = `app-${bundle}-${zone ?? ""}`;
      if (new Headers(init?.headers).get("if-none-match") === `"${digest}"`) return new Response(null, { status: 304 });
      return json({
        specVersion: 2,
        bundle,
        digest,
        ...(zone === undefined ? {} : { timeZone: zone }),
        title: wireText("Test App"),
        lang: options.lang ?? "en",
        pages: Object.entries(pages).map(([path, page]) => ({
          path,
          ...(page.title === undefined ? {} : { title: wireText(page.title) }),
          layouts: layoutsOf(page),
        })),
        pageAddresses: options.pageAddresses ?? {},
        texts: uiTexts(options.messages),
        stylesheets: [`${prefix}/_telo/ui/assets/aa/base.css`],
        controls: options.controls ?? { stylesheets: {}, sets: [] },
        compactBelow: "40rem",
        fallbackSurface: { type: "dialog", size: "md", modal: true, dismiss: { escape: true, outside: true, closeButton: true } },
        buttonSize: "md",
      });
    }
    if (url.pathname === `${prefix}/_telo/ui/layout`) {
      const id = url.searchParams.get("id") as string;
      const layout = layouts[id];
      if (!layout) return json({ type: "about:blank", title: "Not Found", status: 404 }, 404);
      const digest = `${id}#${layoutVersions[id] ?? 0}`;
      if (new Headers(init?.headers).get("if-none-match") === `"${digest}"`) return new Response(null, { status: 304 });
      return json({
        specVersion: 2,
        bundle,
        digest,
        id,
        width: layout.width ?? "contained",
        header: wire(layout.header ?? []),
        ...(layout.aside === undefined ? {} : { aside: wire(layout.aside) }),
        footer: wire(layout.footer ?? []),
      });
    }
    if (url.pathname === `${prefix}/_telo/ui/page`) {
      // Looked up as the server does: the page the address opens, by its declared path.
      const matched = matchPage(Object.keys(pages), url.searchParams.get("path") as string);
      if (!matched) {
        await options.notFoundHold;
        const children = options.notFound ?? [
          { type: "text", style: "title", text: wireText("Not found") },
          { type: "text", text: wireText(`Nothing is served at ${url.searchParams.get("path")}.`) },
        ];
        return json({ type: "about:blank", title: "Not Found", status: 404, layouts: options.notFoundLayouts ?? defaultLayouts, query: options.notFoundQuery, width: options.notFoundWidth, children: wire(children) }, 404);
      }
      const path = matched.path;
      const digest = `${path}#${versions[path] ?? 0}`;
      if (new Headers(init?.headers).get("if-none-match") === `"${digest}"`) return new Response(null, { status: 304 });
      return json({ specVersion: 2, bundle, digest, path, ...(pages[path].title === undefined ? {} : { title: wireText(pages[path].title as string) }), lang: options.lang ?? "en", query: pages[path].query ?? {}, width: pages[path].width ?? "contained", children: wire(pages[path].children) });
    }
    const base = Object.keys(collections).find((candidate) => url.pathname === prefix + candidate || url.pathname.startsWith(`${prefix}${candidate}/`));
    if (base) {
      const answer = collections[base].handle({
        method,
        path: url.pathname.slice(prefix.length + base.length),
        query: url.searchParams,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        ifMatch: new Headers(init?.headers).get("if-match") ?? undefined,
      });
      const response = json(answer.body, answer.status);
      for (const [name, value] of Object.entries(answer.headers ?? {})) response.headers.set(name, value);
      return response;
    }
    return json({ type: "about:blank", title: "Not Found", status: 404 }, 404);
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await serve(input, init);
    const url = new URL(String(input), window.location.href);
    exchanges.push({ request: `${init?.method ?? "GET"} ${url.pathname}${url.search}`, ifMatch: new Headers(init?.headers).get("if-match"), etag: response.headers.get("etag") });
    return response;
  }) as typeof fetch;

  const mediaQueries: string[] = [];
  let narrow = options.narrow === true;
  const viewportWatchers = new Set<() => void>();
  // jsdom has no viewport to ask.
  window.matchMedia = ((query: string) => {
    mediaQueries.push(query);
    return {
      get matches() {
        return narrow;
      },
      media: query,
      addEventListener: (type: string, watcher: () => void) => viewportWatchers.add(watcher),
      removeEventListener: (type: string, watcher: () => void) => viewportWatchers.delete(watcher),
    };
  }) as unknown as typeof window.matchMedia;

  window.history.replaceState(null, "", prefix + options.path);
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  const container = document.createElement("div");
  document.body.append(container);
  let root: Root;
  const settle = async () => {
    for (let turn = 0; turn < 6; turn++) await act(async () => await new Promise((resolve) => realSetTimeout(resolve, 0)));
  };
  await act(async () => {
    root = createRoot(container);
    root.render(<App prefix={prefix} bundle={BUNDLE} reload={() => reloads++} loadModule={options.loadModule} embedding={options.embedding} report={options.report} />);
  });
  await settle();

  const parts = (name: string) => [...document.querySelectorAll<HTMLElement>(`[data-telo-part="${name}"]`)];
  const open = async (trigger: Element) => {
    if (trigger.getAttribute("aria-expanded") === "true") return;
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    await settle();
    if (trigger.getAttribute("aria-expanded") !== "true") throw new Error("the choice control did not open");
  };
  const escape = async () => {
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await settle();
  };
  return {
    async loadStylesheets() {
      await act(async () => {
        for (const link of heldStylesheets.splice(0)) link.dispatchEvent(new Event("load"));
      });
    },
    open,
    escape,
    mediaQueries,
    async setNarrow(next) {
      narrow = next;
      await act(async () => {
        for (const watcher of [...viewportWatchers]) watcher();
      });
      await settle();
    },
    async pointerDown(element) {
      await act(async () => {
        element.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
      });
      await settle();
    },
    async traverse(delta) {
      await act(async () => window.history.go(delta));
      await settle();
    },
    async choose(trigger, label) {
      await open(trigger);
      const item = parts("select-item").find((candidate) => candidate.textContent === label);
      if (!item) throw new Error(`the list has no entry '${label}'`);
      await act(async () => {
        item.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
      });
      await settle();
    },
    async choices(trigger) {
      await open(trigger);
      const labels = parts("select-item").map((item) => item.textContent ?? "");
      await escape();
      return labels;
    },
    async focus(element) {
      await act(async () => element.focus());
      await settle();
    },
    container,
    requests,
    sent,
    exchanges,
    setPage(path, page) {
      pages[path] = page;
      versions[path] = (versions[path] ?? 0) + 1;
    },
    setLayout(id, layout) {
      layouts[id] = layout;
      layoutVersions[id] = (layoutVersions[id] ?? 0) + 1;
    },
    answer(start, respond) {
      answers.unshift([start, respond]);
    },
    setBundle(next) {
      bundle = next;
    },
    parts,
    part(name) {
      const found = parts(name)[0];
      if (!found) throw new Error(`no '${name}' part is rendered`);
      return found;
    },
    fixture(name) {
      const found = document.querySelector<HTMLElement>(`[data-fixture="${name}"]`);
      if (!found) throw new Error(`no '${name}' fixture element is rendered`);
      return found;
    },
    async click(element, init) {
      let taken = false;
      // jsdom cannot navigate, so a click the application left alone ends here.
      const watch = (event: Event) => {
        taken = event.defaultPrevented;
        if ((event.target as Element).closest("a")) event.preventDefault();
      };
      document.addEventListener("click", watch, { once: true });
      await act(async () => {
        element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }));
      });
      document.removeEventListener("click", watch);
      await settle();
      return taken;
    },
    async hello(announced = BUNDLE) {
      await act(async () => {
        FakeEventSource.latest?.dispatchEvent(new MessageEvent("hello", { data: JSON.stringify({ bundle: announced }) }));
      });
      await settle();
    },
    async liveReload(generation = "next") {
      const event = new CustomEvent("telo:live-reload", { cancelable: true, detail: { generation } });
      await act(async () => {
        window.dispatchEvent(event);
      });
      await settle();
      return event.defaultPrevented;
    },
    async enter(element, value) {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
        setter.call(element, value);
        element.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await settle();
    },
    async commit(element, how) {
      await act(async () => {
        element.dispatchEvent(
          how === "enter"
            ? new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
            : new FocusEvent("focusout", { bubbles: true }),
        );
      });
      await settle();
    },
    settle,
    get reloads() {
      return reloads;
    },
    unmount() {
      act(() => root.unmount());
    },
  };
}

const fixtureComponents = (await import("../../tests/__fixtures__/components/nodejs/src/components.js")) as Record<string, unknown>;

/** The fixture component library, loaded from its sources. */
export const loadFixtureComponents = async () => fixtureComponents;
