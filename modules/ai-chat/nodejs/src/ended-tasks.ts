import type { Clock } from "@telorun/sdk";
import type { TaskRecord, ToolCall } from "./branch-tasks.js";
import type { EndState } from "./pending-tasks.js";

/** How often a turn, and the replica that ran a task, read the pending tasks again. */
export const TASK_READ_MS = 2000;

/** An ended `Ai.BackgroundTask`. */
export interface EndedTask {
  id: string;
  state: EndState;
  toolCall: ToolCall;
  content: unknown;
}

const DONE: IteratorResult<EndedTask> = { value: undefined, done: true };

/**
 * The tasks of a turn's branch as they end while its run goes on: the stream an
 * agent takes as `tasks.ended`. The pending tasks are read every
 * {@link TASK_READ_MS}, and only while a task awaited here has not been answered;
 * each is answered once.
 */
export class EndedTasks implements AsyncIterableIterator<EndedTask> {
  private readonly awaited = new Map<string, ToolCall>();
  private readonly ready: EndedTask[] = [];
  private closed = false;
  private wake: () => void = () => {};

  constructor(
    private readonly read: () => Promise<TaskRecord[]>,
    /** The task as the agent is handed it, its media loaded. */
    private readonly handed: (record: TaskRecord, toolCall: ToolCall) => Promise<EndedTask>,
    private readonly clock: Clock,
  ) {}

  [Symbol.asyncIterator](): this {
    return this;
  }

  /** Answer the task once it has ended. */
  await(id: string, toolCall: ToolCall): void {
    this.awaited.set(id, toolCall);
    if (this.awaited.size === 1) this.wake();
  }

  async next(): Promise<IteratorResult<EndedTask>> {
    while (!this.closed) {
      const ended = this.ready.shift();
      if (ended) return { value: ended, done: false };
      if (this.awaited.size === 0) {
        await this.pause();
        continue;
      }
      await this.pause(TASK_READ_MS);
      if (this.closed) break;
      for (const record of await this.read()) {
        const toolCall = this.awaited.get(record.id);
        if (!toolCall || record.state === "running") continue;
        this.awaited.delete(record.id);
        this.ready.push(await this.handed(record, toolCall));
      }
    }
    return DONE;
  }

  /** The run is over: a wait in progress ends too. */
  async return(): Promise<IteratorResult<EndedTask>> {
    this.closed = true;
    this.wake();
    return DONE;
  }

  /** Until woken, or `ms` have passed. The run never waits for this read, so the
   *  timer is background. */
  private pause(ms?: number): Promise<void> {
    return new Promise((resolve) => {
      const disarm = ms === undefined ? undefined : this.clock.schedule(ms, resolve, { background: true });
      this.wake = () => {
        disarm?.();
        resolve();
      };
    });
  }
}
