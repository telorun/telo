import { useContext, useEffect, useRef, type ReactNode } from "react";
import { NearContext, VisibleContext } from "./renderer-context.js";

/** Whether what is drawn here can be seen now: nothing hides it, and it is not far from the viewport. */
export function useInView(): boolean {
  const shown = useContext(VisibleContext);
  const near = useContext(NearContext);
  return shown && near;
}

/**
 * What a reader goes by. It sends only while `inView`. What asks it to read is
 * taken whenever it is `shown`, far from the viewport included, and sent as it
 * comes near. `returns` counts how often it was shown again after being hidden,
 * which reads again whatever happened; coming near does not.
 */
export interface Sight {
  shown: boolean;
  inView: boolean;
  returns: number;
}

/** The sight of the calling component. One first drawn hidden counts its first showing as a return too. */
export function useSight(): Sight {
  const shown = useContext(VisibleContext);
  const inView = useInView();
  const sight = useRef<Sight>({ shown, inView, returns: 0 });
  const held = sight.current;
  if (held.shown !== shown || held.inView !== inView) sight.current = { shown, inView, returns: held.returns + (shown && !held.shown ? 1 : 0) };
  return sight.current;
}

/**
 * What a reader asks as it is about to read: whether it came back into sight
 * since it last asked, so what it holds is read again.
 */
export function useReturned(sight: Sight): () => boolean {
  const handled = useRef(sight.returns);
  return () => {
    const returned = handled.current !== sight.returns;
    handled.current = sight.returns;
    return returned;
  };
}

/**
 * Run `listener` for each change `subscribe` reports while the calling component
 * is shown. One reported while it is hidden is passed over: what a reader holds
 * is read again as it is shown, whatever changed. One reported while it is far
 * is run, so a listener only records what its reader sends once `inView`.
 */
export function useChangesInSight<Of extends unknown[]>(subscribe: ((listener: (...of: Of) => void) => () => void) | undefined, listener: (...of: Of) => void, on: readonly unknown[]): void {
  const { shown } = useSight();
  const latest = useRef({ shown, listener });
  latest.current = { shown, listener };
  useEffect(() => subscribe?.((...of) => void (latest.current.shown && latest.current.listener(...of))), on);
}

/**
 * Content drawn, or kept mounted out of sight: it then holds its state and
 * starts no request, and what it read is read again once it is shown.
 */
export function InSight({ shown, children }: { shown: boolean; children: ReactNode }): ReactNode {
  const visible = useContext(VisibleContext);
  return (
    <div hidden={!shown} style={{ display: shown ? "contents" : "none" }}>
      <VisibleContext.Provider value={visible && shown}>{children}</VisibleContext.Provider>
    </div>
  );
}
