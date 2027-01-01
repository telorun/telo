import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { HOST_TOKEN_UNAVAILABLE } from "../identity.js";
import { useSight } from "../sight.js";
import { useReloadEvery } from "../timed-reload.js";
import { applyEvent, emptyTurn, entryNotifications, partName, withTasks, type LiveTurn, type SentFile } from "./chat-blocks.js";
import { joinPages, needsMore, prepend, type BranchView } from "./chat-branch.js";
import type { MessageContext } from "./chat-message-context.js";
import { ChatApi, ChatFailure, type ChatEvent, type ConversationSummary, type Entry, type SubagentRun, type Task, type TurnEndReason, type TurnRequest } from "./chat-protocol.js";
import { TASK_READ_INTERVAL_MS, mergeTasks, reportedOnCall, sameTasks } from "./chat-tasks.js";

const TURN_NOT_FOUND = "ERR_CONVERSATION_TURN_NOT_FOUND";
const TURN_RUNNING = "ERR_CONVERSATION_TURN_RUNNING";
const EMPTY: BranchView = { entries: [], earlier: null };

/** Reconnections tried, without a frame between them, before the viewer is asked. */
const MAX_ATTEMPTS = 5;
/** The wait before reconnection `attempt`, in milliseconds. */
export const reconnectDelay = (attempt: number): number => Math.min(250 * 2 ** (attempt - 1), 4000);

export type Phase = "idle" | "running" | "reconnecting" | "dropped";

type Action =
  | { type: "reset"; turn?: LiveTurn }
  | { type: "event"; event: ChatEvent }
  | { type: "tasks"; tasks: Task[] }
  | { type: "decide"; id: string; approved: boolean; reason?: string }
  | { type: "sent" };

function turnReducer(turn: LiveTurn | undefined, action: Action): LiveTurn | undefined {
  switch (action.type) {
    case "reset":
      return action.turn;
    case "event":
      return turn && applyEvent(turn, action.event);
    case "tasks":
      return turn && withTasks(turn, action.tasks);
    case "decide":
      return (
        turn && {
          ...turn,
          blocks: turn.blocks.map((block) =>
            block.kind === "approval" && block.id === action.id
              ? { ...block, decision: { approved: action.approved, ...(action.reason ? { reason: action.reason } : {}) } }
              : block,
          ),
        }
      );
    case "sent":
      return turn && { ...turn, end: undefined, blocks: turn.blocks.map((block) => (block.kind === "approval" ? { ...block, sent: true } : block)) };
  }
}

/** A turn being followed; `done` once it ended or the follow gave up, so nothing is left to watch. */
interface PendingTurn {
  conversation: string;
  turn: string;
  done: boolean;
}

/** What a message to send holds. */
export interface Outgoing {
  message: string;
  attachments: string[];
  /** Shown while the turn runs: what was attached. */
  files?: SentFile[];
  /** Absent: the latest branch continues. Null: a new root. */
  parent?: string | null;
  /** A message sent before, resent from the transcript: there is nothing of the writer's to give back. */
  resent?: boolean;
}

/** A request sent for a message, under its idempotency key. */
interface Sent {
  key: string;
  request: TurnRequest;
  /** No answer said whether it was admitted, so only the same request under the same key may follow. */
  unknown: boolean;
}

/** A message the server refused because a turn was running, kept until a send of it is admitted. */
export interface Held {
  outgoing: Outgoing;
  /** Whether it continued the branch drawn, so it continues it from wherever that branch has got to. */
  continues: boolean;
  /** The request it was last released as. */
  sent?: Sent;
}

/** Whether the branch ends waiting for a decision, which no message may follow. */
const awaitsApproval = (entries: readonly Entry[]): boolean =>
  [...entries].reverse().find((entry) => entry.toolCalls)?.toolCalls?.some((call) => call.approval?.decision === null) === true;

/** What a turn set aside to be drawn as the live one showed of the user's message. */
function sentBy(entries: readonly Entry[]): LiveTurn["user"] {
  const user = entries.find((entry) => entry.role === "user");
  if (!user) return undefined;
  const text = user.parts.filter((part) => part.type === "text").map((part) => (part as { text: string }).text).join("\n\n");
  const files: SentFile[] = user.parts
    .filter((part) => ["image", "audio", "video", "file"].includes(part.type))
    .map((part) => ({ name: partName(part as { url: string }), image: part.type === "image", url: (part as { url: string }).url }));
  return text !== "" || files.length > 0 ? { text, files } : undefined;
}

const delay = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

const newKey = () => (typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

const requestOf = (conversation: string | undefined, { parent, message, attachments }: Outgoing, approvals?: TurnRequest["approvals"], messageContext?: MessageContext): TurnRequest => ({
  ...(conversation === undefined ? {} : { conversation }),
  ...(parent === undefined ? {} : { parent }),
  message,
  attachments,
  ...(approvals === undefined ? {} : { approvals }),
  ...(messageContext === undefined ? {} : { messageContext }),
});

/** What a held message goes as: the request no answer came for, else `next`, under its last key while it is unchanged. */
function releasedAs({ sent }: Held, next: TurnRequest): Sent {
  if (sent?.unknown) return sent;
  return { request: next, key: sent && JSON.stringify(sent.request) === JSON.stringify(next) ? sent.key : newKey(), unknown: false };
}

/** Whether a refusal leaves the request's idempotency key unusable, so it goes again under a new one. */
const keySpent = (error: ChatFailure): boolean => error.status === 409 || error.code === "ERR_IDEMPOTENCY_KEY_CONFLICT";

/** What a failure leaves of a request: nothing once its key is spent; no answer or a failing server leaves its outcome unknown. */
const afterFailure = (sent: Sent, error: ChatFailure): Sent | undefined => (keySpent(error) ? undefined : { ...sent, unknown: error.transient });

/** What the page learns of the session: a send admitted, a conversation given its id, a turn ended. */
export interface SessionHooks {
  /** A send was admitted (2xx), in a new or an existing conversation, whichever conversation is shown by now. */
  admitted: (conversation: string) => void;
  /** A new conversation was given its id by the first admitted send. */
  assigned: (previous: string | undefined, id: string) => void;
  /** A turn this session started or followed ended, whatever its reason and whichever conversation is shown by now. */
  ended: (conversation: string) => void;
  /** A message was not taken: it goes back to its conversation's draft. Answers what takes it out again. */
  returned: (conversation: string | undefined, message: Outgoing) => () => void;
  /** The context a message sent now carries. */
  messageContext: () => MessageContext | undefined;
  /** Whether a refusal is of that context alone, so the message goes again without it. */
  contextRefused: (context: MessageContext, failure: ChatFailure) => boolean;
}

/**
 * One conversation as it is shown: the branch being read, the turn being
 * written and how it is following. Opening one reads its summary and its latest
 * branch, and tails its turn from the start when that is still running. Sending
 * starts a turn, whose events are read until it ends — reconnecting with the last
 * position when the stream drops — and the branch is read again once it has.
 * While it is idle and the conversation lists background tasks it is read on a
 * timer, so a turn the server starts is followed and a task's end is shown.
 * Every continuation belongs to the conversation that started it: once another is
 * opened, what it was waiting for is dropped on arrival, and its turn runs on. A
 * message the server did not take is the exception: it stays held, or goes back to
 * its conversation's draft with the failure shown when that conversation is opened.
 */
export function useChatSession(api: ChatApi, hooks: SessionHooks) {
  const { shown, inView } = useSight();
  /** What asked for the conversation again while the chat was far, sent once as it comes near: a write's read covers the timer's. */
  const owed = useRef<"written" | "tick">(undefined);
  const [conversation, setConversation] = useState<string>();
  const [view, setView] = useState<BranchView>(EMPTY);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  /** Whether the last earlier page failed to be read, so it is read again only when asked. */
  const [earlierFailed, setEarlierFailed] = useState(false);
  const readingEarlier = useRef(false);
  const [loading, setLoading] = useState(false);
  const [live, dispatch] = useReducer(turnReducer, undefined);
  const [phase, setPhase] = useState<Phase>("idle");
  const [failure, setFailure] = useState<ChatFailure>();
  /** Whether opening the conversation failed, so there is nothing to continue. */
  const [unavailable, setUnavailable] = useState(false);
  const [ended, setEnded] = useState<TurnEndReason>();
  /** The open conversation's record; null for a new one, and until it is read. */
  const [summary, setSummary] = useState<ConversationSummary | null>(null);
  /** What the turns' events said of tasks since the conversation was last read between turns. */
  const [reported, setReported] = useState<Task[]>([]);
  /** The tasks asked to stop. */
  const [stopping, setStopping] = useState<ReadonlySet<string>>(() => new Set());
  /** The messages waiting for a running turn to end, by conversation. */
  const holding = useRef(new Map<string, Held>());
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(() => new Map());
  const hold = useCallback((id: string, message: Held | undefined) => {
    if (message) holding.current.set(id, message);
    else holding.current.delete(id);
    setHeld(new Map(holding.current));
  }, []);
  /** The conversations whose held message is on its way. */
  const releasing = useRef(new Set<string>());
  /** The failure of a message put back while its conversation was not shown, by conversation, "" for a new one. */
  const unsent = useRef(new Map<string, { failure: ChatFailure; retry: () => void }>());
  /** Aborted only when the page leaves: for reads a switch of conversation must not stop. */
  const lifetime = useRef(new AbortController());
  const tasks = mergeTasks(summary?.tasks ?? [], reported);
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const liveRef = useRef(live);
  liveRef.current = live;
  const viewRef = useRef(view);
  viewRef.current = view;
  /** Decisions given to a reloaded entry's pending approvals, not yet sent. */
  const given = useRef(new Map<string, { id: string; approved: boolean; reason?: string }>());
  /**
   * `generation` is the ownership token of the opened conversation, aborted when another is opened; `abort` is
   * the token of the turn being followed. A continuation that finds its token aborted writes nothing.
   */
  const current = useRef({ conversation, turn: undefined as string | undefined, pending: undefined as PendingTurn | undefined, generation: new AbortController(), abort: new AbortController() });
  /** Turns of conversations switched away from that are read to their end, so the page hears of it. */
  const watches = useRef(new Map<string, AbortController>());
  current.current.conversation = conversation;
  const retry = useRef<(() => void) | undefined>(undefined);
  const page = useRef(hooks);
  page.current = hooks;

  const entries = view.entries;

  /** The request a message goes as now. */
  const requestNow = (conversation: string | undefined, outgoing: Outgoing, approvals?: TurnRequest["approvals"]) =>
    requestOf(conversation, outgoing, approvals, approvals === undefined ? page.current.messageContext() : undefined);

  /**
   * Starts the turn `sent` asks for. A refusal of its message context alone is not the sender's to fix: the message goes
   * once more without it under a new key, and `sent` becomes that request, which is what may be tried again.
   */
  const startTurn = useCallback(
    async (sent: Sent) => {
      try {
        return await api.startTurn(sent.request, sent.key);
      } catch (error) {
        const { messageContext, ...bare } = sent.request;
        if (!(error instanceof ChatFailure) || messageContext === undefined || !page.current.contextRefused(messageContext, error)) throw error;
        Object.assign(sent, { request: bare, key: newKey(), unknown: false });
        return api.startTurn(sent.request, sent.key);
      }
    },
    [api],
  );

  /** The branch through `through` (else the latest), read newest first until it joins what is drawn. */
  const readBranch = useCallback(
    async (id: string, signal: AbortSignal, through?: string): Promise<BranchView> => {
      const drawn = viewRef.current;
      const pages = [await api.entriesPage(id, { through }, signal)];
      while (!signal.aborted && needsMore(drawn.entries, pages)) pages.push(await api.entriesPage(id, { cursor: pages[pages.length - 1].next }, signal));
      return joinPages(drawn, pages);
    },
    [api],
  );

  const load = useCallback(
    async (id: string, through?: string, signal = current.current.generation.signal): Promise<boolean> => {
      setLoading(true);
      try {
        const branch = await readBranch(id, signal, through);
        if (signal.aborted) return false;
        // Held messages are sent from the branch just read, ahead of its drawing.
        viewRef.current = branch;
        setView(branch);
        return true;
      } catch (error) {
        if (signal.aborted) return false;
        if (!(error instanceof ChatFailure)) throw error;
        setFailure(error);
        retry.current = () => (setFailure(undefined), void load(id, through));
        return false;
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [readBranch],
  );

  /** The open conversation's record, or nothing when it could not be read or another is shown by now. */
  const readSummary = useCallback(
    async (id: string, signal: AbortSignal): Promise<ConversationSummary | undefined> => {
      try {
        const read = await api.conversation(id, signal);
        return !signal.aborted && current.current.conversation === id ? read : undefined;
      } catch (error) {
        if (signal.aborted) return;
        if (!(error instanceof ChatFailure)) throw error;
        setFailure(error);
      }
    },
    [api],
  );

  /** Takes a record read; one read between turns says all there is to say of the tasks. */
  const takeSummary = useCallback((read: ConversationSummary, between: boolean) => {
    setSummary(read);
    if (between) setReported((now) => (now.length === 0 ? now : []));
  }, []);

  const loadEarlier = useCallback(async () => {
    const { earlier } = viewRef.current;
    const id = current.current.conversation;
    if (!earlier || !id || readingEarlier.current) return;
    const { signal } = current.current.generation;
    readingEarlier.current = true;
    setEarlierFailed(false);
    setLoadingEarlier(true);
    try {
      const page = await api.entriesPage(id, { cursor: earlier }, signal);
      if (signal.aborted) return;
      setView((now) => prepend(now, page));
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof ChatFailure)) throw error;
      setFailure(error);
      setEarlierFailed(true);
      retry.current = () => (setFailure(undefined), void loadEarlier());
    } finally {
      if (!signal.aborted) {
        readingEarlier.current = false;
        setLoadingEarlier(false);
      }
    }
  }, [api]);

  /** Sends the message waiting in a conversation, now that the turn it waited for is over. */
  const release = useRef<(id: string) => void>(() => undefined);
  /** Reads the open conversation between turns. */
  const sync = useRef<() => Promise<void>>(async () => undefined);

  const finish = useCallback(
    async (id: string, turn: string, reason: TurnEndReason, signal: AbortSignal) => {
      setEnded(reason);
      // The conversation is read here, which covers whatever was owed.
      owed.current = undefined;
      if (reason === "approval") {
        setPhase("idle");
        page.current.ended(id);
        const read = await readSummary(id, signal);
        if (read) takeSummary(read, true);
        return;
      }
      const error = liveRef.current?.error;
      // The record is read before the branch: what it lists of tasks is then no newer than what the branch holds.
      const read = await readSummary(id, signal);
      const loaded = await load(id, undefined, signal);
      // The turn has ended whichever conversation is shown.
      if (signal.aborted) return (page.current.ended(id), release.current(id));
      if (read) takeSummary(read, true);
      if (loaded) dispatch({ type: "reset" });
      // The branch shown is the one before the turn: it is read again first, and only then may a held message follow it.
      else retry.current = () => (setFailure(undefined), void (signal.aborted ? sync.current() : finish(id, turn, reason, signal)));
      given.current.clear();
      if (error) setFailure(new ChatFailure(error.code, error.detail));
      setPhase("idle");
      page.current.ended(id);
      if (loaded && holding.current.has(id)) release.current(id);
      // The server may have started the next turn already.
      else if (read?.running && read.turn !== turn) void sync.current();
    },
    [load, readSummary, takeSummary],
  );

  /** Changes the latest stored call of `id`, the one an event of a resumed turn is about; false when none is held. */
  const onStoredCall = useCallback((id: string, change: (entry: Entry, call: NonNullable<Entry["toolCalls"]>[number]) => Entry): boolean => {
    const latest = (entries: readonly Entry[]) => [...entries].reverse().find((entry) => entry.toolCalls?.some((call) => call.id === id));
    if (!latest(viewRef.current.entries)) return false;
    setView((now) => {
      const holder = latest(now.entries);
      const call = holder?.toolCalls?.find((each) => each.id === id);
      return holder && call ? { ...now, entries: now.entries.map((entry) => (entry === holder ? change(holder, call) : entry)) } : now;
    });
    return true;
  }, []);

  /** A tool result of a call that an entry already holds, which a resumed turn answers. */
  const settleStored = useCallback(
    (event: ChatEvent): boolean => {
      const result = event as { id: string; result: unknown; isError?: boolean };
      const answer = { id: result.id, result: result.result, ...(result.isError !== undefined ? { isError: result.isError } : {}) };
      return onStoredCall(result.id, (entry) => ({ ...entry, toolResults: [...(entry.toolResults ?? []).filter((each) => each.id !== result.id), answer] }));
    },
    [onStoredCall],
  );

  /** A subagent run started by a call an entry already holds. */
  const startStored = useCallback(
    (run: SubagentRun) => onStoredCall(run.toolCallId, (entry, call) => ({ ...entry, toolCalls: entry.toolCalls?.map((each) => (each === call ? { ...each, subagentRun: run } : each)) })),
    [onStoredCall],
  );

  const run = useCallback(
    async (id: string, turn: string, signal: AbortSignal, pending: PendingTurn, from?: string) => {
      let lastId = from;
      let attempts = 0;
      let reason: TurnEndReason | undefined;
      /** The calls this turn made, which the live turn draws; a stored entry's may share an id with one. */
      const called = new Set<string>();
      /** Whether the live turn is the one drawing the call, rather than a stored entry. */
      const drawnLive = (id: string) => called.has(id) || liveRef.current?.blocks.some((block) => block.kind === "tool" && block.id === id) === true;
      while (!signal.aborted && reason === undefined) {
        let progressed = false;
        try {
          setPhase("running");
          await api.events(turn, lastId, signal, (frame, event) => {
            if (signal.aborted) return;
            progressed = true;
            if (frame !== undefined) lastId = frame;
            if (event.type === "tool-call" || event.type === "tool-call-delta") called.add((event as { id: string }).id);
            if (event.type === "subagent-start") {
              const { subagentRun } = event as { subagentRun: SubagentRun };
              if (subagentRun.parentId === undefined && !drawnLive(subagentRun.toolCallId)) startStored(subagentRun);
            }
            if (event.type === "task") {
              const { task } = event as { task: Task };
              setReported((now) => mergeTasks(now, [task]));
              if (!called.has(task.toolCallId)) {
                setView((now) => {
                  const entries = reportedOnCall(now.entries, task);
                  return entries === now.entries ? now : { ...now, entries };
                });
              }
            }
            if (!(event.type === "tool-result" && !drawnLive((event as { id: string }).id) && settleStored(event))) dispatch({ type: "event", event });
            if (event.type === "turn-end") ((reason = (event as { reason: TurnEndReason }).reason), (pending.done = true));
          });
        } catch (error) {
          if (signal.aborted) return;
          const again = () => (setFailure(undefined), void follow(id, turn, current.current.abort.signal, lastId));
          if (!(error instanceof ChatFailure) || !error.transient) {
            if (!(error instanceof ChatFailure)) throw error;
            if (error.code === TURN_NOT_FOUND) {
              // The turn's events are gone: what it appended is read instead.
              const loaded = await load(id, undefined, signal);
              if (signal.aborted) return;
              if (loaded) dispatch({ type: "reset" });
              setPhase("idle");
              if (loaded) release.current(id);
              else retry.current = again;
              return;
            }
            setFailure(error);
            retry.current = again;
            return setPhase("idle");
          }
        }
        if (reason !== undefined || signal.aborted) break;
        attempts = progressed ? 1 : attempts + 1;
        if (attempts > MAX_ATTEMPTS) {
          retry.current = () => void follow(id, turn, current.current.abort.signal, lastId);
          return setPhase("dropped");
        }
        setPhase("reconnecting");
        await delay(reconnectDelay(attempts), signal);
      }
      if (!signal.aborted && reason !== undefined) await finish(id, turn, reason, signal);
    },
    [api, finish, load, settleStored, startStored],
  );

  const follow = useCallback(
    async (id: string, turn: string, signal: AbortSignal, from?: string) => {
      if (signal.aborted) return;
      // Following takes over from a watch of the same turn.
      watches.current.get(turn)?.abort();
      watches.current.delete(turn);
      const pending: PendingTurn = { conversation: id, turn, done: false };
      current.current.turn = turn;
      current.current.pending = pending;
      try {
        await run(id, turn, signal, pending, from);
      } finally {
        if (!signal.aborted) pending.done = true;
      }
    },
    [run],
  );

  /** Reads a turn's events to its end without drawing them, then tells the page it ended. */
  const watch = useCallback(
    async (id: string, turn: string) => {
      if (watches.current.has(turn)) return;
      const controller = new AbortController();
      const { signal } = controller;
      watches.current.set(turn, controller);
      let lastId: string | undefined;
      let attempts = 0;
      let reached = false;
      let paused = false;
      while (!signal.aborted && !reached) {
        let progressed = false;
        try {
          await api.events(turn, lastId, signal, (frame, event) => {
            progressed = true;
            if (frame !== undefined) lastId = frame;
            if (event.type === "turn-end") ((reached = true), (paused = (event as { reason: TurnEndReason }).reason === "approval"));
          });
        } catch (error) {
          if (signal.aborted) return;
          if (!(error instanceof ChatFailure)) throw error;
          // A turn whose events are gone, or a failure that will not pass, is as good as ended for those waiting on it.
          if (!error.transient) break;
        }
        if (reached || signal.aborted) break;
        attempts = progressed ? 1 : attempts + 1;
        if (attempts > MAX_ATTEMPTS) break;
        await delay(reconnectDelay(attempts), signal);
      }
      if (signal.aborted) return;
      watches.current.delete(turn);
      page.current.ended(id);
      if (!paused) release.current(id);
    },
    [api],
  );

  /**
   * Whether the server starts turns in this conversation, as far as the endpoint shows: it lists a task, or the latest
   * turn tells of one. The record is read first, so a task it no longer lists is told in the branch read after it.
   */
  const serverStarted = useCallback(
    async (id: string, signal: AbortSignal): Promise<boolean> => {
      const read = await api.conversation(id, signal);
      if ((read.tasks?.length ?? 0) > 0) return true;
      if (read.turn === null) return false;
      const { rows } = await api.entriesPage(id, {}, signal);
      return rows.some((entry) => entry.turn === read.turn && entryNotifications(entry).length > 0);
    },
    [api],
  );

  /**
   * Draw the turn a conversation's record says is running: its entries are set
   * aside and its events are read from the start as the live turn.
   */
  const attach = useCallback(
    async (id: string, turn: string, branch: BranchView, signal: AbortSignal) => {
      const user = sentBy(branch.entries.filter((entry) => entry.turn === turn));
      const view = { ...branch, entries: branch.entries.filter((entry) => entry.turn !== turn) };
      viewRef.current = view;
      setView(view);
      setEnded(undefined);
      dispatch({ type: "reset", turn: emptyTurn(user) });
      setLoading(false);
      await follow(id, turn, signal);
    },
    [follow],
  );

  /** Sends what is held for a conversation left behind once its turn is over. */
  const wake = useCallback(
    async (id: string) => {
      if (current.current.conversation === id) return void (phaseRef.current === "idle" && sync.current());
      const { signal } = lifetime.current;
      try {
        const read = await api.conversation(id, signal);
        if (signal.aborted) return;
        if (read.running && read.turn !== null) void watch(id, read.turn);
        else release.current(id);
      } catch (error) {
        if (signal.aborted) return;
        // It stays held: opening its conversation reads it again, reports what fails and sends it.
        if (!(error instanceof ChatFailure)) throw error;
      }
    },
    [api, watch],
  );

  const send = useCallback(
    async (outgoing: Outgoing, approvals?: TurnRequest["approvals"], waited?: Held, again?: Sent) => {
      const resumed = approvals !== undefined;
      const continues = waited?.continues ?? outgoing.parent === viewRef.current.entries.at(-1)?.id;
      const target = current.current.conversation;
      const sent = waited ? releasedAs(waited, requestNow(target, outgoing, approvals)) : again ?? { request: requestNow(target, outgoing, approvals), key: newKey(), unknown: false };

      /** Gives the message back to its conversation's draft, the failure and Try again with it. */
      const putBack = (failure: ChatFailure, again: Sent | undefined) => {
        const takeBack = outgoing.resent ? () => {} : page.current.returned(target, outgoing);
        const retryIt = () => (takeBack(), void send(outgoing, undefined, undefined, again));
        if (current.current.conversation === target) {
          setFailure(failure);
          retry.current = retryIt;
        } else unsent.current.set(target ?? "", { failure, retry: retryIt });
      };

      const attempt = async (): Promise<void> => {
        current.current.abort.abort();
        const abort = new AbortController();
        current.current.abort = abort;
        /** Whether another conversation was opened meanwhile, so nothing of this send is drawn. */
        const left = () => abort.signal.aborted;
        setFailure(undefined);
        setEnded(undefined);
        setPhase("running");
        if (resumed) dispatch(liveRef.current ? { type: "sent" } : { type: "reset", turn: emptyTurn() });
        else dispatch({ type: "reset", turn: emptyTurn({ text: outgoing.message, files: outgoing.files ?? [] }) });
        const listed = tasksRef.current.length > 0;
        let started: { conversation: string; turn: string };
        try {
          started = await startTurn(sent);
        } catch (error) {
          if (waited && target !== undefined) releasing.current.delete(target);
          if (!(error instanceof ChatFailure)) throw error;
          return refused(error, left, listed);
        }
        if (waited && target !== undefined) {
          releasing.current.delete(target);
          hold(target, undefined);
        }
        // The turn runs on, and is tailed when its conversation is opened again.
        if (left()) {
          void watch(started.conversation, started.turn);
          page.current.admitted(started.conversation);
          if (current.current.conversation === started.conversation && phaseRef.current === "idle") void sync.current();
          return;
        }
        const previous = current.current.conversation;
        const fresh = previous !== started.conversation;
        current.current.conversation = started.conversation;
        setConversation(started.conversation);
        if (fresh) page.current.assigned(previous, started.conversation);
        page.current.admitted(started.conversation);
        const { signal } = current.current.generation;
        void readSummary(started.conversation, signal).then((read) => read && takeSummary(read, false));
        // An answer lost on its way names a turn the branch read since may already hold.
        const drawn = viewRef.current;
        if (drawn.entries.some((entry) => entry.turn === started.turn)) await attach(started.conversation, started.turn, drawn, abort.signal);
        else await follow(started.conversation, started.turn, abort.signal);
      };

      const refused = async (error: ChatFailure, left: () => boolean, listed: boolean): Promise<void> => {
        const running = error.code === TURN_RUNNING;
        if (waited && target !== undefined) {
          const kept = running || error.transient || left();
          if (kept) hold(target, { outgoing, continues, sent: afterFailure(sent, error) });
          else hold(target, undefined);
          if (left()) return running ? wake(target) : undefined;
          dispatch({ type: "reset" });
          setPhase("idle");
          if (running) return sync.current();
          if (!kept) return putBack(error, keySpent(error) ? undefined : sent);
          setFailure(error);
          retry.current = () => release.current(target);
          return;
        }
        if (!left() && !resumed) dispatch({ type: "reset" });
        let shown = error;
        if (!resumed && target !== undefined && running) {
          const { signal } = lifetime.current;
          try {
            const behindServer = listed || (!left() && tasksRef.current.length > 0) || (await serverStarted(target, signal));
            if (signal.aborted) return;
            if (behindServer) {
              // One message waits per conversation: another one goes back to the draft rather than replacing it.
              const waiting = holding.current.get(target);
              if (waiting && waiting.outgoing !== outgoing) putBack(error, keySpent(error) ? undefined : sent);
              else hold(target, { outgoing, continues });
              if (left()) return wake(target);
              setPhase("idle");
              return sync.current();
            }
          } catch (unread) {
            if (signal.aborted) return;
            if (!(unread instanceof ChatFailure)) throw unread;
            shown = unread;
          }
        }
        if (!left()) setPhase("idle");
        // With nobody to send it as, the message stays in its draft, to be sent once somebody is.
        const unsigned = !outgoing.resent && (shown.status === 401 || shown.code === HOST_TOKEN_UNAVAILABLE);
        if (!resumed && (left() || unsigned)) putBack(shown, keySpent(error) ? undefined : sent);
        else if (!left()) {
          setFailure(shown);
          retry.current = () => void attempt();
        }
      };

      await attempt();
    },
    [api, startTurn, attach, follow, watch, wake, readSummary, takeSummary, hold, serverStarted],
  );

  release.current = (id: string) => {
    const waiting = holding.current.get(id);
    if (!waiting || releasing.current.has(id) || lifetime.current.signal.aborted) return;
    const { outgoing, continues } = waiting;
    if (current.current.conversation === id) {
      // Opened and not read yet: there is no branch to continue, and the read releases it.
      if (viewRef.current === EMPTY) return;
      const drawn = viewRef.current.entries;
      if (awaitsApproval(drawn)) return;
      releasing.current.add(id);
      // A continuation follows the branch to where the turn it waited for took it.
      const moved = continues && drawn.some((entry) => entry.id === outgoing.parent);
      void send(moved ? { ...outgoing, parent: drawn.at(-1)?.id } : outgoing, undefined, waiting);
      return;
    }
    // Sent behind another conversation's view; a refusal keeps it held, to be sent and reported when its own is opened.
    releasing.current.add(id);
    const { parent, ...message } = outgoing;
    const sent = releasedAs(waiting, requestNow(id, continues ? message : outgoing));
    void startTurn(sent).then(
      (started) => {
        releasing.current.delete(id);
        hold(id, undefined);
        void watch(started.conversation, started.turn);
        page.current.admitted(started.conversation);
        if (current.current.conversation === id && phaseRef.current === "idle") void sync.current();
      },
      (error: unknown) => {
        releasing.current.delete(id);
        if (!(error instanceof ChatFailure)) throw error;
        hold(id, { ...waiting, sent: afterFailure(sent, error) });
        if (error.code === TURN_RUNNING) void wake(id);
      },
    );
  };

  /** A failure of a read on the timer, withdrawn by the next one that succeeds. */
  const unread = useRef<ChatFailure>(undefined);
  const reading = useRef(false);

  sync.current = async () => {
    const id = current.current.conversation;
    if (!id) return;
    const { generation, abort } = current.current;
    // A turn begun or another conversation opened meanwhile makes what was read stale.
    const stale = () => generation.signal.aborted || current.current.abort !== abort;
    reading.current = true;
    try {
      const before = summaryRef.current;
      const read = await api.conversation(id, generation.signal);
      if (stale()) return;
      const running = read.running && read.turn !== null;
      const changed = running || read.turn !== before?.turn || !sameTasks(read.tasks, before?.tasks);
      const leaf = viewRef.current.entries.at(-1)?.id;
      // A running turn is on the latest branch; otherwise the branch shown is the one read.
      const branch = changed ? await readBranch(id, generation.signal, running ? undefined : leaf) : undefined;
      if (stale()) return;
      const failed = unread.current;
      if (failed) setFailure((now) => (now === failed ? undefined : now));
      takeSummary(read, true);
      setUnavailable(false);
      if (running) {
        abort.abort();
        const following = new AbortController();
        current.current.abort = following;
        return void attach(id, read.turn as string, branch as BranchView, following.signal);
      }
      if (branch) {
        // A turn still drawn live (one waiting for a decision) keeps its own entries out of the branch.
        const aside = liveRef.current ? current.current.turn : undefined;
        const view = { ...branch, entries: branch.entries.filter((entry) => entry.turn !== aside) };
        viewRef.current = view;
        setView(view);
        const calls = branch.entries.filter((entry) => entry.turn === aside).flatMap((entry) => entry.toolCalls ?? []);
        dispatch({ type: "tasks", tasks: calls.flatMap((call) => (call.task ? [call.task] : [])) });
      }
      // A turn still drawn live waits for a decision, and a held message waits with it.
      if (!liveRef.current) release.current(id);
    } catch (error) {
      if (stale()) return;
      if (!(error instanceof ChatFailure)) throw error;
      unread.current = error;
      setFailure(error);
      retry.current = () => void sync.current();
      if (!error.transient) setUnavailable(true);
    } finally {
      reading.current = false;
    }
  };

  /**
   * Show another conversation, or an empty one. A conversation is read from its
   * summary and its latest branch; when its turn is still open, that turn's entries
   * are set aside and its events are read from the start as the live turn.
   */
  const open = useCallback(
    (id?: string) => {
      const pending = current.current.pending;
      current.current.generation.abort();
      current.current.abort.abort();
      owed.current = undefined;
      if (pending && !pending.done) void watch(pending.conversation, pending.turn);
      const generation = new AbortController();
      const abort = new AbortController();
      current.current = { conversation: id, turn: undefined, pending: undefined, generation, abort };
      viewRef.current = EMPTY;
      given.current.clear();
      retry.current = undefined;
      setLoading(false);
      readingEarlier.current = false;
      setLoadingEarlier(false);
      setEarlierFailed(false);
      setConversation(id);
      setView(EMPTY);
      setFailure(undefined);
      setUnavailable(false);
      setEnded(undefined);
      setSummary(null);
      summaryRef.current = null;
      tasksRef.current = [];
      setReported([]);
      setStopping(new Set());
      unread.current = undefined;
      setPhase("idle");
      dispatch({ type: "reset" });
      /** Shows the failure of a message put back while this conversation was not shown. */
      const report = () => {
        const waiting = unsent.current.get(id ?? "");
        if (!waiting) return;
        unsent.current.delete(id ?? "");
        setFailure(waiting.failure);
        retry.current = waiting.retry;
      };
      if (!id) return report();
      const reopen = async (): Promise<void> => {
        setLoading(true);
        try {
          const summary = await api.conversation(id, generation.signal);
          const branch = await readBranch(id, generation.signal);
          if (generation.signal.aborted) return;
          setSummary(summary);
          report();
          if (!summary.running || summary.turn === null) {
            viewRef.current = branch;
            setView(branch);
            return release.current(id);
          }
          await attach(id, summary.turn, branch, abort.signal);
        } catch (error) {
          if (generation.signal.aborted) return;
          if (!(error instanceof ChatFailure)) throw error;
          setFailure(error);
          setUnavailable(true);
          retry.current = () => (setFailure(undefined), open(id));
        } finally {
          if (!generation.signal.aborted) setLoading(false);
        }
      };
      void reopen();
    },
    [api, readBranch, attach, watch],
  );

  /**
   * Read the shown conversation again where it is drawn: the view, its scroll position and
   * its end note stay until the new data arrives. A conversation whose turn runs elsewhere is opened.
   */
  const refresh = useCallback(async () => {
    const id = current.current.conversation;
    if (!id) return;
    const { signal } = current.current.generation;
    try {
      const summary = await api.conversation(id, signal);
      const branch = await readBranch(id, signal);
      if (signal.aborted) return;
      if (summary.running) return open(id);
      setSummary(summary);
      setView(branch);
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof ChatFailure)) throw error;
      setFailure(error);
      setUnavailable(true);
      retry.current = () => (setFailure(undefined), open(id));
    }
  }, [api, readBranch, open]);

  /** A write to the open conversation was announced: it is read again, or owed while the chat is far or a read is under way, whose older answer would land over it. */
  const written = () => {
    if (inView && !loading) void refresh();
    else owed.current = "written";
  };

  /** Read what is owed, once; `returned`, the chat was shown again, which reads whatever happened. */
  const settle = (returned: boolean) => {
    const why = owed.current;
    owed.current = undefined;
    if (why === "written") void refresh();
    else if (why !== undefined || returned) void sync.current();
  };

  /** Show the branch through a sibling of an entry. */
  const switchTo = useCallback(
    (sibling: string) => {
      const id = current.current.conversation;
      if (id) void load(id, sibling);
    },
    [load],
  );

  const stop = useCallback(async () => {
    const { turn, generation } = current.current;
    if (!turn) return;
    try {
      await api.cancelTurn(turn);
    } catch (error) {
      if (!(error instanceof ChatFailure)) throw error;
      if (!generation.signal.aborted) setFailure(error);
    }
  }, [api]);

  /** Stops a background task; the list follows what the conversation then says. */
  const stopTask = useCallback(
    async (task: string) => {
      const id = current.current.conversation;
      if (!id) return;
      const { signal } = current.current.generation;
      const mark = (on: boolean) =>
        setStopping((now) => {
          const next = new Set(now);
          if (on) next.add(task);
          else next.delete(task);
          return next;
        });
      mark(true);
      try {
        await api.cancelTask(id, task);
        if (!signal.aborted && phaseRef.current === "idle") await sync.current();
      } catch (error) {
        if (signal.aborted) return;
        if (!(error instanceof ChatFailure)) throw error;
        mark(false);
        setFailure(error);
        retry.current = () => void stopTask(task);
      }
    },
    [api],
  );

  useReloadEvery(
    TASK_READ_INTERVAL_MS,
    shown && phase === "idle" && conversation !== undefined && !loading && !unavailable && tasks.length > 0,
    () => reading.current,
    () => (inView ? void sync.current() : void (owed.current ??= "tick")),
  );

  /** A decision on an approval of a stored entry: sent, with every other of the entry's, once none is pending. */
  const decideStored = useCallback(
    (id: string, approved: boolean, reason?: string) => {
      const holds = (entry: Entry) => entry.toolCalls?.some((call) => call.approval?.id === id) === true;
      const entry = viewRef.current.entries.find(holds);
      if (!entry) return;
      const decision = { approved, ...(reason ? { reason } : {}) };
      given.current.set(id, { id, ...decision });
      const calls = (entry.toolCalls ?? []).map((call) => (call.approval?.id === id ? { ...call, approval: { id, decision, unsent: true } } : call));
      setView((now) => ({ ...now, entries: now.entries.map((each) => (each.id === entry.id ? { ...each, toolCalls: calls } : each)) }));
      const pending = calls.filter((call) => call.approval && call.approval.decision === null);
      if (pending.length > 0) return;
      const decided = calls.flatMap((call) => (call.approval && given.current.has(call.approval.id) ? [given.current.get(call.approval.id) as { id: string; approved: boolean; reason?: string }] : []));
      given.current.clear();
      void send({ message: "", attachments: [], parent: entry.id }, decided);
    },
    [send],
  );

  const decide = useCallback(
    (id: string, approved: boolean, reason?: string) => {
      const turn = liveRef.current;
      if (!turn?.blocks.some((block) => block.kind === "approval" && block.id === id)) return decideStored(id, approved, reason);
      dispatch({ type: "decide", id, approved, reason });
      const open = turn.blocks.filter((block) => block.kind === "approval" && !block.sent);
      const decided = open.map((block) => {
        const approval = block as Extract<(typeof open)[number], { kind: "approval" }>;
        return approval.id === id ? { id, approved, ...(reason ? { reason } : {}) } : approval.decision ? { id: approval.id, ...approval.decision } : undefined;
      });
      if (decided.every((each) => each !== undefined)) void send({ message: "", attachments: [], }, decided as { id: string; approved: boolean; reason?: string }[]);
    },
    [send, decideStored],
  );

  useEffect(() => {
    // A development remount runs the cleanup once before the page is used.
    if (current.current.generation.signal.aborted) current.current = { ...current.current, generation: new AbortController(), abort: new AbortController() };
    if (lifetime.current.signal.aborted) lifetime.current = new AbortController();
    return () => {
      lifetime.current.abort();
      current.current.generation.abort();
      current.current.abort.abort();
      for (const controller of watches.current.values()) controller.abort();
      watches.current.clear();
    };
  }, []);

  return {
    conversation,
    summary,
    /** The conversation shown right now, ahead of the next render. */
    shown: () => current.current.conversation,
    unavailable,
    entries,
    earlier: view.earlier !== null,
    loadingEarlier,
    earlierFailed,
    loadEarlier,
    loading,
    live,
    phase,
    failure,
    ended,
    send: (outgoing: Outgoing) => send(outgoing),
    open,
    written,
    /** Read the conversation shown again, what is drawn kept until the answer and beside its failure. */
    settle,
    switchTo,
    stop,
    /** The background tasks still at work, on whichever branch they started. */
    running: tasks.filter((task) => task.state === "running"),
    stopping,
    stopTask,
    /** The message waiting here; not while the live turn draws it on its way. */
    held: conversation === undefined || (releasing.current.has(conversation) && phase !== "idle") ? undefined : held.get(conversation),
    /** Whether that message is on its way, so the branch read may hold it already. */
    sending: conversation !== undefined && releasing.current.has(conversation),
    /** Every message held, in any conversation. */
    allHeld: held,
    decide,
    /** Try again what failed last. */
    retry: () => {
      setFailure(undefined);
      retry.current?.();
    },
    dismiss: () => setFailure(undefined),
  };
}
