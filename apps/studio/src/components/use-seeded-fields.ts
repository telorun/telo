import { useCallback, useEffect, useRef, useState } from "react";
import { sameManifestValue } from "../lib/manifest-value-equality";

type Fields = Record<string, unknown>;

const NOTHING: Fields = {};
const UNSEEDED: { scope: string | null; fields: Fields } = { scope: null, fields: NOTHING };

/** How many of a form's writes may be unanswered at once. */
const MAX_UNANSWERED = 8;

export interface SeededFields {
  /** What the form shows: its own copy, empty in the render before a new scope
   *  is seeded. */
  fields: Fields;
  /** The form's copy at this moment, for code that runs between renders;
   *  undefined once `scope` is no longer what it is a copy for. */
  latest(scope: string | null): Fields | undefined;
  /** An edit that waits to be written: until then the copy follows nothing. */
  edit(change: Fields | ((current: Fields) => Fields)): void;
  /** Whether an edit waits to be written. */
  dirty(): boolean;
  /** The waiting edit is not to be written. */
  discard(): void;
  /** `written` was handed to the host, which answers with it later. */
  wrote(written: Fields): void;
}

/**
 * A form's copy of fields the host owns: seeded when the SCOPE changes — another
 * resource or pointer — and afterwards following only a change that did not come
 * from the form. The host re-derives on every commit and every re-analysis, each
 * time with new objects and, while the user is still typing, with what was
 * written a moment ago: a copy equal to what the form holds, or to a write still
 * unanswered, is ignored, and one with a waiting edit keeps its text.
 */
export function useSeededFields({
  scope,
  host,
  comparable = same,
  startSeeded = false,
  onSeed,
}: {
  /** Null while there is nothing to edit. */
  scope: string | null;
  host: Fields | undefined;
  /** The part of the fields the form itself writes, as the host answers it. */
  comparable?: (fields: Fields) => Fields;
  /** Hold the host's fields from the first render on, for a form whose scope
   *  never changes; otherwise a scope is seeded right after it first renders, so
   *  a collapsible field starts as an empty one does, open. */
  startSeeded?: boolean;
  /** The scope changed, or there is none any more. */
  onSeed?: () => void;
}): SeededFields {
  const [held, setHeld] = useState(startSeeded ? { scope, fields: host ?? NOTHING } : UNSEEDED);
  const copy = useRef(held);
  const dirty = useRef(false);
  const unanswered = useRef<Fields[]>([]);
  const seededFor = useRef(held.scope);

  const fields = held.scope === scope ? held.fields : NOTHING;
  const scopeRef = useRef(scope);
  const hostRef = useRef(host);
  scopeRef.current = scope;
  hostRef.current = host;
  const comparableRef = useRef(comparable);
  comparableRef.current = comparable;

  const hold = useCallback((next: Fields) => {
    copy.current = { scope: scopeRef.current, fields: next };
    setHeld(copy.current);
  }, []);

  useEffect(() => {
    if (seededFor.current !== scope) {
      seededFor.current = scope;
      unanswered.current = [];
      dirty.current = false;
      hold(host ?? NOTHING);
      onSeed?.();
      return;
    }
    if (dirty.current || host === undefined) return;
    const answer = comparableRef.current(host);
    if (sameManifestValue(answer, comparableRef.current(copy.current.fields))) {
      unanswered.current = [];
      return;
    }
    const echoed = unanswered.current.findIndex((written) => sameManifestValue(written, answer));
    if (echoed >= 0) {
      unanswered.current = unanswered.current.slice(echoed + 1);
      return;
    }
    unanswered.current = [];
    hold(host);
    // Seeding is by the scope's identity; `host` is read for what it holds now.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, host]);

  const latest = useCallback((of: string | null) => (copy.current.scope === of ? copy.current.fields : undefined), []);
  const edit = useCallback(
    (change: Fields | ((current: Fields) => Fields)) => {
      dirty.current = true;
      const current = copy.current.scope === scopeRef.current ? copy.current.fields : (hostRef.current ?? NOTHING);
      hold(typeof change === "function" ? change(current) : change);
    },
    [hold],
  );
  const isDirty = useCallback(() => dirty.current, []);
  const discard = useCallback(() => {
    dirty.current = false;
  }, []);
  const wrote = useCallback((written: Fields) => {
    dirty.current = false;
    unanswered.current = [...unanswered.current, comparableRef.current(written)].slice(-MAX_UNANSWERED);
  }, []);

  return { fields, latest, edit, dirty: isDirty, discard, wrote };
}

function same(fields: Fields): Fields {
  return fields;
}
