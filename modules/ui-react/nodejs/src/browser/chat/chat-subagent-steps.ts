import { createContext, useContext, useEffect, useState } from "react";
import type { Block } from "./chat-blocks.js";
import { EntryStateContext } from "./chat-entry-state.js";
import { ChatFailure, type ChatApi, type Entry } from "./chat-protocol.js";

/** What the cards of the chat know of subagent runs and of the turn around them. */
export interface SubagentRuns {
  /** The runs of the turn drawn live, by id. */
  live?: Readonly<Record<string, Block[]>>;
  /** Whether a turn runs, so a stored call without an answer may still be answered. */
  turnRunning: boolean;
  /** A run's stored steps, oldest first. */
  read: (run: string, signal: AbortSignal) => Promise<Entry[]>;
}

export const SubagentRunsContext = createContext<SubagentRuns>({ turnRunning: false, read: async () => [] });

/** Whether the run whose steps are being drawn has ended, so a call of it left unanswered never will be. */
export const RunOverContext = createContext(false);

/** Every page of a run's steps, which the endpoint reads newest first, in the order they are drawn. */
export async function readRunSteps(api: ChatApi, conversation: string, run: string, signal: AbortSignal): Promise<Entry[]> {
  const rows: Entry[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<ChatApi["subagentEntries"]>> = await api.subagentEntries(conversation, run, cursor, signal);
    rows.push(...page.rows);
    cursor = page.next;
  } while (cursor !== null && !signal.aborted);
  return rows.reverse();
}

/**
 * A run's stored steps, read when first drawn. Those of a run whose call is `answered` are kept, so a card scrolled
 * out of view and back is not read again. A stopped run's last step may still be on its way to the store, so its steps
 * are read each time the card opens.
 */
export function useStoredSteps(run: string, over: boolean, answered: boolean): { entries?: Entry[]; failure?: ChatFailure; retry: () => void } {
  const { read } = useContext(SubagentRunsContext);
  const kept = useContext(EntryStateContext);
  const key = `steps:${run}`;
  const [state, setState] = useState<{ entries?: Entry[]; failure?: ChatFailure }>(() => ({ entries: kept?.get(key) as Entry[] | undefined }));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (kept?.has(key)) return;
    const abort = new AbortController();
    void read(run, abort.signal).then(
      (entries) => {
        if (abort.signal.aborted) return;
        if (answered) kept?.set(key, entries);
        setState({ entries });
      },
      (failure: unknown) => {
        if (abort.signal.aborted) return;
        if (!(failure instanceof ChatFailure)) throw failure;
        setState({ failure });
      },
    );
    return () => abort.abort();
  }, [run, over, answered, attempt]);
  return {
    ...state,
    retry: () => {
      setState({});
      setAttempt((now) => now + 1);
    },
  };
}

/**
 * Whether a card's details are open, as the person left them: none until they chose. `placed` keys the choice to the
 * card's place; a run's id keys it too, so it holds when the stored transcript takes the live turn's place.
 */
export function useCardChoice(run: string | undefined, placed: [boolean | undefined, (open: boolean) => void]): [boolean | undefined, (open: boolean) => void] {
  const kept = useContext(EntryStateContext);
  const key = run === undefined ? undefined : `run:${run}`;
  const [at, setAt] = placed;
  const chosen = key === undefined ? undefined : (kept?.get(key) as boolean | undefined);
  return [
    chosen ?? at,
    (open) => {
      if (key !== undefined) kept?.set(key, open);
      setAt(open);
    },
  ];
}
