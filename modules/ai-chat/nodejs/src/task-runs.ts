import {
  Stream,
  deriveContext,
  isCancellationError,
  isInvokeError,
  type CancellationSource,
  type CancellationToken,
  type InvokeContext,
  type ResourceContext,
} from "@telorun/sdk";
import { keptContent } from "./attachment-content.js";
import type { TaskRecord, ToolCall } from "./branch-tasks.js";
import { mintId } from "./chat-ids.js";
import type { EndedTask } from "./ended-tasks.js";
import type { OperationCall } from "./operation-call.js";
import {
  CANCELLED,
  ERR_JOURNAL_CANCELLED,
  INTERRUPTED,
  TIMED_OUT,
  deletionKey,
  settle,
  type EndState,
  type Ending,
} from "./pending-tasks.js";

/** An `Ai.BackgroundTask` a run handed over, nothing of it started. */
export interface StartedTask {
  id: string;
  state: "running";
  toolCall: ToolCall;
}

export type TaskRunOperations = Record<
  | "createTask"
  | "settleTask"
  | "runTask"
  | "journalRead"
  | "journalClaim"
  | "journalSink"
  | "journalRemoval"
  | "registerAttachment"
  | "blobPut",
  OperationCall
>;

export interface TaskRunSettings {
  /** The resource the tasks run for, as a span and a log record name it. */
  resource: { kind: string; name: string };
  /** `tasks.timeout`, in milliseconds. */
  timeoutMs(): number;
  /** Cancelled when the application shuts down. */
  shutdown: CancellationToken;
  /** Once a task has ended with a turn possibly due: starts it, or decides not
   *  to. `ctx` is cancelled once this process no longer answers for the task. */
  answerFor(conversation: string, task: TaskRecord, ctx: InvokeContext): Promise<void>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(err: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((onValue, onError) => {
    resolve = onValue;
    reject = onError;
  });
  // Observed where it is awaited; this only keeps an earlier end from reading as unhandled.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

const ERR_CONVERSATION_UNAVAILABLE = "ERR_CONVERSATION_UNAVAILABLE";
/** The waits before a settlement the store failed is asked again, in milliseconds, each shortened by up to half. */
const SETTLE_RETRY_MS = [200, 1000, 2000, 4000];

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));
const codeOf = (err: unknown) => (isInvokeError(err) ? err.code : undefined);

/** What a task's key is drained from: no record, only its end. */
function endingWith(over: Promise<void>): AsyncIterableIterator<never> {
  const done = { value: undefined, done: true } as const;
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    next: () => over.then(() => done),
    return: async () => done,
  };
}

/** One task while this process holds it. */
class HeldTask {
  /** What ends the task before its tool has: the first asked for counts. */
  readonly early = deferred<Ending>();
  /** The task as it was settled; nothing when that failed or its conversation is gone. */
  readonly settled = deferred<TaskRecord | undefined>();
  /** Nothing is left to do, so the key may end. */
  readonly over = deferred<void>();
  /** Set once this process ends the key with a failure of its own, already logged. */
  failed = false;

  constructor(
    readonly conversation: string,
    readonly task: StartedTask,
    readonly writer: string,
    /** Cancelled once this process no longer answers for the task. */
    readonly lost: CancellationSource,
    /** Under the task's own trace, and never cancelled: a settlement outlives the task's end. */
    readonly ctx: InvokeContext,
    /** The caller data of the turn that started it. */
    readonly context: unknown,
  ) {}

  lose(reason: string): void {
    this.early.resolve(INTERRUPTED);
    this.lost.cancel(reason);
  }
}

/**
 * The background tasks this process runs. Each goes through one order: claim
 * the journal key named by its id, create its row, run it, settle the row,
 * start a turn or decide not to, end the key. A cancel request, the time limit,
 * a shutdown or a key this process no longer holds ends it early, and it is
 * settled at once, without waiting for a tool that ignores its cancellation.
 */
export class TaskRuns {
  /** The ids of the tasks running here. */
  readonly held = new Set<string>();

  constructor(
    private readonly ops: TaskRunOperations,
    private readonly ctx: ResourceContext,
    private readonly settings: TaskRunSettings,
  ) {}

  /** Records a task on the entry holding its call and starts it. Its tool starts
   *  only once the row exists; a superseded turn's task is refused, and one whose
   *  conversation is being deleted is settled cancelled without running. */
  async start(
    { conversation, turn }: { conversation: string; turn: string },
    task: StartedTask,
    entry: string,
    context: unknown,
    ctx: InvokeContext,
  ): Promise<TaskRecord> {
    const writer = mintId("wrt_");
    await this.ops.journalClaim.invoke({ key: task.id, writer }, ctx);
    let record: TaskRecord;
    try {
      record = await this.ops.createTask.invoke(
        { id: task.id, conversation, turn, entry, toolCallId: task.toolCall.id, name: task.toolCall.name },
        ctx,
      );
    } catch (err) {
      await this.ops.journalRemoval.invoke({ key: task.id }, this.ctx.rootContext());
      throw err;
    }
    // The deletion may have listed the conversation's tasks before this row existed.
    const deletion = await this.ops.journalRead.invoke({ key: deletionKey(conversation), limit: 0 }, ctx);
    if (deletion.state === "open" || deletion.state === "finished") {
      const settled = await settle(this.ops.settleTask, task.id, CANCELLED, ctx);
      await this.ops.journalRemoval.invoke({ key: task.id }, this.ctx.rootContext());
      return settled ?? record;
    }
    this.held.add(task.id);
    this.ctx.runDetached(() => this.hold(conversation, task, writer, context));
    return record;
  }

  private async hold(conversation: string, task: StartedTask, writer: string, context: unknown): Promise<void> {
    const span = await this.ctx.openSpan(this.ctx.rootContext(), {
      ref: this.settings.resource,
      label: `background task ${task.toolCall.name}`,
    });
    const lost = this.ctx.createCancellationSource();
    const held = new HeldTask(conversation, task, writer, lost, span.context, context);
    const unlink = this.settings.shutdown.onCancelled(() => held.lose("the application is shutting down"));
    const keeping = this.keep(held);
    let failure = "A background task's result could not be stored";
    try {
      const settled = await this.runToEnd(held);
      held.settled.resolve(settled);
      this.held.delete(task.id);
      failure = "No turn could be started to tell of a background task";
      if (settled && settled.state !== "cancelled" && !lost.token.isCancelled) {
        await this.settings.answerFor(conversation, settled, deriveContext(span.context, { cancellation: lost.token }));
      }
      held.over.resolve();
    } catch (err) {
      held.settled.resolve(undefined);
      if (!lost.token.isCancelled) {
        // The key ends failed, so the next reader settles a task still running.
        this.warn(task, failure, err);
        held.failed = true;
        held.over.reject(err);
      } else {
        // A wait of `answerFor` ends so once the key is lost.
        if (!isCancellationError(err)) this.warn(task, failure, err);
        held.over.resolve();
      }
    } finally {
      this.held.delete(task.id);
      await keeping;
      unlink();
      lost.dispose();
      await span.settle("ok");
    }
  }

  /**
   * Holds the task's key open, heartbeat included, until the task is over. A
   * cancel request ends the task cancelled; one that arrives once the task ended
   * by itself takes the key back, since a turn may still be due. Any other end of
   * the key means this process lost it.
   */
  private async keep(held: HeldTask): Promise<void> {
    for (let resume = false; ; resume = true) {
      try {
        await this.ops.journalSink.invoke(
          { key: held.task.id, writer: held.writer, resume, input: new Stream(endingWith(held.over.promise)) },
          held.ctx,
        );
        return;
      } catch (err) {
        if (codeOf(err) === ERR_JOURNAL_CANCELLED) {
          held.early.resolve(CANCELLED);
          const settled = await held.settled.promise;
          if (settled && settled.state !== "cancelled") continue;
          return;
        }
        // The key ended with the failure this process put on it.
        if (held.failed) return;
        this.ctx.log.warn("A background task is no longer held by this process", {
          task: held.task.id,
          tool: held.task.toolCall.name,
          code: codeOf(err) ?? null,
          error: messageOf(err),
        });
        held.lose("the task's journal key was lost");
        return;
      }
    }
  }

  /** Runs the tool and settles the task: with the tool's result, or, when
   *  something ended the task early, at once. */
  private async runToEnd(held: HeldTask): Promise<TaskRecord | undefined> {
    const { task } = held;
    const tool = this.ctx.createCancellationSource();
    const running = this.ops.runTask
      .invoke<EndedTask>(
        { task, ...(held.context === undefined ? {} : { context: held.context }) },
        deriveContext(tool.context, traceOf(held.ctx)),
      )
      .finally(() => tool.dispose());
    const disarm = this.ctx.clock.schedule(this.settings.timeoutMs(), () => held.early.resolve(TIMED_OUT));
    const first = await Promise.race([
      running.then((ended) => ({ ended }), (error: unknown) => ({ error })),
      held.early.promise.then((ending) => ({ ending })),
    ]);
    disarm();
    if ("ending" in first) {
      if (first.ending === TIMED_OUT) this.warn(task, "A background task ran past 'tasks.timeout' and was stopped");
      running.catch((err: unknown) => {
        if (!isCancellationError(err)) this.warn(task, "The tool of a stopped background task failed", err);
      });
      tool.cancel("the background task was stopped");
      return this.settleHeld(held, first.ending);
    }
    if ("ended" in first) return this.settleResult(held, first.ended);
    // The agent could not run it at all; the tool's own failures are answers.
    this.warn(task, "A background task could not be run", first.error);
    return this.settleFailed(held, messageOf(first.error));
  }

  /** Settles a task as its tool ended it, the files it produced kept first and
   *  bound with the settlement. */
  private async settleResult(held: HeldTask, { state, content }: EndedTask): Promise<TaskRecord | undefined> {
    const attachments: string[] = [];
    let kept: unknown;
    try {
      kept = await keptContent(content, { ops: this.ops, ctx: held.ctx, kept: (id) => attachments.push(id) });
    } catch (err) {
      this.warn(held.task, "The files a background task produced could not be stored", err);
      return this.settleFailed(held, `the tool's files could not be stored: ${messageOf(err)}`);
    }
    return this.settleHeld(held, { state, content: kept, attachments });
  }

  private settleFailed(held: HeldTask, why: string): Promise<TaskRecord | undefined> {
    return this.settleHeld(held, { state: "failed", content: `Error: ${why}` });
  }

  /** Settles a task held here. A store that failed is asked again, backing off,
   *  while the key is still this process's; the key lost, once more at most. */
  private async settleHeld(
    held: HeldTask,
    ending: { state: EndState; content: unknown; attachments?: string[] },
  ): Promise<TaskRecord | undefined> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await settle(this.ops.settleTask, held.task.id, ending, held.ctx);
      } catch (err) {
        const again = codeOf(err) === ERR_CONVERSATION_UNAVAILABLE && attempt < SETTLE_RETRY_MS.length;
        if (!again || held.lost.token.isCancelled) throw err;
        await this.backoff(SETTLE_RETRY_MS[attempt]! * (1 - Math.random() / 2), held.lost.token);
      }
    }
  }

  /** `ms` on the kernel's clock, or less once `until` is cancelled. */
  private backoff(ms: number, until: CancellationToken): Promise<void> {
    return new Promise((resolve) => {
      const disarm = this.ctx.clock.schedule(ms, () => {
        unlink();
        resolve();
      });
      const unlink = until.onCancelled(() => {
        disarm();
        resolve();
      });
    });
  }

  private warn(task: StartedTask, message: string, err?: unknown): void {
    this.ctx.log.warn(message, {
      task: task.id,
      tool: task.toolCall.name,
      ...(err === undefined ? {} : { code: codeOf(err) ?? null, error: messageOf(err) }),
    });
  }
}

/** The members placing a call in the trace of `ctx`, for a context with a cancellation of its own. */
function traceOf({ traceId, invocationId, parentInvocationId }: InvokeContext): Partial<InvokeContext> {
  return traceId === undefined ? {} : { traceId, invocationId, parentInvocationId };
}
