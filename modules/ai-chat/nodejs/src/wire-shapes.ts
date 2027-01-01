import { formatTimestamp, integerInput, isCelTimestamp } from "@telorun/sdk";
import { isNotification, type TaskRecord } from "./branch-tasks.js";
import { ATTACHMENT_SCHEME, attachmentUrl } from "./chat-ids.js";
import { isMessageContext } from "./message-context.js";

/** A `Conversation.Part`. */
export type WirePart =
  | { type: "text" | "reasoning" | "refusal"; text: string }
  | { type: "image" | "audio" | "video" | "file"; url: string; mediaType: string; name?: string; size?: number }
  | { type: "citation"; url: string; title?: string; quote?: string }
  | { type: "task-notification"; taskId: string; toolCallId: string; name: string; state: string };

const MEDIA = new Set(["image", "audio", "video", "file"]);

/** A media url as a client reads it: an attachment as its relative reference
 *  under the conversation holding it, any other url as written. */
export function wireUrl(uri: string, conversation: string): string {
  return uri.startsWith(ATTACHMENT_SCHEME) ? attachmentUrl(conversation, uri.slice(ATTACHMENT_SCHEME.length)) : uri;
}

/** An `Ai.ContentPart` as a `Conversation.Part`; a part that carries nothing a
 *  viewer draws (a tool call, which an entry carries as `toolCalls`, or a
 *  message's context) is none. */
export function wirePart(part: Record<string, any>, conversation: string): WirePart | undefined {
  if (isMessageContext(part)) return undefined;
  switch (part.type) {
    case "text":
    case "reasoning":
    case "refusal":
      return { type: part.type, text: String(part.text ?? "") };
    case "citation": {
      const citation = (part.citation ?? {}) as Record<string, unknown>;
      const url = citation.url ?? citation.uri;
      if (typeof url !== "string" || url.length === 0) return undefined;
      return {
        type: "citation",
        url,
        ...(typeof citation.title === "string" ? { title: citation.title } : {}),
        ...(typeof citation.quote === "string"
          ? { quote: citation.quote }
          : typeof citation.citedText === "string"
            ? { quote: citation.citedText }
            : {}),
      };
    }
    default:
      if (MEDIA.has(part.type) && typeof part.uri === "string") {
        return {
          type: part.type,
          url: wireUrl(part.uri, conversation),
          mediaType: String(part.mediaType ?? "application/octet-stream"),
          ...(typeof part.name === "string" ? { name: part.name } : {}),
        };
      }
      return undefined;
  }
}

/** A tool's result as a client reads it: a media part it carries by
 *  attachment becomes a `Conversation.Part` with the relative reference. */
export function wireToolResult(result: unknown, conversation: string): unknown {
  if (!Array.isArray(result)) return result;
  return result.map((item) => {
    const part = item as Record<string, any> | null;
    const internal = MEDIA.has(part?.type) && typeof part?.uri === "string" && part.uri.startsWith(ATTACHMENT_SCHEME);
    return internal ? (wirePart(part!, conversation) ?? item) : item;
  });
}

/** A stored task as a `Conversation.Task`, without its result: how an event and a
 *  list carry it. */
export function wireTask(record: TaskRecord): Record<string, unknown> {
  return {
    id: record.id,
    toolCallId: record.toolCallId,
    name: record.name,
    state: record.state,
    startedAt: wireInstant(record.startedAt),
    endedAt: record.state === "running" ? null : wireInstant(record.endedAt),
  };
}

/** Whether a message is the one an agent writes to answer a reply's text calls. */
export const isTextResults = (message: Record<string, any>): boolean =>
  message.role === "user" && Array.isArray(message.content) && message.content.some(isTextResult);

const isTextResult = (part: Record<string, any>) => part.type === "text" && part.kind === "text-tool-result";

/** The results a message carries: a tool message's own, or one per text call. */
function resultsOf(message: Record<string, any>, conversation: string) {
  const result = (id: string, content: unknown, failed: unknown) => ({
    id,
    result: wireToolResult(content, conversation),
    ...(failed === true ? { isError: true } : {}),
  });
  if (message.role === "tool") return [result(message.toolCallId, message.content, message.error)];
  if (!isTextResults(message)) return [];
  return (message.content as Array<Record<string, any>>)
    .filter(isTextResult)
    .map((part) => result(part.toolCallId, part.text, part.error));
}

/** The ids of the ended tasks a stored entry tells of. */
export function toldTasks(row: Record<string, any>): string[] {
  const { content } = row.message;
  return Array.isArray(content) ? content.filter(isNotification).map((part) => part.taskId) : [];
}

/** The parts of a message's content: a string is one text part. An entry telling
 *  of ended tasks is one part per task: its text and media are on the call that
 *  started the task. */
function wireParts(content: unknown, conversation: string, tasks: ReadonlyMap<string, TaskRecord>): WirePart[] {
  if (typeof content === "string") return content.length === 0 ? [] : [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [];
  const notifications = content.filter(isNotification);
  if (notifications.length > 0) {
    return notifications.flatMap(({ taskId, toolCallId }) => {
      const task = tasks.get(taskId);
      return task ? [{ type: "task-notification", taskId, toolCallId, name: task.name, state: task.state }] : [];
    });
  }
  return content.flatMap((part) => {
    const mapped = wirePart(part as Record<string, any>, conversation);
    return mapped ? [mapped] : [];
  });
}

/** The text a timestamp is written as on the wire. */
export function wireInstant(value: unknown): string {
  if (isCelTimestamp(value)) return formatTimestamp(value);
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

interface Approval {
  id: string;
  toolCallId: string;
  decision: { approved: boolean; reason?: string } | null;
}

interface SubagentRun {
  id: string;
  name: string;
  toolCallId: string;
  parentId?: string;
}

/** A stored entry row of `conversation` as a `Conversation.Entry`. A message
 *  carrying results, a tool's or those of text calls, is an assistant entry, since
 *  a viewer draws each with its call; so is one telling of ended tasks, which
 *  `tasks` holds by id. A call names its subagent's run where `subagentWork` is
 *  shown. */
export function wireEntry(
  row: Record<string, any>,
  conversation: string,
  tasks: ReadonlyMap<string, TaskRecord> = new Map(),
  subagentWork = true,
): Record<string, unknown> {
  const message = row.message as Record<string, any>;
  const siblings = row.siblings as Record<string, unknown>;
  const approvals = (row.approvals ?? []) as Approval[];
  const started = (row.tasks ?? []) as TaskRecord[];
  const runs = subagentWork ? ((row.subagentRuns ?? []) as SubagentRun[]) : [];
  const results = resultsOf(message, conversation);
  const entry: Record<string, unknown> = {
    id: row.id,
    parent: row.parent ?? null,
    turn: row.turn,
    siblings: {
      position: integerInput(siblings.position),
      count: integerInput(siblings.count),
      previous: siblings.previous ?? null,
      next: siblings.next ?? null,
    },
    role: message.role === "user" && toldTasks(row).length === 0 && results.length === 0 ? "user" : "assistant",
    parts: results.length > 0 ? [] : wireParts(message.content, conversation, tasks),
    createdAt: wireInstant(row.createdAt),
  };
  if (results.length > 0) entry.toolResults = results;
  const calls = [...(message.toolCalls ?? []), ...(message.textCalls ?? [])] as Array<Record<string, any>>;
  if (calls.length > 0) {
    entry.toolCalls = calls.map((call) => {
      const approval = approvals.find((a) => a.toolCallId === call.id);
      const task = started.find(({ toolCallId }) => toolCallId === call.id);
      const run = runs.find(({ toolCallId }) => toolCallId === call.id);
      return {
        id: call.id,
        name: call.name,
        arguments: call.arguments ?? {},
        ...(run
          ? {
              subagentRun: {
                id: run.id,
                name: run.name,
                toolCallId: run.toolCallId,
                ...(run.parentId === undefined ? {} : { parentId: run.parentId }),
              },
            }
          : {}),
        ...(approval
          ? {
              approval: {
                id: approval.id,
                decision: approval.decision
                  ? {
                      approved: approval.decision.approved,
                      ...(approval.decision.reason === undefined ? {} : { reason: approval.decision.reason }),
                    }
                  : null,
              },
            }
          : {}),
        ...(task
          ? {
              task: {
                ...wireTask(task),
                ...(task.state === "running" ? {} : { result: wireToolResult(task.content, conversation) }),
              },
            }
          : {}),
      };
    });
  }
  return entry;
}

/** A header as a `Conversation.ConversationSummary`, `running` judged by the
 *  caller from the journal. */
export function wireSummary(header: Record<string, any>, running: boolean): Record<string, unknown> {
  return {
    id: header.id,
    title: header.title ?? null,
    archived: header.archived === true,
    updatedAt: wireInstant(header.updatedAt),
    turn: header.turn ?? null,
    running,
  };
}
