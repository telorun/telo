import { createContext, createElement, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ComponentType, type ReactElement } from "react";
import type { Host, HostLocation } from "../contract/ui-react.js";
import { Validators } from "./validators.js";
import { WriteOrder } from "./write-order.js";
import { changeKey, refreshCovers, type Refresh } from "./address-wire.js";
import { openKey, openValue, withFiltersOf, withOpen } from "./open-address.js";
import { pageKey, withOnlyPage, withPage } from "./page-key.js";
import { FragmentAnswers } from "./fragment-answers.js";
import { QueryReads } from "./query-reads.js";
import type { WireText } from "./texts.js";
import { PreferenceBoard } from "./preference-board.js";
import { ToastBoard, type ToastTone, type ToastWire } from "./toasts.js";
import { browserEnvironment, PageIdentity, readEmbedding, type Embedding, type IdentityEnvironment } from "./identity.js";

export type { Host, HostLocation };

/** What a page's requests are sent with, and where it reports what its reader cannot fix: the browser's own where not given. */
export interface PageEnvironment {
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  report?: IdentityEnvironment["report"];
}

/** An app-relative reference, resolved. */
export interface Target {
  path: string;
  search: string;
  hash: string;
}

/** A change one form or action made to the values it keeps under a key: each
 *  property it changed (`undefined` when it holds none now), and where it keeps them. */
export interface KeptChange {
  /** The entry that made it, which does not follow itself. */
  from: object;
  key: string;
  values: Record<string, unknown>;
  address: boolean;
  store: "memory" | "local" | "session";
  /** The store whose address keeps the values, set by the store told: entries
   *  share an address only within one store. */
  at?: HostStore;
}

/** Who listens for what one application's stores tell each other, shared by
 *  the application's store and the store of a page opened over it. */
interface Channels {
  changes: Map<string, Set<() => void>>;
  kept: Set<(change: KeptChange) => void>;
  rereads: Map<string, Set<() => void>>;
  writes: Map<string, Set<(record: Record<string, unknown>) => void>>;
  validators: Validators;
  /** The order every write of the application is sent in. */
  order: WriteOrder;
  toasts: ToastBoard;
  /** Each set of date range presets' pins and default, by where they are kept. */
  preferences: PreferenceBoard;
  /** What looks at the application's state before each request it sends. */
  beforeRequest: Set<() => void>;
  /** Who the application's requests are sent as. */
  identity: PageIdentity;
  environment: Required<PageEnvironment>;
  /** Opens an address in a new tab, where the page is framed. */
  openTab?: (href: string) => void;
}

/** The history entry an opening added: the query key of what it opened, none
 *  for a page held in memory, and the page it was on. */
interface Opening {
  key: string | undefined;
  path: string;
  /** Whether it opened a page in a surface, rather than a surface of the page. */
  page: boolean;
}

/** A form or a component holding unsaved input, as the store asks about it. */
export interface UnsavedGuard {
  /** Whether the form is still shown at a location. */
  shows(target: HostLocation): boolean;
  /** Drop the input: the user chose to leave. */
  discard(): void;
}

const POSITION = "teloPosition";

/** The position the application stamped on a history entry, if it did. */
function positionOf(state: unknown): number | undefined {
  const position = (state as Record<string, unknown> | null)?.[POSITION];
  return typeof position === "number" ? position : undefined;
}

/**
 * The state behind `useHost`: where the page is, who listens for a collection
 * changing, and which forms hold unsaved input. One per rendered application, and one per page opened over it.
 *
 * Every move goes through one check: a move that would close a form holding
 * unsaved input waits for the user's answer, and happens only if they leave.
 */
export class HostStore {
  protected host: Host;
  private readonly watchers = new Set<() => void>();
  private readonly channels: Channels;
  /** The application's query reads, shared with a page opened over it. */
  readonly queries: QueryReads;
  /** What the fragments of the page this store is of were answered. */
  readonly fragments = new FragmentAnswers();
  protected readonly guards = new Set<UnsavedGuard>();
  private question?: { guards: UnsavedGuard[]; perform: () => void; settled?: (moved: boolean) => void };
  /** The index of the current history entry among those this application wrote. */
  private position: number;
  /** The entries an opening added during this visit, by position. One lasts
   *  while its entry still shows what it opened on that page. */
  private readonly openings = new Map<number, Opening>();
  /** Where a close that steps back is going: the address it leaves, less the surface. */
  private returning?: Target;
  /** A traversal being undone so the question can be asked from the form's entry. */
  private undoing?: { delta: number; guards: UnsavedGuard[] };

  /**
   * `prefix` is the mount path with no trailing slash; empty at the root. With
   * `memory`, the store keeps its location in memory, starting `at` it, and
   * tells and hears what `shares` does; otherwise it follows the browser's,
   * in the surroundings `embedding` describes, over what `environment` gives.
   */
  constructor(
    readonly prefix: string,
    memory?: { at: HostLocation; shares: HostStore },
    embedding?: Embedding,
    environment?: PageEnvironment,
  ) {
    this.channels = memory?.shares.channels ?? this.ownChannels(embedding ?? readEmbedding(), environment);
    this.queries = memory?.shares.queries ?? new QueryReads(this.fetch, this.onChanged, this.channels.validators);
    if (memory) {
      this.host = this.hostAt(memory.at);
      this.position = 0;
      return;
    }
    this.host = this.hostAt(this.locationOf(window.location));
    const stamped = positionOf(window.history.state);
    this.position = stamped ?? 0;
    if (stamped === undefined) window.history.replaceState({ ...window.history.state, [POSITION]: 0 }, "");
  }

  /** What one application's stores share, made by the application's own. */
  private ownChannels(embedding: Embedding, given: PageEnvironment | undefined): Channels {
    const validators = new Validators();
    const browser = browserEnvironment(embedding);
    const environment: Required<PageEnvironment> = { fetch: (input, init) => globalThis.fetch(input, init), report: browser.report, ...given };
    const order = new WriteOrder({ announce: (path) => this.notifyRefresh(path), readsSettled: (path) => validators.settled(path) });
    return { changes: new Map(), kept: new Set(), rereads: new Map(), writes: new Map(), validators, order, toasts: new ToastBoard(), preferences: new PreferenceBoard(), beforeRequest: new Set(), identity: new PageIdentity(this.prefix, { ...browser, ...environment }), environment, ...(embedding.openTab === undefined ? {} : { openTab: embedding.openTab }) };
  }

  /** The order every write of the application is sent in, which a page opened over it shares. */
  get order(): WriteOrder {
    return this.channels.order;
  }

  /** Who the application's requests are sent as: whether it holds a token, and
   *  `authorized` for a request `fetch` cannot make. `fetch` sends every other. */
  get identity(): PageIdentity {
    return this.channels.identity;
  }

  /** Report what the page's reader cannot fix. */
  readonly report = (message: string): void => this.channels.environment.report(message);

  /** The application's toasts, which a page opened over it posts into too. */
  get toasts(): ToastBoard {
    return this.channels.toasts;
  }

  /** Each set of date range presets' pins and default, which a page opened over the application shares. */
  get preferences(): PreferenceBoard {
    return this.channels.preferences;
  }

  /** A component's toast: its words as written, its link resolved as `navigate` resolves it. */
  readonly toast = (options: { text: string; tone?: ToastTone; link?: { to: string; label: string } }): { dismiss(): void } => {
    const { text, tone = "info", link } = options;
    const literal = (words: string): WireText => ({ message: words === "" ? [] : [words], lang: "und" });
    let toLink: ToastWire["link"];
    if (link !== undefined) {
      const target = this.resolve(link.to);
      toLink = { label: literal(link.label), to: { type: "navigate", href: { path: { value: target.path + target.search + target.hash }, pathParams: {}, queryParams: {} } } };
    }
    const key = this.toasts.post({ type: "toast", text: literal(text), tone, ...(toLink && { link: toLink }) }, {});
    return { dismiss: () => this.toasts.withdraw(key) };
  };

  readonly subscribe = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  };

  readonly snapshot = (): Host => this.host;

  /** Whether the user is being asked about unsaved input. */
  readonly asking = (): boolean => this.question !== undefined;

  /**
   * Take the browser's own address as the location — after back or forward.
   * A traversal that would close a form holding unsaved input is first undone,
   * so the address, the history and the form are as they were while the user
   * is asked; leaving replays it. What the page's filter bars hold travels
   * with the page: an entry of the same page is brought up to it.
   */
  readonly syncFromAddress = (): void => {
    const location = this.locationOf(window.location);
    const position = positionOf(window.history.state);
    if (this.returning) {
      // A close arriving at the entry before the opening: that entry becomes
      // the address the close left, less the surface, and nothing in between
      // is shown or asked about.
      const target = this.returning;
      this.returning = undefined;
      this.position = position ?? this.position - 1;
      this.write(target, true);
      return;
    }
    if (this.undoing) {
      const { delta, guards } = this.undoing;
      this.undoing = undefined;
      this.ask(guards, () => window.history.go(delta));
      return;
    }
    const closing = this.closedBy(location);
    if (closing.length > 0 && position !== undefined && position !== this.position) {
      this.undoing = { delta: position - this.position, guards: closing };
      window.history.go(this.position - position);
      return;
    }
    if (position === undefined) return this.moveTo(location);
    this.position = position;
    const carried = location.path === this.host.location.path ? withFiltersOf(location.search, this.host.location.search) : undefined;
    if (carried === undefined) this.moveTo(location);
    else this.write({ ...location, search: carried }, true);
  };

  /** Hold a form's unsaved input until the returned function is called. The
   *  browser's own prompt on leaving the document is armed while any is held. */
  readonly guard = (guard: UnsavedGuard): (() => void) => {
    this.guards.add(guard);
    this.guarded();
    return () => {
      this.guards.delete(guard);
      this.guarded();
    };
  };

  /** A component's unsaved input, held as a form's is: shown while the application stays on the path it is on when it moves. `discard` runs when the viewer chooses to leave, the hold ended before it. */
  readonly holdUnsaved = (discard?: () => void): (() => void) => {
    let held = true;
    const guard: UnsavedGuard = {
      shows: (to) => to.path === this.host.location.path,
      discard: () => {
        if (!held) return;
        end();
        discard?.();
      },
    };
    const release = this.guard(guard);
    const end = () => {
      held = false;
      release();
    };
    return end;
  };

  /** What follows a form starting or ending to hold unsaved input. */
  protected guarded(): void {
    this.armUnload();
  }

  /** Ask whether the input these forms hold may be dropped; `perform` runs
   *  once it is. Several forms are one question. `settled` is told the answer:
   *  whether `perform` ran — false too when another question replaces this one. */
  readonly ask = (guards: UnsavedGuard[], perform: () => void, settled?: (moved: boolean) => void): void => this.askAbout(guards, perform, settled);

  protected askAbout(guards: UnsavedGuard[], perform: () => void, settled?: (moved: boolean) => void): void {
    const replaced = this.question;
    this.question = { guards, perform, settled };
    this.notify();
    replaced?.settled?.(false);
  }

  readonly answer = (leave: boolean): void => {
    const question = this.question;
    if (!question) return;
    this.question = undefined;
    this.notify();
    if (leave) {
      for (const guard of question.guards) guard.discard();
      question.perform();
    }
    question.settled?.(leave);
  };

  /**
   * Open a surface of the current page under its name. `replaces` names every
   * surface it takes the place of, itself included: with one of them already
   * in the address it takes that entry, and otherwise adds one.
   */
  readonly open = (name: string, value: string, replaces: (string | undefined)[]): void => this.openSurface(name, value, replaces);

  protected openSurface(name: string, value: string, replaces: (string | undefined)[]): void {
    const { location } = this.host;
    const taken = replaces.some((replaced) => replaced !== undefined && openValue(location.search, replaced) !== undefined);
    const target = { ...location, search: withOpen(location.search, replaces, { name, value }) };
    this.request(target, () => {
      const added = this.openings.get(this.position);
      this.write(target, taken);
      // An entry added for a surface this one replaces is now this one's.
      const replaced = added !== undefined && !added.page && replaces.some((each) => each !== undefined && added.key === openKey(each));
      if (!taken || replaced) this.openings.set(this.position, { key: openKey(name), path: target.path, page: false });
    });
  }

  /**
   * Close one surface: the address as it is, less that surface. Reached by
   * going back when the current entry is the one its opening added, the entry
   * arrived at being brought up to that address; otherwise by replacing the
   * current entry. Nothing is asked: whoever owns a form asks before closing it.
   */
  readonly close = (name: string): void => this.closeSurface(name);

  protected closeSurface(name: string): void {
    if (this.returning) {
      // A close already stepping back arrives without this surface too.
      this.returning = { ...this.returning, search: withOpen(this.returning.search, [name]) };
      return;
    }
    const { location } = this.host;
    const target = { ...location, search: withOpen(location.search, [name]) };
    const added = this.openings.get(this.position);
    if (added !== undefined && !added.page && added.key === openKey(name)) {
      this.returning = target;
      window.history.back();
    } else this.write(target, true);
  }

  /**
   * Open a page in a surface: its address `value` kept under the page key of
   * the surface named `name`, or held in memory when `name` is absent. Every
   * page key the address holds now is dropped. `replacing` says a page is open
   * now: this one takes its history entry. Otherwise one kept in the address
   * adds an entry, and one held in memory writes nothing.
   */
  readonly openPage = (name: string | undefined, value: string, replacing: boolean): void => {
    if (!replacing && name === undefined) return;
    const { location } = this.host;
    const target = { ...location, search: withPage(location.search, name === undefined ? undefined : { name, value }) };
    this.request(target, () => {
      const added = this.openings.get(this.position);
      this.write(target, replacing);
      // The entry an opened page added is the page's that takes its place.
      if (!replacing || added?.page) this.openings.set(this.position, { key: name === undefined ? undefined : pageKey(name), path: target.path, page: true });
    });
  };

  /**
   * Close the opened page: the address as it is, less every page key. Reached
   * by going back when the current entry is the one an opened page added,
   * otherwise by replacing the current entry where the address names one.
   */
  readonly closePage = (): void => {
    const { location } = this.host;
    const target = { ...location, search: withPage(location.search) };
    if (this.returning) {
      this.returning = { ...this.returning, search: withPage(this.returning.search) };
      return;
    }
    if (this.openings.get(this.position)?.page) {
      this.returning = target;
      window.history.back();
    } else if (target.search !== location.search) this.write(target, true);
  };

  /** Drop every page key the address holds but the one of the surface named `kept`, replacing the entry. */
  readonly keepOnlyPage = (kept: string | undefined): void => {
    const { location } = this.host;
    const search = withOnlyPage(location.search, kept);
    if (search !== location.search) this.write({ ...location, search }, true);
  };

  /**
   * Move the application to an app-relative reference, asking first about the
   * unsaved input of the forms the move closes and of `also`; `then` runs as
   * the move happens. Resolves with whether it happened.
   */
  readonly go = (to: string, then: () => void, also: readonly UnsavedGuard[] = []): Promise<boolean> => {
    const target = this.resolve(to);
    const closing = [...new Set([...this.closedBy(target), ...also])];
    const perform = () => {
      then();
      this.write(target, false);
    };
    if (closing.length === 0) {
      perform();
      return Promise.resolve(true);
    }
    return new Promise((settled) => this.askAbout(closing, perform, settled));
  };

  /** Move to an address within the application, as a destination moving there does: from a page opened over another, the application moves.
   *  Resolves with whether the move happened, once it has or the user chose to stay. */
  follow(to: string): Promise<boolean> {
    return this.navigateTo(to);
  }

  private readonly warnUnload = (event: BeforeUnloadEvent): void => {
    event.preventDefault();
    event.returnValue = "";
  };

  private armed = false;

  private armUnload(): void {
    const needed = this.guards.size > 0;
    if (needed === this.armed) return;
    this.armed = needed;
    if (needed) window.addEventListener("beforeunload", this.warnUnload);
    else window.removeEventListener("beforeunload", this.warnUnload);
  }

  private notify(): void {
    for (const watcher of [...this.watchers]) watcher();
  }

  /** The forms holding unsaved input that a location would close. */
  private closedBy(target: HostLocation): UnsavedGuard[] {
    return [...this.guards].filter((guard) => !guard.shows(target));
  }

  /** Move, unless that would close a form holding unsaved input: then ask. Resolves with whether it moved. */
  protected request(target: Target, move: () => void): Promise<boolean> {
    const closing = this.closedBy(target);
    if (closing.length === 0) {
      move();
      return Promise.resolve(true);
    }
    return new Promise((settled) => this.askAbout(closing, move, settled));
  }

  protected write(target: Target, replace: boolean): void {
    const address = this.prefix + target.path + target.search + target.hash;
    if (replace) {
      const current = this.locationOf(window.location);
      if (current.path !== target.path || current.search !== target.search || current.hash !== target.hash) {
        window.history.replaceState({ [POSITION]: this.position }, "", address);
      }
      const added = this.openings.get(this.position);
      if (added && (added.path !== target.path || (added.key !== undefined && !new URLSearchParams(target.search).has(added.key)))) this.openings.delete(this.position);
      // The entry after this one was added from the page this one no longer is.
      if (current.path !== target.path) this.openings.delete(this.position + 1);
    } else {
      this.position += 1;
      window.history.pushState({ [POSITION]: this.position }, "", address);
      // Whatever lay ahead is gone.
      for (const position of [...this.openings.keys()]) if (position >= this.position) this.openings.delete(position);
    }
    this.moveTo(target);
  }

  private locationOf(address: { pathname: string; search: string; hash: string }): HostLocation {
    const path = address.pathname.startsWith(this.prefix) ? address.pathname.slice(this.prefix.length) : address.pathname;
    return { path: path || "/", search: address.search, hash: address.hash };
  }

  private hostAt(location: HostLocation): Host {
    return {
      location,
      navigate: (to, options) => this.navigateTo(to, options),
      href: this.href,
      fetch: this.fetch,
      notifyChanged: this.notifyChanged,
      onChanged: this.onChanged,
      toast: this.toast,
      draw: drawn,
      holdUnsaved: this.holdUnsaved,
    };
  }

  protected moveTo(location: HostLocation): void {
    const current = this.host.location;
    if (current.path === location.path && current.search === location.search && current.hash === location.hash) return;
    this.host = this.hostAt(location);
    this.notify();
  }

  /** An app-relative reference resolved against the current location, or
   *  nothing when it names a scheme or resolves to another host. */
  private resolveLocal(to: string): Target | undefined {
    const { path, search, hash } = this.host.location;
    const base = new URL(path + search + hash, "http://telo.invalid");
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(to)) return undefined;
    let url: URL;
    try {
      url = new URL(to, base);
    } catch {
      // Not a reference a URL can be made of: it resolves to nothing.
      return undefined;
    }
    if (url.origin !== base.origin) return undefined;
    return { path: url.pathname, search: url.search, hash: url.hash };
  }

  protected resolve(to: string): Target {
    const target = this.resolveLocal(to);
    if (!target) {
      throw new TypeError(
        `'${to}' is not an app-relative reference: it names a scheme or a host. Use a path, a query or a fragment of this application.`,
      );
    }
    return target;
  }

  /** Whether the page is framed, so what the application does not serve opens in a new tab. */
  get framed(): boolean {
    return this.channels.openTab !== undefined;
  }

  /** Load another document: an address outside the application, or one of it no
   *  page declares. In place of this one, or in a new tab when framed. */
  leave(href: string): void {
    if (this.channels.openTab) this.channels.openTab(href);
    else window.location.assign(href);
  }

  /** The address of a reference inside this application, for the renderer's own
   *  links: nothing — never a throw — when it does not resolve inside it. */
  readonly localHref = (to: string): string | undefined => {
    const target = this.resolveLocal(to);
    return target && this.prefix + target.path + target.search + target.hash;
  };

  protected navigateTo(to: string, options?: { replace?: boolean }): Promise<boolean> {
    const target = this.resolve(to);
    return this.request(target, () => this.write(target, options?.replace === true));
  }

  private readonly href = (to: string): string => {
    const target = this.resolve(to);
    return this.prefix + target.path + target.search + target.hash;
  };

  /** Run `listener` before every request this application sends. */
  readonly onBeforeRequest = (listener: () => void): (() => void) => {
    this.channels.beforeRequest.add(listener);
    return () => this.channels.beforeRequest.delete(listener);
  };

  /** `input` sent as the platform sends it, with the page's credential when it is the application's own. */
  private readonly send = (input: RequestInfo | URL, init: RequestInit | undefined, address: string): Promise<Response> => {
    const headers = init?.headers ?? (input instanceof Request ? input.headers : undefined);
    // A caller that wrote its own credential keeps it.
    if (new Headers(headers).has("authorization")) return this.channels.environment.fetch(input, { credentials: "same-origin", ...init });
    let body = init?.body;
    return this.channels.identity.authorized(address, async (authorization) => {
      if (authorization === undefined) return this.channels.environment.fetch(input, { credentials: "same-origin", ...init });
      // A stream can be read once, and a refused request is sent again.
      if (body instanceof ReadableStream) body = await new Response(body).arrayBuffer();
      const credentialed = new Headers(headers);
      credentialed.set("authorization", authorization);
      return this.channels.environment.fetch(input instanceof Request ? input.clone() : input, {
        credentials: "same-origin",
        ...init,
        ...(body === undefined ? {} : { body }),
        headers: credentialed,
      });
    });
  };

  /** Requests go through the validators: a write carries the `If-Match` kept for a read of its path, an answer's `ETag` is kept while a node reads the path, and a refused precondition tells the readers of its path. */
  private readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    for (const listener of [...this.channels.beforeRequest]) listener();
    const address = input instanceof Request ? input.url : String(input);
    const url = new URL(address, window.location.href);
    const sameOrigin = url.origin === window.location.origin;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const path = sameOrigin ? changeKey(url.pathname.startsWith(this.prefix) ? url.pathname.slice(this.prefix.length) || "/" : url.pathname) : undefined;
    let sent = init;
    const kept = path === undefined || input instanceof Request ? undefined : this.channels.validators.ifMatch(method, path);
    if (kept !== undefined) {
      const headers = new Headers(init?.headers);
      if (!headers.has("if-match")) headers.set("if-match", kept);
      sent = { ...init, headers };
    }
    const response = await (sameOrigin ? this.send(input, sent, url.href) : this.channels.environment.fetch(input, sent));
    if (path !== undefined) {
      this.channels.validators.answered(method, path, response.status, response.headers.get("etag"));
      if (response.status === 412) this.notifyChanged(path);
    }
    return response;
  };

  /** Readers and writers meet at the encoded app-relative path, the query left out. */
  private readonly notifyChanged = (path: string): void => {
    for (const listener of [...(this.channels.changes.get(changeKey(path) ?? path) ?? [])]) listener();
  };

  /** Say that every reader a refresh covers changed: the one at its path, or each whose path its wildcards match. */
  readonly notifyRefresh = (refresh: Refresh): void => {
    if (!refresh.wildcard) return this.notifyChanged(refresh.path);
    for (const [key, listeners] of [...this.channels.changes]) {
      if (refreshCovers(refresh, key)) for (const listener of [...listeners]) listener();
    }
  };

  private readonly onChanged = (path: string, listener: () => void): (() => void) => {
    const key = changeKey(path) ?? path;
    const listeners = this.channels.changes.get(key) ?? new Set();
    this.channels.changes.set(key, listeners);
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  /** Tell every entry mounted in the document of a change another made to the values it keeps, at this store's address. */
  readonly kept = (change: KeptChange): void => {
    for (const listener of [...this.channels.kept]) listener({ ...change, at: this });
  };

  /** Call `listener` with each change an entry makes to the values it keeps. */
  readonly onKept = (listener: (change: KeptChange) => void): (() => void) => {
    this.channels.kept.add(listener);
    return () => this.channels.kept.delete(listener);
  };

  /** Say that a listing over the collection at `basePath` reads itself again on
   *  its timer, so the facet requests over it read again with it. Nothing else is told. */
  readonly reread = (basePath: string): void => {
    for (const listener of [...(this.channels.rereads.get(changeKey(basePath) ?? basePath) ?? [])]) listener();
  };

  /** Call `listener` whenever a listing over `basePath` reads itself again on its timer. */
  readonly onReread = (basePath: string, listener: () => void): (() => void) => {
    const key = changeKey(basePath) ?? basePath;
    const listeners = this.channels.rereads.get(key) ?? new Set();
    this.channels.rereads.set(key, listeners);
    listeners.add(listener);
    return () => listeners.delete(listener);
  };


  /** Say that a write to the collection at `basePath` answered with this
   *  record, so wherever it is drawn it is drawn from that answer. */
  readonly written = (basePath: string, record: Record<string, unknown>): void => {
    for (const listener of [...(this.channels.writes.get(basePath) ?? [])]) listener(record);
  };

  /** Call `listener` with each record a write to the collection answered with. */
  readonly onWritten = (basePath: string, listener: (record: Record<string, unknown>) => void): (() => void) => {
    const listeners = this.channels.writes.get(basePath) ?? new Set();
    this.channels.writes.set(basePath, listeners);
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
}

export const HostContext = createContext<HostStore | null>(null);

/** The store behind the application being rendered. */
export function useHostStore(): HostStore {
  const store = useContext(HostContext);
  if (!store) {
    throw new Error("The renderer drew a node outside an application.");
  }
  return store;
}

/** Told every response a request drawn beneath it got — how a reader learns
 *  that something inside its content was refused. Innermost first. */
export type ResponseWatcher = (response: Response) => void;

export const ResponseWatchContext = createContext<readonly ResponseWatcher[]>([]);

/** What draws nodes beneath a component, given by the application: the nodes read the host, so it cannot name them. */
export const NodeDrawingContext = createContext<ComponentType<{ nodes: readonly unknown[] }> | undefined>(undefined);

function Drawn({ nodes }: { nodes: readonly unknown[] }): ReactElement {
  return createElement(useContext(NodeDrawingContext)!, { nodes });
}
const drawn = (nodes: readonly unknown[]): ReactElement => createElement(Drawn, { nodes });

/** The host object; the caller re-renders when `location` changes. Its `fetch`
 *  reports each response to the readers the caller is drawn inside, and what it
 *  holds unsaved is held no more once the caller unmounts. */
export function useHost(): Host {
  const store = useContext(HostContext);
  if (!store) {
    throw new Error("useHost() was called outside a component the host renders.");
  }
  const host = useSyncExternalStore(store.subscribe, store.snapshot);
  const watchers = useContext(ResponseWatchContext);
  const holds = useRef(new Set<() => void>()).current;
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      holds.forEach((end) => end());
    };
  }, []);
  return useMemo(() => {
    const holdUnsaved: Host["holdUnsaved"] = (discard) => {
      // Nothing would end a hold taken once the caller is gone.
      if (unmounted.current) return () => {};
      const release = host.holdUnsaved(discard);
      const end = () => {
        holds.delete(end);
        release();
      };
      holds.add(end);
      return end;
    };
    if (watchers.length === 0) return { ...host, holdUnsaved };
    const fetch: Host["fetch"] = async (input, init) => {
      const response = await host.fetch(input, init);
      for (const watcher of watchers) watcher(response);
      return response;
    };
    return { ...host, fetch, holdUnsaved };
  }, [host, watchers]);
}
