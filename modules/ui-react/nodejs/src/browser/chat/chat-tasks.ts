import type { Entry, Task, TaskState } from "./chat-protocol.js";

export type EndedTaskState = Exclude<TaskState, "running">;

/** The text marking where the model was told that a task ended, by how it ended; each takes the tool's `name`. */
export const TASK_NOTIFICATION_TEXTS: Record<EndedTaskState, string> = {
  completed: "chatTaskNotificationCompleted",
  failed: "chatTaskNotificationFailed",
  cancelled: "chatTaskNotificationCancelled",
};

/** How often an idle page whose conversation lists tasks reads it again. */
export const TASK_READ_INTERVAL_MS = 2000;

/** A task as two reports of it leave it: one that has ended is never running again. */
const newer = (held: Task, told: Task): Task => (told.state === "running" && held.state !== "running" ? held : { ...held, ...told });

/** The tasks of `listed` with what `reported` said of them since, and those only reported. */
export function mergeTasks(listed: readonly Task[], reported: readonly Task[]): Task[] {
  const tasks = new Map(listed.map((task) => [task.id, task]));
  for (const task of reported) {
    const held = tasks.get(task.id);
    tasks.set(task.id, held ? newer(held, task) : task);
  }
  return [...tasks.values()];
}

/** Whether two lists report the same tasks in the same states. */
export function sameTasks(one: readonly Task[] = [], other: readonly Task[] = []): boolean {
  const key = (tasks: readonly Task[]) => tasks.map((task) => `${task.id} ${task.state}`).sort().join("\n");
  return key(one) === key(other);
}

/**
 * The entries with a task's report put on the call that started it: the one already
 * carrying it, else the latest one of its id carrying none. The same array when no entry holds it.
 */
export function reportedOnCall(entries: Entry[], task: Task): Entry[] {
  const carries = (entry: Entry) => entry.toolCalls?.some((call) => call.task?.id === task.id) === true;
  const awaits = (entry: Entry) => entry.toolCalls?.some((call) => call.id === task.toolCallId && !call.task) === true;
  const holder = entries.find(carries) ?? [...entries].reverse().find(awaits);
  if (!holder) return entries;
  const calls = (holder.toolCalls ?? []).map((call) =>
    call.task?.id === task.id || (!call.task && call.id === task.toolCallId) ? { ...call, task: call.task ? newer(call.task, task) : task } : call,
  );
  return entries.map((entry) => (entry === holder ? { ...entry, toolCalls: calls } : entry));
}
