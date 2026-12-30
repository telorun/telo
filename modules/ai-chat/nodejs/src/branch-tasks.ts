import { timestampNanos } from "@telorun/sdk";
import { isMessageContext } from "./message-context.js";

/**
 * What a branch of stored entries says about its background tasks. Pure over the
 * rows a store answers, so every replica reads the same.
 */

type Row = Record<string, any>;

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** An `AiConversation.Task`. */
export interface TaskRecord extends Row {
  id: string;
  entry: string;
  toolCallId: string;
  name: string;
  state: "running" | "completed" | "failed" | "cancelled";
  content: unknown;
}

/** A task of the branch with the call that started it, as the agent takes it. */
export interface BranchTask {
  record: TaskRecord;
  toolCall: ToolCall;
}

const partsOf = (message: Row): Row[] => (Array.isArray(message.content) ? message.content : []);

/** Whether a part tells the model of a task's end. */
export const isNotification = (part: Row): boolean => part.type === "text" && part.kind === "task-notification";

/** Whether the agent wrote the entry to settle a reply's calls: a `tool` message,
 *  or a `user` message holding a part with a `kind`, which a person's has only for
 *  its message context. */
export function isSettling(row: Row): boolean {
  const { role } = row.message;
  return role === "tool" || (role === "user" && partsOf(row.message).some((part) => Object.hasOwn(part, "kind") && !isMessageContext(part)));
}

const isPersons = (row: Row): boolean => row.message.role === "user" && !isSettling(row);

/** The tasks a run over `branch` is about: those its calls started that are
 *  running, or have ended without the branch telling of it, in the order they ended. */
export function untoldTasks(branch: readonly Row[]): BranchTask[] {
  const told = new Set(branch.flatMap((row) => partsOf(row.message).filter(isNotification)).map((part) => part.taskId));
  const tasks = branch.flatMap((row) =>
    ((row.tasks ?? []) as TaskRecord[])
      .filter((record) => !told.has(record.id))
      .map((record): BranchTask => {
        const call = (row.message.toolCalls as ToolCall[]).find(({ id }) => id === record.toolCallId)!;
        return { record, toolCall: { id: call.id, name: call.name, arguments: call.arguments ?? {} } };
      }),
  );
  const endOf = ({ record }: BranchTask) => (record.state === "running" ? 0n : timestampNanos(record.endedAt));
  return tasks.sort((a, b) => (endOf(a) < endOf(b) ? -1 : endOf(a) > endOf(b) ? 1 : 0));
}

/** The answer a started call was given, where the run ended before storing it:
 *  one `tool` message per call of the branch's last reply that has a task and no
 *  result. It says `running` whatever became of the task; its end is told by a
 *  notification. */
export function missingStartAnswers(branch: readonly Row[]): Row[] {
  let reply = branch.length - 1;
  while (reply >= 0 && branch[reply]!.message.role !== "assistant") reply--;
  if (reply < 0) return [];
  const answered = new Set(branch.slice(reply + 1).map((row) => row.message.toolCallId));
  return ((branch[reply]!.tasks ?? []) as TaskRecord[])
    .filter(({ toolCallId }) => !answered.has(toolCallId))
    .map(({ id, toolCallId }) => ({
      role: "tool",
      toolCallId,
      content: JSON.stringify({ task_id: id, state: "running" }),
    }));
}

/** How many turns the server started in a row at the end of `branch`: the turns
 *  after the last one that stored a person's message or made a decision. A
 *  decision on another turn's entry is a person's; one a turn makes on its own
 *  reply is its approver's. */
export function unattendedTurns(branch: readonly Row[]): number {
  const attended = new Set<string>();
  for (const row of branch) {
    if (isPersons(row)) attended.add(row.turn);
    for (const { decision } of (row.approvals ?? []) as Row[]) {
      if (decision && decision.turn !== row.turn) attended.add(decision.turn);
    }
  }
  let turns = new Set<string>();
  for (const { turn } of branch) {
    if (attended.has(turn)) turns = new Set();
    else turns.add(turn);
  }
  return turns.size;
}
