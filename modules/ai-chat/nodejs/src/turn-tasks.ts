import { InvokeError, Stream, type Clock, type InvokeContext } from "@telorun/sdk";
import { isMedia, loadedContent } from "./attachment-content.js";
import { isNotification, untoldTasks, type TaskRecord, type ToolCall } from "./branch-tasks.js";
import { EndedTasks, type EndedTask } from "./ended-tasks.js";
import type { OperationCall } from "./operation-call.js";
import type { StartedTask } from "./task-runs.js";
import { wireTask } from "./wire-shapes.js";

/** What a turn does with the tasks its run asks for: this process's part. */
export interface TaskControl {
  /** `context` is the caller data of the turn that starts it, which its tool reads. */
  start(task: StartedTask, entry: string, context: unknown, ctx: InvokeContext): Promise<TaskRecord>;
  cancel(id: string, ctx: InvokeContext): Promise<void>;
  /** The conversation's pending tasks as they stand. */
  pending(ctx: InvokeContext): Promise<TaskRecord[]>;
}

const eventOf = (record: TaskRecord) => ({ type: "task", task: wireTask(record) });

/**
 * The background tasks of one turn's branch: what its run is passed, what it
 * hears of while it goes on, and how a notification it writes is stored. The run
 * is handed only tasks its branch started and has not told of.
 */
export class TurnTasks {
  /** Each task the run may tell of, by id. */
  private readonly known = new Map<string, TaskRecord>();
  private readonly ended: EndedTasks;

  constructor(
    private readonly blobGet: OperationCall,
    private readonly control: TaskControl,
    clock: Clock,
    private readonly ctx: InvokeContext,
  ) {
    this.ended = new EndedTasks(() => control.pending(ctx), (record, toolCall) => this.handed(record, toolCall), clock);
  }

  /** The agent's `tasks` input over the branch the run continues. */
  async input(branch: ReadonlyArray<Record<string, any>>): Promise<Record<string, unknown>> {
    const pending: Array<StartedTask | EndedTask> = [];
    for (const { record, toolCall } of untoldTasks(branch)) {
      if (record.state === "running") {
        pending.push({ id: record.id, state: "running", toolCall });
        this.ended.await(record.id, toolCall);
      } else {
        pending.push(await this.handed(record, toolCall));
      }
    }
    return { pending, ended: new Stream(this.ended) };
  }

  /** An ended task as the agent takes it, its media the bytes a model is sent. */
  private async handed(record: TaskRecord, toolCall: ToolCall): Promise<EndedTask> {
    this.known.set(record.id, record);
    const content = await loadedContent(this.blobGet, record.content, this.ctx);
    return { id: record.id, state: record.state as EndedTask["state"], toolCall, content };
  }

  /** Records and starts a task the run handed over; the event a client is sent. */
  async started(task: StartedTask, entry: string, context: unknown) {
    const record = await this.control.start(task, entry, context, this.ctx);
    this.ended.await(task.id, task.toolCall);
    return eventOf(record);
  }

  cancel(id: string): Promise<void> {
    return this.control.cancel(id, this.ctx);
  }

  /**
   * A message telling of ended tasks as the store keeps it, and its events;
   * nothing for any other message. The media parts after a notification are its
   * task's, in the order of the task's content, so each is stored as the
   * reference the task already holds.
   */
  notification(message: Record<string, any>) {
    if (!Array.isArray(message.content) || !message.content.some(isNotification)) return undefined;
    const events = [];
    const content: Array<Record<string, any>> = [];
    let task: TaskRecord | undefined;
    let media: Array<Record<string, any>> = [];
    const allTold = () => {
      if (media.length > 0) throw mediaMismatch(task!);
    };
    for (const part of message.content as Array<Record<string, any>>) {
      if (isNotification(part)) {
        allTold();
        task = this.known.get(part.taskId);
        if (!task) throw new InvokeError("ERR_CONTRACT_VIOLATION", `The agent told of a task it was not passed: '${part.taskId}'.`);
        media = Array.isArray(task.content) ? task.content.filter(isMedia) : [];
        events.push(eventOf(task));
        content.push(part);
      } else if (task && isMedia(part)) {
        const stored = media.shift();
        if (stored?.type !== part.type) throw mediaMismatch(task);
        content.push(stored!);
      } else {
        content.push(part);
      }
    }
    allTold();
    return { events, message: { ...message, content } };
  }
}

const mediaMismatch = ({ id }: TaskRecord) =>
  new InvokeError("ERR_CONTRACT_VIOLATION", `The agent did not tell of task '${id}' with the media of its result, in order.`);
