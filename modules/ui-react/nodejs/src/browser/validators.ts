import { changeKey } from "./address-wire.js";

/** Methods that carry the kept validator as `If-Match`. */
const CONDITIONAL = new Set(["PATCH", "PUT", "DELETE"]);
/** Methods whose success answer is the record at the request's own path. */
const RECORD_ANSWERS = new Set(["GET", "PATCH", "PUT"]);

/** Whether a request of the method carries an `If-Match` where a validator is kept for it. */
export const conditional = (method: string): boolean => CONDITIONAL.has(method.toUpperCase());

/** An answer's `ETag` where `If-Match` can match it: none for a weak one (`W/…`) or none at all. */
export const strongEtag = (etag: string | null | undefined): string | undefined => (etag && !etag.startsWith("W/") ? etag : undefined);

/** The readers of one path — nodes mounted, and how many of them are shown — and the validator they keep. */
interface Held {
  readers: number;
  shown: number;
  etag?: string;
}

/** One read's hold on a path: said shown or hidden as its nodes are, and let go with the last. */
export interface Reader {
  show(visible: boolean): void;
  release(): void;
}

export const NO_READER: Reader = { show: () => {}, release: () => {} };

/**
 * The `ETag` of the latest answer at each resolved request path (encoded,
 * app-relative, query left out) that a mounted node reads. It is kept while a
 * node reading the path is mounted and dropped with the last, so a closed
 * record page never refuses a later write. A `PATCH`, `PUT` or `DELETE` to the
 * path carries it as `If-Match` only while a reading node is shown: a hidden
 * node's record is not what the viewer acts on. A form's own write to the record
 * it starts from carries the form's validator instead (`form-basis.ts`). A change announced while every
 * reader is hidden drops it. A server that sends no `ETag` leaves nothing kept,
 * and neither does a weak one (`W/…`), which `If-Match` never matches. It also
 * counts the reads in flight per path, which every write to it waits for. Held
 * to `conformance/merge-patch.json`.
 */
export class Validators {
  private readonly held = new Map<string, Held>();
  private readonly reading = new Map<string, number>();
  private readonly waiting = new Map<string, (() => void)[]>();

  /** A read of `path` is mounted, `shown` or not: its answers are kept until the returned reader is released. */
  hold(path: string, shown = false): Reader {
    const key = changeKey(path);
    if (key === undefined) return NO_READER;
    const held = this.held.get(key) ?? { readers: 0, shown: 0 };
    held.readers += 1;
    this.held.set(key, held);
    let visible = false;
    let released = false;
    const reader: Reader = {
      show: (now) => {
        if (released || now === visible) return;
        visible = now;
        held.shown += now ? 1 : -1;
      },
      release: () => {
        if (released) return;
        reader.show(false);
        released = true;
        held.readers -= 1;
        if (held.readers === 0 && this.held.get(key) === held) this.held.delete(key);
      },
    };
    reader.show(shown);
    return reader;
  }

  /** The record at `path` changed: when none of its readers is shown, what they kept no longer describes it. */
  forget(path: string): void {
    const key = changeKey(path);
    const held = key === undefined ? undefined : this.held.get(key);
    if (held && held.shown === 0) delete held.etag;
  }

  /** Take what an answer says: a record answer's `ETag` replaces the kept one (its absence drops it), a removal or a missing record drops it, a refusal keeps it until a read replaces it. */
  answered(method: string, path: string, status: number, etag: string | null | undefined): void {
    const key = changeKey(path);
    const held = key === undefined ? undefined : this.held.get(key);
    if (!held) return;
    if (status >= 200 && status < 300 && RECORD_ANSWERS.has(method.toUpperCase())) {
      held.etag = strongEtag(etag);
    } else if ((status >= 200 && status < 300 && method.toUpperCase() === "DELETE") || status === 404) delete held.etag;
  }

  /** The `If-Match` a request carries: the kept validator of its path while a node reading it is shown, for a write only. */
  ifMatch(method: string, path: string): string | undefined {
    if (!conditional(method)) return undefined;
    const key = changeKey(path);
    const held = key === undefined ? undefined : this.held.get(key);
    return held !== undefined && held.shown > 0 ? held.etag : undefined;
  }

  /** A read of `path` started; the returned function says it answered. */
  started(path: string): () => void {
    const key = changeKey(path);
    if (key === undefined) return () => {};
    this.reading.set(key, (this.reading.get(key) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const left = (this.reading.get(key) ?? 1) - 1;
      if (left > 0) return void this.reading.set(key, left);
      this.reading.delete(key);
      for (const resolve of this.waiting.get(key) ?? []) resolve();
      this.waiting.delete(key);
    };
  }

  /** Resolves once no read of `path` is in flight. */
  settled(path: string): Promise<void> {
    const key = changeKey(path);
    if (key === undefined || !this.reading.has(key)) return Promise.resolve();
    return new Promise((resolve) => this.waiting.set(key, [...(this.waiting.get(key) ?? []), resolve]));
  }
}
