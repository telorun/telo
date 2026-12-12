import { changeKey, type Refresh } from "./address-wire.js";

/** How a write ended: a 2xx, a 4xx, or no answer or another status, whose effect is not known. */
export type WriteClass = "succeeded" | "refused" | "unknown";

/** A write as the order reads it, every path resolved, encoded and app-relative. */
export interface WriteDescription {
  method: string;
  /** The resolved url: its path is named by a `PUT`, `PATCH` or `DELETE`, and announced after an answer. */
  target: string;
  /** Each resolved `invalidates` entry that does not read `result`, a `*` / `**` one as its pattern. */
  invalidates: readonly Refresh[];
  /** The address of the listing's record the write was made on. */
  record?: string;
  /** What an answer also announces and does not name: a listing's own path. */
  also?: readonly string[];
}

/** What sending a write came to: the status it was answered with — none when nothing answered — and what follows a success alone announces besides the write's own paths. */
export interface Sent<T> {
  status: number | undefined;
  value: T;
  announces?: readonly Refresh[];
}

/** What a write found at its turn that it cannot be made — its record no longer valid, its url unresolved — and why: nothing was sent, so it is neither refused nor unknown. */
export interface Unsent<T> {
  unsent: true;
  value: T;
}

/** A write sent, with how it ended; or one not sent: dropped behind a write that did not succeed (no `value`), or found at its turn to be unmakable (`value`, its writer's account). */
export type Written<T> = { sent: true; class: WriteClass; value: T } | { sent: false; value?: T };

/** A path as named: its query left out. */
const exact = (path: string): Refresh => ({ path: changeKey(path) ?? path, wildcard: false });

/** The class of an answer's status; `undefined` is no answer at all. Held to `conformance/write-order.json`. */
export function writeClass(status: number | undefined): WriteClass {
  if (status === undefined) return "unknown";
  if (status >= 200 && status < 300) return "succeeded";
  return status >= 400 && status < 500 ? "refused" : "unknown";
}

/**
 * The paths a write names: a `PUT`, `PATCH` or `DELETE`'s url path, each of its
 * `invalidates` entries and the record it was made on. A `POST`'s url names the
 * handler, not what it changes, and a listing's own path is not named. Held to
 * `conformance/write-order.json`.
 */
export function writeNames(write: WriteDescription): Refresh[] {
  const names: Refresh[] = [];
  if (write.method.toUpperCase() !== "POST") names.push(exact(write.target));
  names.push(...write.invalidates);
  if (write.record !== undefined) names.push(exact(write.record));
  return distinct(names);
}

/** What an answer that succeeded or is unknown announces: the url path, the names, `also`, and `announces`. */
export function writeAnnouncement(write: WriteDescription, announces: readonly Refresh[] = []): Refresh[] {
  return distinct([exact(write.target), ...writeNames(write), ...(write.also ?? []).map(exact), ...announces]);
}

function distinct(paths: Refresh[]): Refresh[] {
  const seen = new Set<string>();
  return paths.filter((each) => {
    const key = `${each.wildcard ? "*" : "="}${each.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

type Segment = { wildcard: "*" | "**" } | { text: string };

const segmentsOf = (name: Refresh): Segment[] =>
  (name.path === "/" ? [] : name.path.slice(1).split("/")).map((text) => (name.wildcard && (text === "*" || text === "**") ? { wildcard: text } : { text }));

/** Whether one segment can be both: a literal equals a literal, and `*` is any one non-empty segment. */
function segmentsMeet(a: Segment, b: Segment): boolean {
  if ("text" in a && "text" in b) return a.text === b.text;
  if ("text" in a) return a.text !== "";
  if ("text" in b) return b.text !== "";
  return true;
}

/** Whether some path is covered by both names: equal paths, a pattern matching a path, or two patterns overlapping. */
export function namesMeet(a: Refresh, b: Refresh): boolean {
  const left = segmentsOf(a);
  const right = segmentsOf(b);
  const seen = new Map<string, boolean>();
  const meet = (i: number, j: number): boolean => {
    const key = `${i},${j}`;
    const known = seen.get(key);
    if (known !== undefined) return known;
    seen.set(key, false);
    let met: boolean;
    if (i === left.length && j === right.length) met = true;
    else if (i < left.length && "wildcard" in left[i] && (left[i] as { wildcard: string }).wildcard === "**") met = meet(i + 1, j) || (j < right.length && meet(i, j + 1));
    else if (j < right.length && "wildcard" in right[j] && (right[j] as { wildcard: string }).wildcard === "**") met = meet(i, j + 1) || (i < left.length && meet(i + 1, j));
    else met = i < left.length && j < right.length && segmentsMeet(left[i], right[j]) && meet(i + 1, j + 1);
    seen.set(key, met);
    return met;
  };
  return meet(0, 0);
}

/** Whether two writes conflict: a path one names equals, matches or overlaps a path the other names. */
export function writesConflict(a: readonly Refresh[], b: readonly Refresh[]): boolean {
  return a.some((left) => b.some((right) => namesMeet(left, right)));
}

/** One write the order holds until it is sent and answered. */
interface Pending {
  names: Refresh[];
  /** The earlier writes it waits for. */
  waiting: Set<Pending>;
  /** The later writes waiting for it. */
  behind: Set<Pending>;
  held: boolean;
  dropped: boolean;
  go(): void;
  drop(): void;
}

/** What the order needs of the page: how an answer is announced, and when the reads of a path have answered. */
export interface WriteOrderPage {
  /** Tell the readers of a path, or of every path a pattern covers, that it changed. */
  announce(path: Refresh): void;
  /** Resolves once no read of the path is in flight. */
  readsSettled(path: string): Promise<void>;
}

const UNPLACED: WriteOrderPage = { announce: () => {}, readsSettled: () => Promise.resolve() };

/**
 * The order of every write one application makes, whoever makes it. A write is
 * held while an earlier write it conflicts with is in flight or held, and sent
 * once every one of those has succeeded; a `PUT`, `PATCH` or `DELETE` first
 * waits for the reads of its path in flight, so it carries the validator they
 * answer with. A write refused (a 4xx) or whose
 * outcome is unknown (no answer, or another status) drops every write held
 * behind it, directly or behind another held write, unsent; an unknown one
 * announces its paths as a success does, so their readers show what the
 * server holds. A write found at its turn to be unmakable sent nothing: the
 * writes behind it go on, and nothing is announced. Held to
 * `conformance/write-order.json`.
 */
export class WriteOrder {
  private readonly unsettled = new Set<Pending>();

  constructor(private readonly page: WriteOrderPage = UNPLACED) {}

  /** Send a write in its turn: `send` makes the request and says how it was answered, and is never called for a write dropped unsent. */
  submit<T>(write: WriteDescription, send: () => Promise<Sent<T> | Unsent<T>>): Promise<Written<T>> {
    return new Promise((resolve, reject) => {
      const names = writeNames(write);
      const target = changeKey(write.target);
      const conditional = write.method.toUpperCase() !== "POST" ? target : undefined;
      const pending: Pending = {
        names,
        waiting: new Set(),
        behind: new Set(),
        held: false,
        dropped: false,
        go: () => void run(),
        drop: () => {
          if (pending.dropped) return;
          pending.dropped = true;
          this.unsettled.delete(pending);
          for (const earlier of pending.waiting) earlier.behind.delete(pending);
          pending.waiting.clear();
          resolve({ sent: false });
          const later = [...pending.behind];
          pending.behind.clear();
          for (const each of later) {
            each.waiting.delete(pending);
            each.drop();
          }
        },
      };
      const run = async () => {
        if (conditional !== undefined) await this.page.readsSettled(conditional);
        let sent: Sent<T> | Unsent<T>;
        try {
          sent = await send();
        } catch (error) {
          this.settle(pending, "unknown");
          reject(error);
          return;
        }
        if ("unsent" in sent) {
          this.settle(pending, "unsent");
          resolve({ sent: false, value: sent.value });
          return;
        }
        const ended = writeClass(sent.status);
        if (ended !== "refused") for (const path of writeAnnouncement(write, ended === "succeeded" ? sent.announces : [])) this.page.announce(path);
        this.settle(pending, ended);
        resolve({ sent: true, class: ended, value: sent.value });
      };
      for (const earlier of this.unsettled) {
        if (!writesConflict(earlier.names, names)) continue;
        pending.waiting.add(earlier);
        earlier.behind.add(pending);
      }
      this.unsettled.add(pending);
      pending.held = pending.waiting.size > 0;
      if (!pending.held) pending.go();
    });
  }

  /** A write answered: the writes behind it go on after a success, or when it sent nothing, and are dropped otherwise. */
  private settle(pending: Pending, ended: WriteClass | "unsent"): void {
    this.unsettled.delete(pending);
    const later = [...pending.behind];
    pending.behind.clear();
    for (const each of later) {
      each.waiting.delete(pending);
      if (ended !== "succeeded" && ended !== "unsent") each.drop();
      else if (each.waiting.size === 0 && !each.dropped) each.go();
    }
  }
}
