import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import type { AutosaveWrites, ReadAgain } from "./autosave-writes.js";
import type { FormPrecondition } from "./form-basis.js";
import type { Outcome } from "./mutation-call.js";
import { equal, validate, type JsonSchema } from "./validation.js";

/** What a query or listing naming a form reads of it: whether the form is
 *  placed on the page, and its settled, valid record — absent until it first holds one. */
export interface FormRoot {
  placed: boolean;
  record?: Record<string, unknown>;
  /** The model the record is of, which types `form` where it is read. */
  schema?: JsonSchema;
}

const ABSENT: FormRoot = { placed: false };

/** The writes of a form: `onSubmit`'s or the default write, and `autosave`. */
export type FormWriteName = "submit" | "autosave";

/** What a form holds once it settles: its record, and that record as it is at a later moment. */
export interface SettledEntry {
  record: Record<string, unknown>;
  now: () => Record<string, unknown> | undefined;
}

/**
 * One form on one page, shared by every placement of it: what the placements
 * hold, the record `form` reads, what its input is made against, and its
 * writes and their last answers.
 */
export class FormSession {
  placements = 0;
  /** What the placements hold now, and which placement last changed it. */
  values?: { held: unknown; from: object };
  root: FormRoot = ABSENT;
  /** The record as it is at this moment, where it holds a period by a preset's name and that is another one now. */
  now?: () => Record<string, unknown> | undefined;
  /** Which start the record belongs to: a start at another address discards it. */
  start?: string;
  autosave?: AutosaveWrites;
  /** What the last read again of the record said to `autosave`. */
  readAgain?: ReadAgain;
  /** What the form's input is made against, and the validator its writes carry. */
  precondition?: FormPrecondition;
  /** What the form held when it was last saved, or opened. */
  saved?: unknown;
  /** Each write's last answer, drawn beneath the fields until it is cleared. */
  answers: Partial<Record<FormWriteName, Outcome>> = {};
  /** A submit press is being judged, flushed or sent. */
  submitting = false;
  /** What the page's address would say of each parameter the form writes where it holds none: the query its defaults make. */
  starting = "";
  /** Advanced on every change a placement draws. */
  version = 0;
}

/**
 * The forms drawn on one page, by form id — one per page, and one per page
 * opened over it, kept while that page is drawn. Two placements of one form
 * are one session: they share the values, the writes and what either settles,
 * which is the record every query and listing naming the form reads.
 */
export class FormRecords {
  private readonly sessions = new Map<string, FormSession>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly startingListeners = new Set<() => void>();
  private starting = "";

  /** The session of a form, made the first time it is asked for. */
  session(id: string): FormSession {
    let session = this.sessions.get(id);
    if (!session) {
      session = new FormSession();
      this.sessions.set(id, session);
    }
    return session;
  }

  /** The session of a form placed now; nothing once its last placement has gone. */
  find(id: string): FormSession | undefined {
    return this.sessions.get(id);
  }

  /** Place a form; the returned function takes the placement away, and the last one everything the session held. */
  place(id: string): () => void {
    const session = this.session(id);
    session.placements += 1;
    if (session.placements === 1) this.publish(id, { ...session.root, placed: true });
    return () => {
      session.placements -= 1;
      if (session.placements > 0) return;
      session.autosave?.dispose();
      this.sessions.delete(id);
      this.notify(id);
      this.publishStarting();
    };
  }

  /** What `form` reads of a form now. */
  root(id: string): FormRoot {
    return this.sessions.get(id)?.root ?? ABSENT;
  }

  /** The record `form` reads, as it is asked with at this moment: a period held by a preset's name is resolved again. */
  now(id: string): Record<string, unknown> | undefined {
    const session = this.sessions.get(id);
    return session?.root.record && (session.now?.() ?? session.root.record);
  }

  /**
   * A form starts from what it reads at `start` (the address its values come
   * from): a start other than the one its record was settled under discards
   * the record and what the placements held, so `form` holds nothing until the
   * form is valid again.
   */
  started(id: string, start: string): void {
    const session = this.session(id);
    if (session.start === start) return;
    const restarted = session.start !== undefined;
    session.start = start;
    if (!restarted) return;
    session.values = undefined;
    session.now = undefined;
    session.answers = {};
    session.autosave?.dispose();
    session.autosave = undefined;
    session.readAgain = undefined;
    session.precondition = undefined;
    session.saved = undefined;
    this.publish(id, { placed: session.root.placed });
  }

  /** What a placed form's parameters are where the address holds none of them. */
  startsAt(id: string, query: string): void {
    this.session(id).starting = query;
    this.publishStarting();
  }

  /** The query the defaults of every form on the page make. */
  readonly startingQuery = (): string => this.starting;

  readonly subscribeStarting = (listener: () => void): (() => void) => {
    this.startingListeners.add(listener);
    return () => this.startingListeners.delete(listener);
  };

  private publishStarting(): void {
    const next = [...this.sessions.values()].flatMap(({ starting }) => (starting === "" ? [] : [starting])).join("&");
    if (next === this.starting) return;
    this.starting = next;
    for (const listener of [...this.startingListeners]) listener();
  }

  /** A placement changed what the form holds: every other placement follows. */
  edit(id: string, held: unknown, from: object): void {
    this.session(id).values = { held, from };
    this.notify(id);
  }

  /**
   * The form's record settled: valid against its model, it is the record
   * `form` reads; invalid, `form` keeps the last valid one. `now` answers it
   * with its periods resolved again, or nothing where it holds none by name.
   */
  settle(id: string, schema: JsonSchema, { record, now }: SettledEntry): void {
    const session = this.session(id);
    const settled = settledRecord(schema, session.root.record, record);
    if (settled.valid) session.now = now;
    if (settled.changed) this.publish(id, { placed: session.root.placed, record: settled.record, schema });
  }

  /** Tell every placement of a form, and every reader of its record, that it changed. */
  notify(id: string): void {
    const session = this.sessions.get(id);
    if (session) session.version += 1;
    for (const listener of [...(this.listeners.get(id) ?? [])]) listener();
  }

  readonly subscribe = (id: string, listener: () => void): (() => void) => {
    const listeners = this.listeners.get(id) ?? new Set();
    this.listeners.set(id, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(id);
    };
  };

  private publish(id: string, root: FormRoot): void {
    this.session(id).root = root;
    this.notify(id);
  }
}

/**
 * The record `form` holds once a form's record settles: the settled record
 * when the model holds it valid, else the one it held. `changed` says whether
 * that is another record. Held to `conformance/form-writes.json`.
 */
export function settledRecord(
  schema: JsonSchema,
  held: Record<string, unknown> | undefined,
  record: Record<string, unknown>,
): { record: Record<string, unknown> | undefined; valid: boolean; changed: boolean } {
  if (validate(schema, record).length > 0) return { record: held, valid: false, changed: false };
  return { record, valid: true, changed: held === undefined || !equal(held, record) };
}

/** The forms of the page being drawn. */
export const FormRecordsContext = createContext(new FormRecords());

/** What each parameter a form of the page writes is where the address holds none of it. */
export function useStartingParameters(): URLSearchParams {
  const forms = useContext(FormRecordsContext);
  const query = useSyncExternalStore(forms.subscribeStarting, forms.startingQuery);
  return useMemo(() => new URLSearchParams(query), [query]);
}

/** What `form` reads of the form `id` names on the page drawn; nothing named, nothing read. */
export function useFormRoot(id: string | null): FormRoot | undefined {
  const forms = useContext(FormRecordsContext);
  const subscribe = useCallback((listener: () => void) => (id === null ? () => {} : forms.subscribe(id, listener)), [forms, id]);
  return useSyncExternalStore(subscribe, () => (id === null ? undefined : forms.root(id)));
}
