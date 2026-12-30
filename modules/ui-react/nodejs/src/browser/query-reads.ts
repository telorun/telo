import { liveMilliseconds } from "./ambient-roots.js";
import type { ResponseWatcher } from "./host.js";
import { NO_READER, strongEtag, type Reader, type Validators } from "./validators.js";
import { findingText, type Say } from "./texts.js";
import { ReloadTimer } from "./timed-reload.js";
import { requestErrorOf, unansweredError, withdraws, type RequestError } from "./ui-error.js";
import { onViewerReturn } from "./viewer-return.js";
import { validate, type JsonSchema } from "./validation.js";

/** What holds for every request one query makes: its identity and when it is read again. */
export interface QueryTerms {
  id: string;
  schema: JsonSchema;
  reloadOn: readonly string[];
  /** Milliseconds; absent when the read is not repeated. */
  reloadEvery?: number;
}

/** One request a query resolved to. */
export interface QueryRequest {
  method: "GET" | "QUERY" | "POST";
  /** What is fetched: the address under the application's mount. */
  url: string;
  /** The app-relative path writers announce a change at; absent for an address leaving the application. */
  changeAt?: string;
  /** The JSON body sent; absent when nothing is. */
  body?: { value: unknown };
  /** Only an answer of the page's own origin is taken: what it holds is drawn as the page's own. */
  sameOrigin?: true;
  /** Where the application is mounted, told to a route answering nodes so the addresses it writes stand under it. */
  mount?: string;
}

/** One answer that succeeded: the record read, and the strong `ETag` a `GET` was answered with; none when it had none. */
export interface ReadAnswer {
  readonly data: Record<string, unknown>;
  readonly etag?: string;
}

export type Outcome = { ok: true; answer: ReadAnswer } | { ok: false; error: RequestError };

/** What one read holds: its last outcome, and the last answer that succeeded with the page's time it arrived at, in milliseconds. */
export interface ReadState {
  outcome?: Outcome;
  answer?: ReadAnswer;
  readAt?: number;
  /** The record of the form the query follows, as that answer was asked for it. */
  form?: Record<string, unknown>;
  /** A failure since then said the viewer may no longer see it, or that it is gone; whatever fails after does not bring it back. */
  withdrawn?: true;
}

/** The header a route answering nodes reads the mount path from, as `ui`'s fragment contract names it; left out at the root. */
const MOUNT_PATH_HEADER = "Telo-Mount-Path";

/** Whether a failed read leaves its last answer on show: it answered the same request before, and nothing withdrew it since. */
export const keepsAnswer = (state: ReadState | undefined): state is ReadState & { answer: ReadAnswer; readAt: number } =>
  state?.outcome?.ok === false && state.answer !== undefined && !state.withdrawn;

/** A request as it is asked at one moment, over the record of the form it follows: a period held by its name is another one a minute later, and the same question. */
export interface AskedNow {
  request: QueryRequest;
  form: Record<string, unknown>;
}

/** A mounted node drawing a query, as the reads see it. */
export interface Holder {
  /** Whether the node is shown. */
  visible: boolean;
  /** Whether the node is far from the viewport, where it sends nothing and is still shown. */
  far?: boolean;
  /** What the node is drawn inside: told each response its read gets. */
  watchers: readonly ResponseWatcher[];
  /** The node's own watcher, given to what it draws; never told of its own read. */
  own: ResponseWatcher;
  say: Say;
  /** The node's request as it is asked now, where it may differ from the one the read is kept under. */
  now?: () => AskedNow | undefined;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
type OnChanged = (path: string, listener: () => void) => () => void;
/** What the reads tell the page's validators: which paths a node reads, when a read is in flight, and a change no read follows. */
type ReadValidators = Pick<Validators, "hold" | "forget" | "started">;

const UNKEPT: ReadValidators = { hold: () => NO_READER, forget: () => {}, started: () => () => {} };

/** One request of one query and every node drawing it. */
class Read {
  readonly holders = new Set<Holder>();
  state: ReadState = {};
  controller?: AbortController;
  /** A trigger arrived while a read was in flight: read once more after it. */
  again = false;
  /** To be read once a holder is in view: never read yet, every holder was hidden since, or a trigger arrived while all were far. */
  wanted = true;
  timer?: ReloadTimer;
  /** The read's hold on its path's validator, told whether a holder is in view. */
  reader: Reader = NO_READER;
  readonly stops: (() => void)[] = [];

  constructor(
    readonly key: string,
    readonly terms: QueryTerms,
    readonly request: QueryRequest,
  ) {}

  get shown(): boolean {
    for (const holder of this.holders) if (holder.visible) return true;
    return false;
  }

  /** A holder the read may send for: shown, and not far. */
  get inView(): Holder | undefined {
    for (const holder of this.holders) if (holder.visible && !holder.far) return holder;
    return undefined;
  }

  /** The texts of a shown holder, else of any. */
  get say(): Say {
    const holders = [...this.holders];
    return (holders.find((holder) => holder.visible) ?? holders[0]).say;
  }
}

/**
 * Every query read of one application: one read per query and resolved
 * request, shared by every node drawing it. A read is held while a mounted node
 * resolves to it, sends only while one of them is in view — again each time one
 * is shown after all were hidden, and as one comes near after a trigger that
 * arrived while all were far — and is dropped, its request in flight aborted, when the
 * last lets go. At most one request is in
 * flight per read; any number of triggers during it cause exactly one more.
 */
export class QueryReads {
  private readonly reads = new Map<string, Read>();
  private readonly holding = new Map<Holder, Read>();
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(
    private readonly fetch: Fetch,
    private readonly onChanged: OnChanged,
    private readonly validators: ReadValidators = UNKEPT,
  ) {}

  /** The key one request of one query is read under: two queries are two reads whatever they resolve to. */
  static keyOf(id: string, request: QueryRequest): string {
    return JSON.stringify([id, request.method, request.url, request.body === undefined ? null : [request.body.value]]);
  }

  /** How many reads are held. */
  get size(): number {
    return this.reads.size;
  }

  state(key: string): ReadState | undefined {
    return this.reads.get(key)?.state;
  }

  readonly subscribe = (key: string, listener: () => void): (() => void) => {
    const listeners = this.listeners.get(key) ?? new Set();
    this.listeners.set(key, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(key);
    };
  };

  /** Hold the read at `key` for a node, creating it; the returned function lets go. */
  hold(key: string, terms: QueryTerms, request: QueryRequest, holder: Holder): () => void {
    let read = this.reads.get(key);
    if (!read) {
      read = new Read(key, terms, request);
      this.reads.set(key, read);
      this.arm(read);
    }
    read.holders.add(holder);
    this.holding.set(holder, read);
    this.follow(read);
    const held = read;
    return () => this.release(held, holder);
  }

  /** Say that a holder was shown or hidden, or went far or came near. */
  shown(holder: Holder): void {
    const read = this.holding.get(holder);
    if (read) this.follow(read);
  }

  /** Read the query at `key` again. */
  trigger(key: string): void {
    const read = this.reads.get(key);
    if (read) this.run(read);
  }

  /** What reads a read again besides its nodes: a change at its path, focus, a timer. */
  private arm(read: Read): void {
    const { terms, request } = read;
    if (request.changeAt !== undefined) {
      // The validator of the path is kept as long as the read is, and sent while a holder is in view.
      read.reader = this.validators.hold(request.changeAt);
      read.stops.push(() => read.reader.release());
      read.stops.push(this.onChanged(request.changeAt, () => this.run(read)));
    }
    if (terms.reloadOn.includes("focus")) {
      read.stops.push(onViewerReturn(() => this.run(read)));
    }
    if (terms.reloadEvery !== undefined) {
      read.timer = new ReloadTimer(
        terms.reloadEvery,
        () => read.controller !== undefined,
        // A tick while far is only remembered: nothing announced a change, so the validator stays.
        () => (read.inView ? this.run(read) : void (read.wanted = true)),
      );
    }
  }

  /** Bring a read up to its holders: its timer runs while one is shown, and what is wanted is read once one is in view. */
  private follow(read: Read): void {
    read.reader.show(read.inView !== undefined);
    if (!read.shown) {
      read.timer?.stop();
      read.wanted = true;
      return;
    }
    read.timer?.start();
    if (read.wanted && read.inView) this.run(read);
  }

  private release(read: Read, holder: Holder): void {
    read.holders.delete(holder);
    if (this.holding.get(holder) === read) this.holding.delete(holder);
    if (read.holders.size > 0) return this.follow(read);
    read.controller?.abort();
    read.timer?.stop();
    for (const stop of read.stops) stop();
    this.reads.delete(read.key);
  }

  private run(read: Read): void {
    if (this.reads.get(read.key) !== read) return;
    if (!read.inView) {
      read.wanted = true;
      // Read again only once in view: until then what it kept does not describe the record, unless a reader of the path is.
      if (read.request.changeAt !== undefined) this.validators.forget(read.request.changeAt);
      return;
    }
    if (read.controller) {
      read.again = true;
      return;
    }
    read.wanted = false;
    const controller = new AbortController();
    read.controller = controller;
    const answered = read.request.changeAt === undefined ? () => {} : this.validators.started(read.request.changeAt);
    const asked = read.inView.now?.();
    const settled = this.answer(read, asked?.request ?? read.request, controller.signal, read.say).catch(
      (error): Outcome => ({
        ok: false,
        error: { code: "ERR_UI_RESPONSE_INVALID", message: error instanceof Error ? error.message : String(error) },
      }),
    );
    void settled.then((outcome) => {
      try {
        if (controller.signal.aborted || this.reads.get(read.key) !== read) return;
        read.controller = undefined;
        read.state = outcome.ok ? { outcome, answer: outcome.answer, readAt: liveMilliseconds(), ...(asked ? { form: asked.form } : {}) } : { ...read.state, outcome, ...(withdraws(outcome.error.status) ? { withdrawn: true } : {}) };
        for (const listener of [...(this.listeners.get(read.key) ?? [])]) listener();
        if (read.again) {
          read.again = false;
          this.run(read);
        }
      } finally {
        // Said after a read run again has started, so a write waiting for the path waits for that one too.
        answered();
      }
    });
  }

  /** The record contract's read: a 2xx JSON object valid against the model; anything else is a failure. */
  private async answer(read: Read, request: QueryRequest, signal: AbortSignal, say: Say): Promise<Outcome> {
    const { method, url, body, mount } = request;
    let response: Response;
    try {
      response = await this.fetch(url, {
        method,
        headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(mount ? { [MOUNT_PATH_HEADER]: mount } : {}) },
        // Neither the address nor a redirect of it may answer from another origin.
        ...(request.sameOrigin ? { mode: "same-origin" as const } : {}),
        ...(body === undefined ? {} : { body: JSON.stringify(body.value) }),
        signal,
      });
    } catch (error) {
      return { ok: false, error: unansweredError(error, say) };
    }
    if (signal.aborted) return { ok: false, error: unansweredError(signal.reason, say) };
    this.tell(read, response);
    let answer: unknown;
    let parsed = true;
    try {
      answer = await response.json();
    } catch {
      // Not JSON: a failure keeps its status, a success is refused below.
      parsed = false;
    }
    if (!response.ok) return { ok: false, error: requestErrorOf(response.status, answer, say) };
    const invalid = (message: string): Outcome => ({ ok: false, error: { status: response.status, code: "ERR_UI_RESPONSE_INVALID", message } });
    if (!parsed) return invalid(say("answerNotJson"));
    if (answer === null || typeof answer !== "object" || Array.isArray(answer)) return invalid(say("answerNotObject"));
    const findings = validate(read.terms.schema, answer, [], { formats: false });
    if (findings.length > 0) return invalid(say("answerNotModel", { detail: findingText(findings[0], say) }));
    return { ok: true, answer: { data: answer as Record<string, unknown>, etag: method === "GET" ? strongEtag(response.headers.get("etag")) : undefined } };
  }

  /** Tell what the read's nodes are drawn inside of its response, once each — never a node drawing this read. */
  private tell(read: Read, response: Response): void {
    const own = new Set([...read.holders].map((holder) => holder.own));
    const told = new Set<ResponseWatcher>();
    for (const holder of read.holders) {
      for (const watcher of holder.watchers) {
        if (own.has(watcher) || told.has(watcher)) continue;
        told.add(watcher);
        watcher(response);
      }
    }
  }
}
