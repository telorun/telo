import { useCallback, useContext, useEffect, useRef, useSyncExternalStore } from "react";
import { ResponseWatchContext, useHostStore, type ResponseWatcher } from "./host.js";
import { keepsAnswer, QueryReads, type AskedNow, type Holder, type QueryRequest, type QueryTerms, type ReadState } from "./query-reads.js";
import { NearContext, VisibleContext } from "./renderer-context.js";
import { useSay } from "./texts.js";

/** One mounted node's share of a read, as it stands at this draw. */
export interface HeldRead {
  /** The read of the request resolved now: absent, or without an outcome, while its first answer is awaited. */
  state: ReadState | undefined;
  /** What was read at the last request that answered: what the node goes on drawing until the new one does. */
  drawn: ReadState | undefined;
  /** What `drawn` holds is out of sight: its read failed without keeping it, or the request could not be made. It stays so while another read is awaited, whichever that is. */
  withdrawn: boolean;
  /** The node's own watcher of responses, never told of its own read. */
  own: ResponseWatcher;
}

/**
 * Holds the read of `request` for the calling node while it is mounted; none
 * while `request` is absent. A request that changes lets the last one go, which
 * aborts it when no other node holds it. `refused` says there is no request
 * because it could not be made; `now` answers it as it is asked at this moment.
 */
export function useHeldRead(terms: QueryTerms, request: QueryRequest | undefined, refused: boolean, now?: () => AskedNow | undefined): HeldRead {
  const reads = useHostStore().queries;
  const say = useSay();
  const visible = useContext(VisibleContext);
  const far = !useContext(NearContext);
  const watchers = useContext(ResponseWatchContext);
  const key = request === undefined ? undefined : QueryReads.keyOf(terms.id, request);

  const current = useRef(key);
  current.current = key;
  const holder = useRef<Holder>(undefined as unknown as Holder);
  holder.current ??= {
    visible,
    far,
    watchers,
    say,
    now,
    own: (response) => {
      if (response.status === 401 && current.current !== undefined) reads.trigger(current.current);
    },
  };
  Object.assign(holder.current, { visible, far, watchers, say, now });

  useEffect(() => (key === undefined || request === undefined ? undefined : reads.hold(key, terms, request, holder.current)), [key]);
  useEffect(() => reads.shown(holder.current), [visible, far]);

  const subscribe = useCallback((listener: () => void) => (key === undefined ? () => {} : reads.subscribe(key, listener)), [key]);
  const state = useSyncExternalStore(subscribe, () => (key === undefined ? undefined : reads.state(key)));
  const last = useRef<ReadState>(undefined);
  if (state?.outcome !== undefined) last.current = state;
  const withheld = useRef<ReadState>(undefined);
  const failed = refused || (state?.outcome?.ok === false && !keepsAnswer(state));
  if (failed) withheld.current = last.current;
  const withdrawn = failed || (state?.outcome === undefined && last.current !== undefined && withheld.current === last.current);
  return { state, drawn: last.current, withdrawn, own: holder.current.own };
}
