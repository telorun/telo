/**
 * Who the page's requests are sent as, at the renderer's fetch seam: the host's
 * user when the embedding page answers token requests, else a visitor when the
 * application declares `visitor`, else whoever the cookies say. One per loaded
 * page; only the embedding page changes it, by reloading the frame.
 */
import { appRelative } from "./address-wire.js";
import { liveMilliseconds } from "./ambient-roots.js";
import { underMount } from "./renderer-context.js";
import { UiError } from "./ui-error.js";

/** The frame name by which an embedding page says it answers token requests. */
export const TOKEN_FRAME_NAME = "telo:token-provider";
/** The message a framed page asks for the host's token with, answered with `{ token }` on its port. */
export const TOKEN_REQUEST = "telo:token-request";
export const HOST_TOKEN_UNAVAILABLE = "ERR_UI_HOST_TOKEN_UNAVAILABLE";
/** What stands for the failure until the application's texts are known. */
const UNANSWERED = "The site showing this page did not say who is signed in.";

/** How long the embedding page has to answer, and the claim route. */
const ANSWER_MS = 10_000;

/** The application's documents: they carry the host's token and never a visitor's. */
const DOCUMENT = /^\/_telo\/ui\/(app|page|layout)(\/locations)?$/;

/** The application's visitor routes, as the application document carries them. */
export interface VisitorAddresses {
  issue: string;
  claim?: string;
}

/** The embedding page, as token requests are posted to it. */
export interface TokenParent {
  postMessage(message: unknown, targetOrigin: string, transfer: Transferable[]): void;
}

/** What the page's surroundings give it. */
export interface Embedding {
  /** Who answers token requests; absent when not framed, or framed without the name. */
  tokens?: TokenParent;
  /** Opens an address in a new tab; present exactly when the page is framed. */
  openTab?: (href: string) => void;
}

/** The surroundings of a browser window. */
export function readEmbedding(view: Window = window): Embedding {
  if (view.parent === view) return {};
  return {
    openTab: (href) => void view.open(href, "_blank", "noopener"),
    ...(view.name === TOKEN_FRAME_NAME ? { tokens: view.parent } : {}),
  };
}

export interface IdentityClock {
  /** Milliseconds since the epoch. */
  now(): number;
  /** Run `run` once `ms` have passed; the returned function cancels it. */
  after(ms: number, run: () => void): () => void;
}

export interface IdentityEnvironment {
  tokens?: TokenParent;
  /** The page's address, which a relative request is resolved against. */
  base(): string;
  /** The browser's storage; throwing, or absent, means the visitor token is held in memory. */
  storage(): Storage | undefined;
  fetch(input: string, init: RequestInit): Promise<Response>;
  clock: IdentityClock;
  report(message: string): void;
}

export function browserEnvironment(embedding: Embedding): IdentityEnvironment {
  return {
    ...(embedding.tokens === undefined ? {} : { tokens: embedding.tokens }),
    base: () => window.location.href,
    storage: () => window.localStorage,
    fetch: (input, init) => globalThis.fetch(input, init),
    clock: {
      now: liveMilliseconds,
      after: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    },
    report: (message) => console.error(message),
  };
}

export const visitorStorageKey = (mount: string): string => `telo.ui:${mount === "" ? "/" : mount}:visitor`;

/** A visitor token as it is kept. */
interface Visitor {
  token: string;
  /** Milliseconds since the epoch. */
  expiresAt: number;
  issuedAt: number;
}

/** A visitor token to send, or what the issuing route answered instead of one. */
type Issued = { token: string } | { refused: Response };

function parseVisitor(raw: string): Visitor | undefined {
  let held: unknown;
  try {
    held = JSON.parse(raw);
  } catch {
    // Not what this page writes: there is no token here.
    return undefined;
  }
  const record = held as Partial<Visitor> | null;
  return typeof record?.token === "string" && typeof record.expiresAt === "number" && typeof record.issuedAt === "number" ? (record as Visitor) : undefined;
}

/** When a `Retry-After` header allows asking again; undefined for none. */
function retryAt(header: string | null, now: number): number | undefined {
  if (header === null) return undefined;
  const value = header.trim();
  if (/^\d+$/.test(value)) return now + Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : date;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class PageIdentity {
  /** The host's token; held in memory only. */
  private token?: string;
  /** The ask made at load; every request carrying a credential waits for it. */
  private load?: Promise<void>;
  private loadFailed = false;
  private asking?: Promise<string | null>;
  private visitor?: VisitorAddresses;
  private claimed = false;
  private claiming?: Promise<void>;
  private issuing?: Promise<Issued>;
  private blocked?: { until: number; response: Response };
  private memory?: Visitor;
  private storageRefused = false;

  constructor(
    private readonly mount: string,
    private readonly env: IdentityEnvironment,
  ) {
    if (env.tokens) this.askAtLoad();
  }

  /** Ask again after the load's ask got no usable answer. */
  retryLoad(): void {
    if (this.loadFailed) this.askAtLoad();
  }

  /**
   * Take what the application document says of visitors. A page holding both
   * tokens at load claims the visitor's conversations before any request but a
   * document.
   */
  configure(visitor: VisitorAddresses | undefined): void {
    this.visitor = visitor;
    if (this.claimed) return;
    this.claimed = true;
    if (this.token === undefined || visitor?.claim === undefined) return;
    const held = this.read();
    if (held) this.claiming = this.claim(visitor.claim, held.token);
  }

  /** Whether the page holds a token, so that what a browser would load by address is fetched instead. */
  holdsToken(): boolean {
    return this.token !== undefined || (this.visitor !== undefined && this.read() !== undefined);
  }

  /** Whether the caller is a visitor nobody has been issued yet: asking what is theirs would mint one for nothing. */
  unidentified(): boolean {
    if (this.token !== undefined || this.visitor === undefined) return false;
    const held = this.read();
    return held === undefined || this.env.clock.now() >= held.expiresAt;
  }

  /**
   * The answer to a request, sent with the page's credential: `send` is called
   * with the `Authorization` value, or none, and called once more where the
   * credential was refused with 401 and renewed. A request outside the
   * application's own mount and origin is sent with none. So a body `send`
   * reads must survive a second call.
   */
  async authorized(address: string, send: (authorization?: string) => Promise<Response>): Promise<Response> {
    const path = this.underApplication(address);
    if (path === undefined) return send();
    const document = DOCUMENT.test(path);
    if (this.load) await this.load;
    if (!document && this.claiming) await this.claiming;
    if (this.token !== undefined) return this.asUser(send);
    if (document || this.visitor === undefined) return send();
    return this.asVisitor(send);
  }

  private underApplication(address: string): string | undefined {
    const base = new URL(this.env.base());
    const url = new URL(address, base);
    if (url.origin !== base.origin) return undefined;
    if (this.mount === "") return url.pathname;
    return url.pathname === this.mount || url.pathname.startsWith(`${this.mount}/`) ? url.pathname.slice(this.mount.length) || "/" : undefined;
  }

  private askAtLoad(): void {
    this.loadFailed = false;
    this.load = this.ask().then((token) => {
      if (token !== null) this.token = token;
    });
    // Each request waiting on the load is told of the failure; this only records it.
    this.load.catch(() => {
      this.loadFailed = true;
    });
  }

  /** One ask of the embedding page at a time. */
  private ask(): Promise<string | null> {
    if (this.asking) return this.asking;
    const asked = new Promise<string | null>((resolve, reject) => {
      const channel = new MessageChannel();
      const settle = () => {
        cancel();
        channel.port1.close();
      };
      const unusable = () => {
        settle();
        reject(new UiError(HOST_TOKEN_UNAVAILABLE, UNANSWERED, { key: "requestUnauthorized" }));
      };
      const cancel = this.env.clock.after(ANSWER_MS, unusable);
      channel.port1.onmessage = (event: MessageEvent) => {
        const token = (event.data as { token?: unknown } | null)?.token;
        if (token !== null && (typeof token !== "string" || token === "")) return unusable();
        settle();
        resolve(token);
      };
      this.env.tokens!.postMessage({ type: TOKEN_REQUEST }, "*", [channel.port2]);
    });
    this.asking = asked;
    const done = () => {
      this.asking = undefined;
    };
    asked.then(done, done);
    return asked;
  }

  private async asUser(send: (authorization: string) => Promise<Response>): Promise<Response> {
    const sent = this.token!;
    const response = await send(`Bearer ${sent}`);
    if (response.status !== 401) return response;
    // Another request's 401 may have renewed it already.
    let next: string | null = this.token!;
    if (next === sent) {
      next = await this.ask();
      if (next !== null) this.token = next;
    }
    return next === null ? response : send(`Bearer ${next}`);
  }

  private async asVisitor(send: (authorization: string) => Promise<Response>): Promise<Response> {
    const first = await this.visitorToken();
    if ("refused" in first) return first.refused;
    const response = await send(`Visitor ${first.token}`);
    if (response.status !== 401) return response;
    const held = this.read();
    const next = held && held.token !== first.token && this.env.clock.now() < held.expiresAt ? { token: held.token } : await this.issue();
    return "refused" in next ? next.refused : send(`Visitor ${next.token}`);
  }

  private async visitorToken(): Promise<Issued> {
    const held = this.read();
    const now = this.env.clock.now();
    if (!held || now >= held.expiresAt) return this.issue();
    if (now >= held.issuedAt + (held.expiresAt - held.issuedAt) / 2) {
      // The token in hand is still good, so nothing waits for the renewal.
      this.issue().then(
        (renewed) => {
          if ("refused" in renewed && renewed.refused.status !== 429 && renewed.refused.status !== 503) {
            this.env.report(`The visitor token could not be renewed: the issuing route answered ${renewed.refused.status}.`);
          }
        },
        (error: unknown) => this.env.report(`The visitor token could not be renewed: ${reasonOf(error)}`),
      );
    }
    return { token: held.token };
  }

  /** One issuing call at a time, and none before a `Retry-After` has passed. */
  private async issue(): Promise<Issued> {
    if (this.blocked && this.env.clock.now() < this.blocked.until) return { refused: this.blocked.response.clone() };
    this.issuing ??= this.requestToken().finally(() => {
      this.issuing = undefined;
    });
    const issued = await this.issuing;
    return "refused" in issued ? { refused: issued.refused.clone() } : issued;
  }

  private async requestToken(): Promise<Issued> {
    const response = await this.env.fetch(this.routeUrl(this.visitor!.issue, "'visitor.issue'"), {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ token: this.read()?.token ?? null }),
    });
    if (!response.ok) {
      const until = response.status === 429 || response.status === 503 ? retryAt(response.headers.get("retry-after"), this.env.clock.now()) : undefined;
      this.blocked = until === undefined ? undefined : { until, response: response.clone() };
      return { refused: response };
    }
    const body = (await response.json().catch(() => undefined)) as { token?: unknown; expiresAt?: unknown } | undefined;
    const expiresAt = typeof body?.expiresAt === "string" ? Date.parse(body.expiresAt) : Number.NaN;
    if (typeof body?.token !== "string" || body.token === "" || Number.isNaN(expiresAt)) {
      throw new UiError("ERR_UI_RESPONSE_INVALID", "The visitor issuing route answered no token with an expiry.", { key: "requestFailedStatus", values: { status: response.status } });
    }
    this.blocked = undefined;
    this.write({ token: body.token, expiresAt, issuedAt: this.env.clock.now() });
    return { token: body.token };
  }

  /** Move the visitor's conversations to the user; anything but a 200 is reported and tried at the next load. */
  private async claim(address: string, visitorToken: string): Promise<void> {
    const abort = new AbortController();
    let cancel = () => {};
    const deadline = new Promise<never>((_, reject) => {
      cancel = this.env.clock.after(ANSWER_MS, () => {
        abort.abort();
        reject(new Error(`no answer within ${ANSWER_MS / 1000} seconds`));
      });
    });
    try {
      const url = this.routeUrl(address, "'visitor.claim'");
      const response = await Promise.race([
        this.asUser((authorization) =>
          this.env.fetch(url, {
            method: "POST",
            credentials: "same-origin",
            headers: { authorization, "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({ visitorToken }),
            signal: abort.signal,
          }),
        ),
        deadline,
      ]);
      if (response.status === 200) this.forget();
      else this.env.report(`The visitor's conversations were not claimed: the claim route answered ${response.status}.`);
    } catch (error) {
      // The page carries on as the signed-in user and tries at the next load.
      this.env.report(`The visitor's conversations were not claimed: ${reasonOf(error)}`);
    } finally {
      cancel();
    }
  }

  private routeUrl(address: string, where: string): string {
    const resolved = appRelative(address, where);
    if (!resolved.ok) throw new UiError(resolved.error.code, resolved.error.message);
    return underMount(this.mount, resolved.address);
  }

  // The visitor token, in browser storage, or in memory where storage is refused.

  private stored<T>(use: (storage: Storage) => T): T | undefined {
    if (this.storageRefused) return undefined;
    try {
      const storage = this.env.storage();
      if (storage) return use(storage);
    } catch {
      // Refused storage is an expected answer of a browser: memory holds the token instead.
    }
    this.storageRefused = true;
    return undefined;
  }

  private read(): Visitor | undefined {
    const raw = this.stored((storage) => storage.getItem(visitorStorageKey(this.mount)));
    if (this.storageRefused) return this.memory;
    return raw == null ? undefined : parseVisitor(raw);
  }

  private write(visitor: Visitor): void {
    this.memory = visitor;
    this.stored((storage) => storage.setItem(visitorStorageKey(this.mount), JSON.stringify(visitor)));
  }

  private forget(): void {
    this.memory = undefined;
    this.stored((storage) => storage.removeItem(visitorStorageKey(this.mount)));
  }
}
