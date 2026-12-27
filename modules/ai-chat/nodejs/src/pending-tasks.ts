import { isInvokeError, type InvokeContext } from "@telorun/sdk";
import type { TaskRecord } from "./branch-tasks.js";
import { ERR_CONVERSATION_NOT_FOUND, ERR_CONVERSATION_TASK_NOT_FOUND } from "./chat-refusals.js";
import type { OperationCall } from "./operation-call.js";

/**
 * A conversation's background tasks as every replica reads them. The record
 * lives in the store and liveness in the journal: a task runs under the key
 * named by its id, claimed before its row exists, so a `running` row whose key
 * has ended lost its runner, and whoever reads it settles it.
 */

export type EndState = "completed" | "failed" | "cancelled";

/** An end no tool gave, as the model is told it. */
export interface Ending {
  state: EndState;
  content: string;
}

export const CANCELLED: Ending = {
  state: "cancelled",
  content: "The task was cancelled before it ended. Part of its work may have taken effect.",
};
export const TIMED_OUT: Ending = {
  state: "failed",
  content: "The task ran past its time limit and was stopped. Part of its work may have taken effect.",
};
export const INTERRUPTED: Ending = {
  state: "failed",
  content: "The task was interrupted before it ended. It is unknown whether its work took effect.",
};

export const ERR_JOURNAL_CANCELLED = "ERR_JOURNAL_CANCELLED";

/** The journal key that marks a conversation's deletion: open while one runs,
 *  finished once it is deleted, failed when it could not be. */
export const deletionKey = (conversation: string): string => `conversation-deletion/${conversation}`;

export interface TaskReads {
  pendingTasks: OperationCall;
  settleTask: OperationCall;
  journalRead: OperationCall;
}

const codeOf = (err: unknown) => (isInvokeError(err) ? err.code : undefined);

/** A conversation that is gone has no pending tasks. */
export async function pendingRows(
  ops: Pick<TaskReads, "pendingTasks">,
  conversation: string,
  ctx: InvokeContext | undefined,
): Promise<TaskRecord[]> {
  try {
    return (await ops.pendingTasks.invoke({ conversation }, ctx)).tasks;
  } catch (err) {
    if (codeOf(err) === ERR_CONVERSATION_NOT_FOUND) return [];
    throw err;
  }
}

/** Settles a task; the first settlement wins, and the answer is the task as it
 *  ended. Nothing when its conversation was deleted. */
export async function settle(
  settleTask: OperationCall,
  id: string,
  ending: { state: EndState; content: unknown; attachments?: string[] },
  ctx: InvokeContext | undefined,
): Promise<TaskRecord | undefined> {
  try {
    return await settleTask.invoke({ attachments: [], ...ending, id }, ctx);
  } catch (err) {
    if (codeOf(err) === ERR_CONVERSATION_TASK_NOT_FOUND) return undefined;
    throw err;
  }
}

/** A task read beside its key: whether the key is open, and the task as it
 *  stands — settled here when it was `running` and its key has ended. A key ended
 *  by a cancel request ends the task cancelled, any other way interrupted. */
export async function reconciled(
  ops: Omit<TaskReads, "pendingTasks">,
  record: TaskRecord,
  ctx: InvokeContext | undefined,
): Promise<{ record: TaskRecord | undefined; open: boolean }> {
  const key = await ops.journalRead.invoke({ key: record.id, limit: 0 }, ctx);
  if (key.state === "open") return { record, open: true };
  if (record.state !== "running") return { record, open: false };
  const ending = key.error?.code === ERR_JOURNAL_CANCELLED ? CANCELLED : INTERRUPTED;
  return { record: await settle(ops.settleTask, record.id, ending, ctx), open: false };
}

/** The conversation's pending tasks as they stand. `held` names those this
 *  process is running, whose keys need no read. */
export async function pendingTasks(
  ops: TaskReads,
  conversation: string,
  held: ReadonlySet<string>,
  ctx: InvokeContext | undefined,
): Promise<TaskRecord[]> {
  const tasks: TaskRecord[] = [];
  for (const row of await pendingRows(ops, conversation, ctx)) {
    const task = row.state !== "running" || held.has(row.id) ? row : (await reconciled(ops, row, ctx)).record;
    if (task) tasks.push(task);
  }
  return tasks;
}
