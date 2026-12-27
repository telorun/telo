import { randomBytes } from "node:crypto";
import type { CancellationSource, Clock, InvokeContext, ResourceContext } from "@telorun/sdk";
import {
  InvokeError,
  UNCANCELLABLE_CONTEXT,
  createCancellationSource,
  deriveContext,
  integerInput,
  isCancellationError,
  isSuspension,
} from "@telorun/sdk";
import { boundToolContent } from "./tool-result-bound.js";
import type { Conversation } from "./conversation.js";
import { notificationMessage } from "./task-notification.js";
import type {
  AgentStreamPart,
  BackgroundTask,
  EndedTask,
  HeldTasksInput,
  RunningTask,
  ToolCall,
  ToolResultRecord,
} from "./types.js";

/**
 * The background tasks of one agent run. Shared by `Ai.Agent` and
 * `Ai.AgentStream`, so the two cannot drift on what a start or a cancel answers,
 * on the cap, or on how an ended task is told. A run either owns its tasks —
 * {@link OwnedTasks}, which never outlive it — or was handed the `tasks` input
 * of a caller that holds them, {@link HeldTasks}.
 */

/** The argument the model starts a task with. */
export const RUN_IN_BACKGROUND = "run_in_background";

/** The tool the model stops a task with. */
export const CANCEL_TASK = "cancel_task";

export const DEFAULT_MAX_BACKGROUND_TASKS = 4;

/** What an enabled tool's parameters gain. */
export const RUN_IN_BACKGROUND_PARAMETER = {
  type: "boolean",
  description:
    "Set to true to start this and go on without waiting. You are told automatically when it ends; do not wait for it or call it again.",
};

export const CANCEL_TASK_DEFINITION = {
  name: CANCEL_TASK,
  description: "Stop a background task that is no longer needed.",
  parameters: {
    type: "object",
    additionalProperties: false,
    required: ["task_id"],
    properties: { task_id: { type: "string", description: "The id the task's start returned." } },
  },
};

const STARTED =
  "You are told automatically when this task ends. Do not wait for it, and do not call the tool again for it.";

const CANCELLED = "The task was cancelled before it ended. Part of its work may have taken effect.";

/** The configured cap as a number (a CEL-computed one arrives as an int64). */
export function backgroundTaskLimit(value: unknown, label: string): number {
  if (value === undefined) return DEFAULT_MAX_BACKGROUND_TASKS;
  const limit = integerInput(value);
  if (limit !== undefined && limit >= 1) return limit;
  throw new Error(`${label}: 'maxBackgroundTasks' must be an integer of at least 1, got ${String(value)}.`);
}

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** `tsk_` and 128 random bits as 22 base-62 characters. */
function newTaskId(): string {
  let rest = BigInt(`0x${randomBytes(16).toString("hex")}`);
  let text = "";
  for (let i = 0; i < 22; i++) {
    text = BASE62[Number(rest % 62n)] + text;
    rest /= 62n;
  }
  return `tsk_${text}`;
}

/** A call's arguments as its tool, its `inputs:` mapping and its gate read them. */
export function withoutRunInBackground(call: ToolCall): ToolCall {
  if (!Object.hasOwn(call.arguments, RUN_IN_BACKGROUND)) return call;
  const { [RUN_IN_BACKGROUND]: asked, ...own } = call.arguments;
  return { ...call, arguments: own };
}

/** Dispatches a task's tool, feeding a failure back as its record. */
export type TaskDispatch = (ctx: InvokeContext) => Promise<ToolResultRecord>;

/**
 * Run a task's tool to its end. Every outcome is a state: a tool that failed
 * once it was cancelled is `cancelled`, one that completed all the same is
 * `completed`. Throws only a durable suspension, which is no outcome.
 */
export async function runTask(
  task: BackgroundTask,
  dispatch: TaskDispatch,
  ctx: InvokeContext,
  maxToolResultBytes: number | undefined,
): Promise<EndedTask> {
  const { id, toolCall } = task;
  const failed = (content: EndedTask["content"]): EndedTask =>
    ctx.cancellation.isCancelled
      ? { id, state: "cancelled", toolCall, content: CANCELLED }
      : { id, state: "failed", toolCall, content };
  try {
    const record = await dispatch(ctx);
    if (record.error) return failed(record.content);
    return { id, state: "completed", toolCall, content: record.content };
  } catch (err) {
    if (isSuspension(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    return failed(boundToolContent(`Error: ${message}`, maxToolResultBytes));
  }
}

/** Lets the event loop turn once, so a task whose tool has already returned is
 *  counted as ended. */
const loopTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Where a part a call makes the run emit is reported. */
export type Report = (part: AgentStreamPart) => void;

export abstract class RunTasks {
  /** Whether the run itself runs its tasks. */
  abstract readonly owned: boolean;

  /** The ids of the tasks that are running, as the cap counts them. */
  protected readonly running = new Set<string>();

  /** Tasks that ended and were not told yet, in the order they ended. */
  protected ready: EndedTask[] = [];

  /** Ids of tasks known to have ended, told or not. */
  protected readonly over: Set<string>;

  private readonly starts = new WeakSet<ToolResultRecord>();

  /** @param told the ids the conversation the run was given already tells of */
  constructor(
    private readonly limit: number,
    told: ReadonlySet<string>,
  ) {
    this.over = new Set(told);
  }

  /** Whether another task may start. */
  get hasRoom(): boolean {
    return this.running.size < this.limit;
  }

  /** Start a task for `call`, answering what the model is told at once. A start
   *  past the cap is an error result: a model's wrong call is never raised. */
  start(call: ToolCall, dispatch: TaskDispatch, report: Report): ToolResultRecord {
    if (!this.hasRoom) {
      const running = this.running.size;
      return errorRecord(
        call,
        `${running} background task${running === 1 ? " is" : "s are"} already running. Wait for one to end, or call the tool without ${RUN_IN_BACKGROUND}.`,
      );
    }
    const task: RunningTask = { id: newTaskId(), state: "running", toolCall: call };
    this.running.add(task.id);
    this.begin(task, dispatch, report);
    const output = { task_id: task.id, state: task.state };
    const record: ToolResultRecord = {
      toolCallId: call.id,
      name: call.name,
      content: `${JSON.stringify(output)}\n${STARTED}`,
      output,
    };
    this.starts.add(record);
    return record;
  }

  /** Whether `record` only answers a start, its call's outcome still to come. */
  isStart(record: ToolResultRecord): boolean {
    return this.starts.has(record);
  }

  /** Answer the model's `cancel_task`. */
  cancel(call: ToolCall, report: Report): ToolResultRecord {
    const id = String(call.arguments.task_id ?? "");
    if (!this.running.has(id) && !this.over.has(id)) {
      return errorRecord(call, `no task "${id}". Running: ${[...this.running].join(", ") || "none"}.`);
    }
    const outcome = this.running.has(id) ? "requested" : "ended";
    if (outcome === "requested") this.stop(id, report);
    const output = { task_id: id, outcome };
    return { toolCallId: call.id, name: call.name, content: JSON.stringify(output), output };
  }

  protected abstract begin(task: RunningTask, dispatch: TaskDispatch, report: Report): void;

  protected abstract stop(id: string, report: Report): void;

  /** Tell the model of every task that has ended, before a call to it. */
  abstract tellReady(conversation: Conversation): AsyncGenerator<AgentStreamPart, void>;

  /** After a reply that calls no tool: whether the model must be called again
   *  for what it was told since. */
  abstract tellAfterReply(conversation: Conversation): AsyncGenerator<AgentStreamPart, boolean>;

  /** Before the run ends, or concludes, without the model being asked again. */
  abstract tellAll(conversation: Conversation): AsyncGenerator<AgentStreamPart, void>;

  /** The run ended with `failure`, or its consumer stopped reading. Resolves
   *  once nothing of the run is left running. */
  abstract abandon(failure?: unknown): Promise<void>;
}

function errorRecord(call: ToolCall, message: string): ToolResultRecord {
  return { toolCallId: call.id, name: call.name, content: `Error: ${message}`, error: true };
}

const ABANDONED = "the run ended before its background task";

/**
 * Tasks a run runs itself, each under a cancellation of its own linked to the
 * run's. A run that ends normally waits for them; one that ends any other way
 * cancels them and waits for their tools to return.
 */
export class OwnedTasks extends RunTasks {
  readonly owned = true;

  private readonly live = new Map<string, { source: CancellationSource; done: Promise<void> }>();

  /** A tool's durable suspension: the run's own, raised once the tasks beside
   *  it have ended. */
  private parked?: { error: unknown };

  private wake?: () => void;

  /** @param ctx the run's context, which every task is run under */
  constructor(
    limit: number,
    told: ReadonlySet<string>,
    private readonly ctx: InvokeContext | undefined,
    private readonly clock: Clock,
    private readonly maxToolResultBytes: number | undefined,
  ) {
    super(limit, told);
  }

  protected begin(task: RunningTask, dispatch: TaskDispatch): void {
    const source = createCancellationSource(this.clock);
    const unlink = this.ctx?.cancellation.onCancelled((reason) => source.cancel(reason));
    const ctx = deriveContext(this.ctx ?? UNCANCELLABLE_CONTEXT, { cancellation: source.token });
    const done = runTask(task, dispatch, ctx, this.maxToolResultBytes)
      .then(
        (ended) => {
          this.ready.push(ended);
        },
        (error) => {
          this.parked ??= { error };
        },
      )
      .then(() => {
        unlink?.();
        source.dispose();
        this.live.delete(task.id);
        this.running.delete(task.id);
        this.over.add(task.id);
        this.wake?.();
      });
    this.live.set(task.id, { source, done });
  }

  protected stop(id: string): void {
    this.live.get(id)?.source.cancel("the model cancelled the task");
  }

  async *tellReady(conversation: Conversation): AsyncGenerator<AgentStreamPart, void> {
    const ended = await this.take();
    for (const task of ended) yield { type: "task-finish", task };
    if (ended.length > 0) yield await conversation.append(notificationMessage(ended));
  }

  /** Waits for the next task that ended by itself and tells the model everything
   *  that is ready. A cancelled task is told too, and calls for no answer. */
  async *tellAfterReply(conversation: Conversation): AsyncGenerator<AgentStreamPart, boolean> {
    return yield* this.wait(conversation, (task) => task.state !== "cancelled");
  }

  async *tellAll(conversation: Conversation): AsyncGenerator<AgentStreamPart, void> {
    yield* this.wait(conversation, () => false);
  }

  /** Report tasks as they end, until one is `enough` or none is left, then tell
   *  of them in one message. Returns whether one was enough. */
  private async *wait(
    conversation: Conversation,
    enough: (task: EndedTask) => boolean,
  ): AsyncGenerator<AgentStreamPart, boolean> {
    const ended: EndedTask[] = [];
    while (!ended.some(enough) && (this.live.size > 0 || this.ready.length > 0 || this.parked)) {
      if (this.ready.length === 0 && this.live.size > 0) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
        this.wake = undefined;
      }
      this.ctx?.cancellation.throwIfCancelled();
      for (const task of await this.take()) {
        ended.push(task);
        yield { type: "task-finish", task };
      }
    }
    if (ended.length > 0) yield await conversation.append(notificationMessage(ended));
    return ended.some(enough);
  }

  private async take(): Promise<EndedTask[]> {
    if (this.live.size > 0) await loopTurn();
    if (this.parked) {
      await this.returned();
      throw this.parked.error;
    }
    return this.ready.splice(0);
  }

  async abandon(failure?: unknown): Promise<void> {
    // A suspension is no failure: what runs beside it finishes.
    if (!isSuspension(failure)) for (const { source } of this.live.values()) source.cancel(ABANDONED);
    await this.returned();
  }

  private async returned(): Promise<void> {
    await Promise.all([...this.live.values()].map(({ done }) => done));
  }
}

/**
 * Tasks the run's caller holds: the run asks for a start or a stop with a part
 * and never waits for a task. What ended is told before the next model call;
 * what is left when the run is over is the caller's to pass to the next one.
 */
export class HeldTasks extends RunTasks {
  readonly owned = false;

  private readonly stopping = new Set<string>();

  private iterator?: AsyncIterator<EndedTask>;

  private failure?: { error: unknown };

  private closed = false;

  constructor(
    limit: number,
    told: ReadonlySet<string>,
    private readonly input: HeldTasksInput,
    private readonly log: ResourceContext["log"],
    private readonly label: string,
  ) {
    super(limit, told);
    for (const task of input.pending) {
      if (task.state === "running") this.running.add(task.id);
      else this.receive(task);
    }
  }

  /** Whether the model has to be told of a task before its first call. */
  get hasReady(): boolean {
    return this.ready.length > 0;
  }

  /** Take in what the caller reports while the run goes on. */
  listen(): void {
    void this.read();
  }

  private async read(): Promise<void> {
    try {
      this.iterator = this.input.ended[Symbol.asyncIterator]();
      while (!this.closed) {
        const step = await this.iterator.next();
        if (step.done) return;
        this.receive(step.value);
      }
    } catch (error) {
      if (!this.closed) this.failure = { error };
      else if (!isCancellationError(error)) this.warn(error);
    }
  }

  private receive(task: EndedTask): void {
    if (this.over.has(task.id)) return;
    this.running.delete(task.id);
    this.over.add(task.id);
    this.ready.push(task);
  }

  protected begin(task: RunningTask, dispatch: TaskDispatch, report: Report): void {
    report({ type: "task-start", task });
  }

  protected stop(id: string, report: Report): void {
    if (this.stopping.has(id)) return;
    this.stopping.add(id);
    report({ type: "task-cancel", taskId: id });
  }

  async *tellReady(conversation: Conversation): AsyncGenerator<AgentStreamPart, void> {
    if (this.running.size > 0) await loopTurn();
    if (this.failure) {
      const { error } = this.failure;
      this.failure = undefined;
      throw error;
    }
    const ended = this.ready.splice(0);
    if (ended.length > 0) yield await conversation.append(notificationMessage(ended));
  }

  async *tellAfterReply(): AsyncGenerator<AgentStreamPart, boolean> {
    return false;
  }

  async *tellAll(): AsyncGenerator<AgentStreamPart, void> {}

  async abandon(): Promise<void> {}

  /** Stop reading `ended`. Not awaited by the run: a source may answer only once
   *  the read it is waiting on has. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.failure) this.warn(this.failure.error);
    void (async () => {
      try {
        const iterator = this.iterator ?? this.input.ended[Symbol.asyncIterator]();
        await iterator.return?.();
      } catch (error) {
        if (!isCancellationError(error)) this.warn(error);
      }
    })();
  }

  private warn(error: unknown): void {
    this.log.warn(`${this.label}: the 'ended' stream of 'tasks' failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The task-running half of an agent, as `Ai.RunTask` reaches it. */
export interface TaskRunner {
  runTask(
    task: RunningTask,
    context: Record<string, unknown>,
    ctx: InvokeContext | undefined,
  ): Promise<EndedTask>;
}

export function isTaskRunner(agent: unknown): agent is TaskRunner {
  return typeof (agent as TaskRunner | undefined)?.runTask === "function";
}

/** The refusal of an agent slot holding nothing that runs tasks. */
export function notATaskRunner(label: string): InvokeError {
  return new InvokeError(
    "ERR_INVALID_REFERENCE",
    `${label}: 'agent' is not a live Ai.AgentStream instance — check that Phase 5 injection ran.`,
  );
}
