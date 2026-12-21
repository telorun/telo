import { useCallback, useEffect, useRef, useState } from "react";

/** A resource a canvas write lands in, naming the box that holds it. */
export interface UpdatedResource {
  kind: string;
  name: string;
}

/** A shorter wait is not worth drawing: it would only flicker. */
export const SHOW_AFTER_MS = 200;

interface Pending {
  hosts: UpdatedResource[];
  /** The module's text when the first of these writes was asked. */
  text: string;
  /** Writes not yet answered. */
  outstanding: number;
}

function useDelayed(active: boolean): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setShown(false);
    };
  }, [active]);
  return active && shown;
}

/**
 * The writes the canvas asked for and does not show yet. `track` runs one write
 * and remembers the boxes it lands in, until `useCanvasBusy` finds it drawn, or
 * finds that it wrote nothing.
 */
export function useCanvasWrites(moduleText: string) {
  const [pending, setPending] = useState<Pending | null>(null);
  const track = useCallback(
    (hosts: UpdatedResource[], write: () => unknown) => {
      setPending((held) => ({
        hosts: [...(held?.hosts ?? []), ...hosts],
        text: held?.text ?? moduleText,
        outstanding: (held?.outstanding ?? 0) + 1,
      }));
      // A failure stays the caller's to report: this only counts the answer.
      void Promise.resolve(write()).finally(() =>
        setPending((held) => held && { ...held, outstanding: held.outstanding - 1 }),
      );
    },
    [moduleText],
  );
  const clear = useCallback(() => setPending(null), []);
  return { pending, track, clear };
}

/**
 * Whether the engine's model was read from the text on screen; null until asked.
 * Asked a tick after either moves: the editor's documents follow the text in an
 * effect of the host, which runs after this one. Neither the order the two arrive
 * in nor a model that comes ahead of its text says anything by itself.
 */
function useModelCurrent(
  text: string,
  writtenText: string,
  graph: unknown,
  modelIsCurrent: () => boolean,
): boolean | null {
  const [read, setRead] = useState<{ text: string; writtenText: string; graph: unknown; current: boolean }>();
  const ask = useRef(modelIsCurrent);
  ask.current = modelIsCurrent;
  useEffect(() => {
    const timer = setTimeout(() => setRead({ text, writtenText, graph, current: ask.current() }), 0);
    return () => clearTimeout(timer);
  }, [text, writtenText, graph]);
  const asked = read && read.text === text && read.writtenText === writtenText && read.graph === graph;
  return asked ? read.current : null;
}

/**
 * What to mark as being updated: the boxes of the tracked writes, or — for a
 * change of the module's text no box is known for (an undo, the module bar, a
 * form) — the canvas as a whole.
 */
export function useCanvasBusy({
  writes: { pending, clear },
  moduleText,
  writtenText,
  engineGraph,
  modelIsCurrent,
  drawn,
  failed,
  shownAlready,
}: {
  writes: ReturnType<typeof useCanvasWrites>;
  moduleText: string;
  /** The module's files as written; they can move after the text announced ahead of them. */
  writtenText: string;
  engineGraph: unknown;
  /** Whether the engine's model was read from the documents the editor holds. */
  modelIsCurrent: () => boolean;
  /** The layout on screen is the current graph's. */
  drawn: boolean;
  /** The graph could not be laid out, so it will not be drawn. */
  failed: boolean;
  /** The change is on screen ahead of the engine: a move, a removal, an undone picture. */
  shownAlready: boolean;
}): { hosts: UpdatedResource[]; canvas: boolean } {
  const current = useModelCurrent(moduleText, writtenText, engineGraph, modelIsCurrent);
  const over =
    !!pending &&
    pending.outstanding === 0 &&
    (failed || moduleText === pending.text || (current === true && drawn));
  useEffect(() => {
    if (over) clear();
  }, [over, clear]);

  const boxes = useDelayed(!!pending && !over);
  const canvas = useDelayed(!pending && !shownAlready && !failed && current === false);
  return { hosts: boxes && pending ? pending.hosts : [], canvas };
}
