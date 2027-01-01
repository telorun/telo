import type { ChatEvent, Entry, Part, ReplyEvent, SubagentRun, Task, TurnEndReason, Usage } from "./chat-protocol.js";
import type { EndedTaskState } from "./chat-tasks.js";

/** One drawn piece of a message, from a stored entry or built up from a turn's events. */
export type Block =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "part"; part: Part }
  | ToolBlock
  | TaskNotification
  | {
      kind: "approval";
      id: string;
      name: string;
      arguments: unknown;
      decision?: { approved: boolean; reason?: string };
      /** Whether the decision went to the server in a resuming request. */
      sent: boolean;
    };

export interface ToolBlock {
  kind: "tool";
  id: string;
  name?: string;
  written: string;
  arguments?: unknown;
  result?: unknown;
  isError?: boolean;
  done: boolean;
  task?: Task;
  /** The subagent run the call started. */
  subagentRun?: SubagentRun;
  /** A stored call nothing waits on a decision for, so one left unanswered reads interrupted once no turn runs. */
  interruptible?: boolean;
}

/** The end of a background task, as the model was told of it. */
export interface TaskNotification {
  kind: "notification";
  name: string;
  state: EndedTaskState;
}

/** A file the user sent, as the message shows it while its turn runs. */
export interface SentFile {
  name: string;
  /** Whether it is a picture, drawn as a thumbnail where it has a source. */
  image: boolean;
  /** The server's address for it, once it is known. */
  url?: string;
  /** The type the server recorded for it. */
  mediaType?: string;
  /** A local object URL for the picture, which the turn shows until the entry is read back and which is revoked with it. */
  preview?: string;
}

/** The turn being written: what the user sent, what has arrived, how it ended. */
export interface LiveTurn {
  user?: { text: string; files: SentFile[] };
  blocks: Block[];
  /** The blocks of each subagent run of the turn, at every depth, by the run's id. */
  runs: Readonly<Record<string, Block[]>>;
  usage?: Usage;
  end?: TurnEndReason;
  error?: { code: string; detail: string };
}

export const emptyTurn = (user?: LiveTurn["user"]): LiveTurn => ({ user, blocks: [], runs: {} });

const addUsage = (total: Usage | undefined, step: Usage): Usage => {
  const sum = (key: keyof Usage) => (total?.[key] ?? 0) + (step[key] ?? 0);
  return {
    ...(step.inputTokens !== undefined || total?.inputTokens !== undefined ? { inputTokens: sum("inputTokens") } : {}),
    ...(step.outputTokens !== undefined || total?.outputTokens !== undefined ? { outputTokens: sum("outputTokens") } : {}),
    ...(step.totalTokens !== undefined || total?.totalTokens !== undefined ? { totalTokens: sum("totalTokens") } : {}),
  };
};

/** Where the latest call of an id stands among the blocks: ids may repeat. -1 when none. */
function lastCall(blocks: readonly Block[], id: string): number {
  for (let at = blocks.length - 1; at >= 0; at--) {
    const block = blocks[at];
    if (block.kind === "tool" && block.id === id) return at;
  }
  return -1;
}

/**
 * The blocks with the call of `id` changed: the latest of that id, created at the end when there is none, or when the
 * event writes a call (`writes`) and the latest one already has its result.
 */
function onCall(blocks: readonly Block[], id: string, writes: boolean, change: (block: ToolBlock) => ToolBlock): Block[] {
  const at = lastCall(blocks, id);
  const held = at === -1 ? undefined : (blocks[at] as ToolBlock);
  if (held === undefined || (writes && held.done)) return [...blocks, change({ kind: "tool", id, written: "", done: false })];
  const next = [...blocks];
  next[at] = change(held);
  return next;
}

const grow = (blocks: Block[], kind: "text" | "reasoning", text: string): Block[] => {
  const last = blocks[blocks.length - 1];
  return last?.kind === kind ? [...blocks.slice(0, -1), { kind, text: last.text + text }] : [...blocks, { kind, text }];
};

/** A turn whose tool calls carry `tasks`, each on the call that started it: the one carrying it, else the latest of its id. */
export function withTasks(turn: LiveTurn, tasks: readonly Task[]): LiveTurn {
  const blocks = [...turn.blocks];
  for (const task of tasks) {
    const carrying = blocks.findIndex((block) => block.kind === "tool" && block.task?.id === task.id);
    const at = carrying === -1 ? lastCall(blocks, task.toolCallId) : carrying;
    if (at === -1) continue;
    const block = blocks[at] as ToolBlock;
    blocks[at] = { ...block, task: { ...block.task, ...task } };
  }
  return { ...turn, blocks };
}

/** The live turn cut where it tells of tasks: a run of the reply's blocks, `offset` where it starts among them all, or the tasks told. */
export type LiveSegment = { offset: number; blocks: Block[] } | { offset: number; told: TaskNotification[] };

export function liveSegments(blocks: readonly Block[]): LiveSegment[] {
  const segments: LiveSegment[] = [];
  blocks.forEach((block, offset) => {
    const last = segments[segments.length - 1];
    if (block.kind === "notification") {
      if (last && "told" in last) last.told.push(block);
      else segments.push({ offset, told: [block] });
    } else if (last && "blocks" in last) last.blocks.push(block);
    else segments.push({ offset, blocks: [block] });
  });
  return segments;
}

/** The blocks of a reply, or of a subagent run, with one more of its events applied; the same ones for any other event. */
export function applyReply(blocks: Block[], event: ReplyEvent): Block[] {
  switch (event.type) {
    case "text-delta":
    case "reasoning-delta":
      return grow(blocks, event.type === "text-delta" ? "text" : "reasoning", (event as { text: string }).text);
    case "content": {
      const { part } = event as { part: Part };
      // Text arrives as deltas; a completed text part would draw it twice.
      return part.type === "text" || part.type === "reasoning" ? blocks : [...blocks, { kind: "part", part }];
    }
    case "tool-call-delta": {
      const delta = event as { id: string; name?: string; argumentsDelta: string };
      return onCall(blocks, delta.id, true, (block) => ({ ...block, name: delta.name ?? block.name, written: block.written + delta.argumentsDelta }));
    }
    case "tool-call": {
      const call = event as { id: string; name: string; arguments: unknown };
      return onCall(blocks, call.id, true, (block) => ({ ...block, name: call.name, arguments: call.arguments, written: "" }));
    }
    case "tool-result": {
      const result = event as { id: string; result: unknown; isError?: boolean };
      return onCall(blocks, result.id, false, (block) => ({ ...block, result: result.result, isError: result.isError === true, done: true }));
    }
    default:
      return blocks;
  }
}

/** A turn with a subagent run begun: the run has blocks of its own, and the call that started it names it. */
function startRun(turn: LiveTurn, run: SubagentRun): LiveTurn {
  const runs: Record<string, Block[]> = { ...turn.runs, [run.id]: turn.runs[run.id] ?? [] };
  const caller = run.parentId === undefined ? turn.blocks : (runs[run.parentId] ?? []);
  const at = lastCall(caller, run.toolCallId);
  if (at === -1) return { ...turn, runs };
  const next = [...caller];
  next[at] = { ...(next[at] as ToolBlock), subagentRun: run };
  if (run.parentId === undefined) return { ...turn, blocks: next, runs };
  runs[run.parentId] = next;
  return { ...turn, runs };
}

/** A turn with one more event applied. An event of a type this renderer does not know changes nothing. */
export function applyEvent(turn: LiveTurn, event: ChatEvent): LiveTurn {
  switch (event.type) {
    case "text-delta":
    case "reasoning-delta":
    case "content":
    case "tool-call-delta":
    case "tool-call":
    case "tool-result":
      return { ...turn, blocks: applyReply(turn.blocks, event as ReplyEvent) };
    case "subagent-start":
      return startRun(turn, (event as { subagentRun: SubagentRun }).subagentRun);
    case "subagent-event": {
      const { subagentRunId, event: told } = event as { subagentRunId: string; event: ReplyEvent };
      const blocks = turn.runs[subagentRunId];
      return blocks === undefined ? turn : { ...turn, runs: { ...turn.runs, [subagentRunId]: applyReply(blocks, told) } };
    }
    case "approval-request": {
      const request = event as { id: string; name: string; arguments: unknown };
      return { ...turn, blocks: [...turn.blocks, { kind: "approval", id: request.id, name: request.name, arguments: request.arguments, sent: false }] };
    }
    case "approval-decision": {
      const decision = event as { id: string; approved: boolean; reason?: string };
      return {
        ...turn,
        blocks: turn.blocks.map((block) =>
          block.kind === "approval" && block.id === decision.id
            ? { ...block, decision: { approved: decision.approved, ...(decision.reason !== undefined ? { reason: decision.reason } : {}) }, sent: true }
            : block,
        ),
      };
    }
    case "task": {
      const { task } = event as { task: Task };
      const next = withTasks(turn, [task]);
      // A task that has ended is reported as the model is told of it.
      return task.state === "running" ? next : { ...next, blocks: [...next.blocks, { kind: "notification", name: task.name, state: task.state }] };
    }
    case "step-usage":
      return { ...turn, usage: addUsage(turn.usage, (event as { usage: Usage }).usage) };
    case "turn-end": {
      const end = event as { reason: TurnEndReason; usage?: Usage };
      return { ...turn, end: end.reason, ...(end.usage ? { usage: end.usage } : {}) };
    }
    case "error":
      return { ...turn, error: { code: (event as { code: string }).code, detail: (event as { detail: string }).detail } };
    default:
      return turn;
  }
}

type ToolResult = NonNullable<Entry["toolResults"]>[number];
type ToolCall = NonNullable<Entry["toolCalls"]>[number];

/**
 * What each call of the entries was answered with. A result belongs to the nearest call before it with its id, in
 * branch order, and a later one of the same call replaces an earlier one.
 */
export function callResults(entries: readonly Entry[]): ReadonlyMap<ToolCall, ToolResult> {
  const latest = new Map<string, ToolCall>();
  const results = new Map<ToolCall, ToolResult>();
  for (const entry of entries) {
    for (const call of entry.toolCalls ?? []) latest.set(call.id, call);
    for (const result of entry.toolResults ?? []) {
      const call = latest.get(result.id);
      if (call) results.set(call, result);
    }
  }
  return results;
}

type NotificationPart = Part & { type: "task-notification"; name: string; state: EndedTaskState };

const isNotificationPart = (part: Part): part is NotificationPart => part.type === "task-notification";

/** The task ends an entry tells of; none unless that is all it holds. */
export const entryNotifications = (entry: Entry): TaskNotification[] =>
  entry.parts.length > 0 && entry.parts.every(isNotificationPart)
    ? (entry.parts as NotificationPart[]).map((part) => ({ kind: "notification", name: part.name, state: part.state }))
    : [];

/**
 * The entries grouped as they are drawn: a user entry alone, an entry telling of
 * ended tasks alone, and each run of consecutive assistant entries as one reply —
 * a tool-using reply is stored as an entry holding the calls, one per result and
 * one holding the answer. A reply holding results alone (its calls not read yet) is no message.
 */
export function transcriptMessages(entries: readonly Entry[]): Entry[][] {
  const messages: Entry[][] = [];
  for (const entry of entries) {
    const last = messages[messages.length - 1];
    const reply = (each: Entry) => each.role === "assistant" && entryNotifications(each).length === 0;
    if (last && reply(entry) && reply(last[0])) last.push(entry);
    else messages.push([entry]);
  }
  return messages.filter((message) => !message.every(isResultsOnly));
}

const isResultsOnly = (entry: Entry): boolean => entry.role === "assistant" && entry.parts.length === 0 && !entry.toolCalls?.length && !!entry.toolResults?.length;

/** The token counts of a message's entries together; none when no entry carries any. */
export const messageUsage = (message: readonly Entry[]): Usage | undefined =>
  message.reduce<Usage | undefined>((total, entry) => (entry.usage ? addUsage(total, entry.usage) : total), undefined);

/** A stored entry as blocks: its parts, then its tool calls with what `results` says they were answered with. */
export function entryBlocks(entry: Entry, results: ReadonlyMap<ToolCall, ToolResult> = callResults([entry])): Block[] {
  const blocks: Block[] = [];
  for (const part of entry.parts) {
    if (isNotificationPart(part)) blocks.push({ kind: "notification", name: part.name, state: part.state });
    else if (part.type === "text" || part.type === "reasoning") blocks.push({ kind: part.type, text: (part as { text: string }).text });
    else blocks.push({ kind: "part", part });
  }
  const interruptible = !entry.toolCalls?.some((call) => call.approval && (call.approval.decision === null || call.approval.unsent));
  for (const call of entry.toolCalls ?? []) {
    const answer = results.get(call);
    blocks.push({
      kind: "tool",
      id: call.id,
      name: call.name,
      written: "",
      arguments: call.arguments,
      done: answer !== undefined,
      interruptible,
      ...(answer ? { result: answer.result, isError: answer.isError === true } : {}),
      ...(call.task ? { task: call.task } : {}),
      ...(call.subagentRun ? { subagentRun: call.subagentRun } : {}),
    });
    if (call.approval) {
      blocks.push({
        kind: "approval",
        id: call.approval.id,
        name: call.name,
        arguments: call.arguments,
        ...(call.approval.decision ? { decision: call.approval.decision } : {}),
        sent: call.approval.decision !== null,
      });
    }
  }
  return blocks;
}

/** The text of a message as a person copies it. */
export const messageText = (blocks: readonly Block[]): string =>
  blocks
    .filter((block): block is Extract<Block, { kind: "text" }> => block.kind === "text")
    .map((block) => block.text)
    .join("\n\n");

/** The attachment id an attachment URL names: the last segment of `GET /conversations/<id>/attachments/<id>`. */
export const attachmentId = (url: string): string => decodeURIComponent(new URL(url, "http://telo.invalid").pathname.split("/").filter(Boolean).pop() ?? "");

/** The ids of the attachments an entry carries, in order. */
export const entryAttachments = (entry: Entry): string[] =>
  entry.parts.filter((part) => ["image", "audio", "video", "file"].includes(part.type)).map((part) => attachmentId((part as { url: string }).url));

/**
 * The address a media part's URL names. The endpoint answers an attachment by a
 * reference relative to its own base (`conversations/cnv_…/attachments/att_…`), which resolves under
 * the source's `basePath`; a rooted path or one with a scheme is already an address.
 */
export const attachmentAddress = (basePath: string, url: string): string =>
  url.startsWith("/") || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(url) ? url : `${basePath.replace(/\/+$/, "")}/${url}`;

/** The name a media part is shown by. */
export const partName = (part: { name?: string; url: string }): string => part.name ?? attachmentId(part.url);

/** A conversation as Markdown, for export: its messages from the root, as drawn. */
export function transcriptMarkdown(
  entries: readonly Entry[],
  labels: { user: string; assistant: string; notification: (told: TaskNotification) => string },
  basePath: string,
): string {
  const results = callResults(entries);
  const sections = transcriptMessages(entries).map((message) => {
    const told = entryNotifications(message[0]);
    if (told.length > 0) return told.map((each) => `_${labels.notification(each)}_`).join("\n\n");
    const body = message
      .flatMap((entry) => entryBlocks(entry, results))
      .map((block) => {
        if (block.kind === "text") return block.text;
        if (block.kind === "tool") {
          const result = block.task ? block.task.result : block.result;
          return `\`\`\`json\n${JSON.stringify({ tool: block.name, arguments: block.arguments, result }, null, 2)}\n\`\`\``;
        }
        if (block.kind === "part" && "url" in block.part) {
          const part = block.part as { url: string; name?: string; type: string };
          const address = attachmentAddress(basePath, part.url);
          return part.type === "image" ? `![${partName(part)}](${address})` : `[${partName(part)}](${address})`;
        }
        return "";
      })
      .filter((each) => each !== "")
      .join("\n\n");
    return `## ${labels[message[0].role]}\n\n${body}`;
  });
  return `${sections.join("\n\n")}\n`;
}
