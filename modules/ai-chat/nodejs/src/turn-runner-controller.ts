import { createHash } from "node:crypto";
import type { ConversationOwner } from "@telorun/ai-conversation";
import {
  InvokeError,
  Stream,
  celTimestampFromMillis,
  createCancellationSource,
  deriveContext,
  isInvokeError,
  timestampMillis,
  type CancellationSource,
  type CelTimestamp,
  type InvokeContext,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import type { TaskRecord } from "./branch-tasks.js";
import { canonicalJson } from "./canonical-json.js";
import { mintId } from "./chat-ids.js";
import {
  ERR_CONVERSATION_CONFLICT,
  ERR_CONVERSATION_NOT_FOUND,
  conflictAfterRetries,
  idempotencyConflict,
  turnRunning,
} from "./chat-refusals.js";
import { isChatEndpoint, type ChatEndpoint } from "./conversation-controller.js";
import { requireOwner } from "./conversation-ownership.js";
import { titleIfUntitled } from "./conversation-titles.js";
import { TASK_READ_MS } from "./ended-tasks.js";
import { operationsOf } from "./operation-call.js";
import { pendingTasks } from "./pending-tasks.js";
import { TaskRuns } from "./task-runs.js";
import {
  ERR_CONVERSATION_ATTACHMENT_NOT_FOUND,
  TURN_OPERATIONS,
  attachmentRefused,
  latestBranch,
  planTurn,
  turnRequestOf,
  unattendedPlan,
  unattendedTurnDue,
  versionOf,
  type TurnOperations,
  type TurnPlan,
  type TurnRequest,
} from "./turn-plan.js";
import { TurnInput, turnRecords, type TurnIdentity, type TurnSettings } from "./turn-run.js";
import { TurnTasks } from "./turn-tasks.js";

/** How many rounds admission tries against a header that keeps changing. */
const ADMISSION_ROUNDS = 3;
/** How many times an idempotent send re-reads a key another send is settling. */
const IDEMPOTENCY_READS = 5;

interface RunnerResource extends Record<string, unknown> {
  metadata: { name: string; module?: string };
  conversation?: unknown;
}

/** What an idempotency key records before any effect: the request it was
 *  first sent with and the ids that request is admitted under. */
interface Intent {
  fingerprint: string;
  conversation: string;
  turn: string;
}

interface TurnStarted {
  conversation: string;
  turn: string;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A request's fingerprint; an absent parent and a null one differ. */
function fingerprintOf(request: TurnRequest): string {
  return sha256(
    canonicalJson({
      conversation: request.conversation,
      ...(Object.hasOwn(request, "parent") ? { parent: request.parent } : {}),
      message: request.message,
      attachments: request.attachments,
      approvals: request.approvals,
      messageContext: request.messageContext,
    }),
  );
}

/** Where an idempotency key is kept on the journal: each owner's keys are its
 *  own, so another's key never answers its conversation. Callers without an
 *  owner share one set, under the key alone. */
function idempotencyKeyOf(owner: ConversationOwner | null, key: string): string {
  if (owner === null) return `idempotency/${sha256(key)}`;
  return `idempotency/${sha256(canonicalJson(owner))}/${sha256(key)}`;
}

const codeOf = (err: unknown) => (isInvokeError(err) ? err.code : undefined);

/**
 * The private controller behind AiChat.StartTurn: admits a turn, runs it
 * detached into the turn's journal key, and holds the running turns so a
 * shutdown fails each key as cancelled rather than leaving it to go stale. It
 * holds the background tasks those turns start as well, and starts a turn of its
 * own when one that ended has nobody else to tell the model.
 */
class TurnRunner implements ResourceInstance {
  private readonly ops: TurnOperations;
  private readonly label: string;
  private readonly shutdown: CancellationSource;
  private readonly tasks: TaskRuns;

  constructor(
    private readonly resource: RunnerResource,
    private readonly ctx: ResourceContext,
  ) {
    this.shutdown = createCancellationSource(ctx.clock);
    this.label = `AiChat.StartTurn "${resource.metadata.name}"`;
    this.ops = operationsOf(ctx, resource, "AiChat.StartTurn", TURN_OPERATIONS);
    this.tasks = new TaskRuns(this.ops, ctx, {
      resource: { kind: "AiChat.StartTurn", name: resource.metadata.name },
      timeoutMs: () => this.endpoint().taskLimits().timeoutMs,
      shutdown: this.shutdown.token,
      answerFor: (conversation, task, runCtx) => this.answerFor(conversation, task, runCtx),
    });
  }

  init() {
    return this.ctx.effect("running turns", async () => ({
      result: undefined,
      // Each running turn's agent is cancelled, so its sink fails the key with
      // ERR_INVOKE_CANCELLED, and each background task is settled as interrupted;
      // the detached drains are awaited after this.
      inverse: () => this.shutdown.cancel("the application is shutting down"),
    }));
  }

  private endpoint(): ChatEndpoint {
    return this.ctx.resolveRef(
      this.resource.conversation,
      isChatEndpoint,
      () => `${this.label}: 'conversation'`,
      "AiChat.Conversation",
    );
  }

  async invoke(inputs: Record<string, any>, invokeCtx?: InvokeContext): Promise<TurnStarted> {
    const ctx = invokeCtx ?? this.ctx.rootContext();
    const request = turnRequestOf(inputs);
    if (inputs.idempotencyKey === undefined) {
      const ids = { conversation: request.conversation ?? mintId("cnv_"), turn: mintId("trn_") };
      const rounds = this.admission(request, ids, "", ctx);
      while (true) {
        const step = await rounds.next();
        if (step.done) return step.value;
      }
    }
    return this.idempotent(request, inputs.idempotencyKey as string, ctx);
  }

  /**
   * Admission, as the plan orders it, each round recorded as an intent first:
   * read the header, judge its turn by the journal, plan the turn, claim the
   * new key, then admit it at the version read. On a version conflict the
   * claimed key is removed and the next round starts under a new turn id.
   */
  private async *admission(
    request: TurnRequest,
    ids: { conversation: string; turn: string },
    fingerprint: string,
    ctx: InvokeContext,
  ): AsyncGenerator<Intent, TurnStarted> {
    const isNew = request.conversation === undefined;
    const spec = await this.endpoint().provide();
    const expiredBefore = this.expiredBefore();
    let turn = ids.turn;
    for (let round = 0; round < ADMISSION_ROUNDS; round++) {
      yield { fingerprint, conversation: ids.conversation, turn };
      // A new conversation is created only once its first message is judged
      // admissible, so a refusal leaves nothing behind.
      let plan = isNew
        ? await planTurn(this.ops, request, ids.conversation, isNew, expiredBefore, spec, ctx)
        : undefined;
      const header = isNew
        ? await this.ops.create.invoke({ id: ids.conversation, owner: request.owner }, ctx)
        : await this.ops.read.invoke({ conversation: ids.conversation }, ctx);
      // Before anything of the conversation is told, a running turn's id above all.
      requireOwner(header, ids.conversation, request.owner);
      if (await this.isOpen(header.turn, ctx)) throw turnRunning(ids.conversation, header.turn);
      // Read before the branch, which then shows a task whose runner died as ended.
      if (!isNew) await this.pendingTasks(ids.conversation, ctx);
      plan ??= await planTurn(this.ops, request, ids.conversation, isNew, expiredBefore, spec, ctx);
      const text = plan.decisions.length === 0 ? request.message : undefined;
      if (await this.admitted({ conversation: ids.conversation, turn }, header, plan, text, expiredBefore, ctx)) {
        return { conversation: ids.conversation, turn };
      }
      turn = mintId("trn_");
    }
    throw conflictAfterRetries(ids.conversation);
  }

  /** The instant before which an upload no message sent has expired, whether or
   *  not an expiry pass has run. */
  private expiredBefore(): CelTimestamp {
    return celTimestampFromMillis(timestampMillis(this.ctx.now()) - this.endpoint().pendingRetentionMs()) as CelTimestamp;
  }

  private async isOpen(turn: string | null, ctx: InvokeContext): Promise<boolean> {
    return turn !== null && (await this.ops.journalRead.invoke({ key: turn, limit: 0 }, ctx)).state === "open";
  }

  private pendingTasks(conversation: string, ctx: InvokeContext): Promise<TaskRecord[]> {
    return pendingTasks(this.ops, conversation, this.tasks.held, ctx);
  }

  /** Claims the turn's key and admits it at the version `header` was read at,
   *  then runs it; false, the key removed, when the header changed since. */
  private async admitted(
    identity: TurnIdentity,
    header: Record<string, unknown>,
    plan: TurnPlan,
    text: string | undefined,
    expiredBefore: CelTimestamp,
    ctx: InvokeContext,
  ): Promise<boolean> {
    const { conversation, turn } = identity;
    const writer = mintId("wrt_");
    await this.ops.journalClaim.invoke({ key: turn, writer }, ctx);
    try {
      await this.ops.admit.invoke(
        { conversation, version: versionOf(header), turn, attachments: plan.attachments, expiredBefore },
        ctx,
      );
    } catch (err) {
      const code = codeOf(err);
      if (code !== ERR_CONVERSATION_CONFLICT && code !== ERR_CONVERSATION_ATTACHMENT_NOT_FOUND) throw err;
      await this.ops.journalRemoval.invoke({ key: turn }, ctx);
      if (code === ERR_CONVERSATION_CONFLICT) return false;
      // A file bound or released between the plan and the admission.
      const refused = String(((err as InvokeError).data as { attachment?: unknown } | undefined)?.attachment ?? "");
      throw attachmentRefused(refused, Math.max(0, plan.attachments.indexOf(refused)));
    }
    this.start(identity, writer, plan, text, ctx);
    return true;
  }

  /**
   * Answers for a task this process ran to its end: until the model is told, it
   * waits for a running turn, and once none runs it starts the turn that tells
   * it — or decides that none is due. Decided from the top again whenever
   * another write was admitted first.
   */
  private async answerFor(conversation: string, task: TaskRecord, ctx: InvokeContext): Promise<void> {
    const { maxUnattendedTurns } = this.endpoint().taskLimits();
    while (true) {
      let header: Record<string, any>;
      try {
        header = await this.ops.read.invoke({ conversation }, ctx);
      } catch (err) {
        if (codeOf(err) === ERR_CONVERSATION_NOT_FOUND) return;
        throw err;
      }
      const pending = (await this.pendingTasks(conversation, ctx)).some(({ id }) => id === task.id);
      if (!pending || maxUnattendedTurns === 0) return;
      if (await this.isOpen(header.turn, ctx)) {
        await this.pause(TASK_READ_MS, ctx);
        continue;
      }
      const branch = await latestBranch(this.ops, conversation, ctx);
      if (!unattendedTurnDue(branch, task.id, maxUnattendedTurns)) return;
      ctx.cancellation.throwIfCancelled();
      const identity = { conversation, turn: mintId("trn_") };
      if (await this.admitted(identity, header, unattendedPlan(branch), undefined, this.expiredBefore(), ctx)) return;
    }
  }

  /** `ms` on the kernel's clock; a cancelled `ctx` ends it with the cancellation. */
  private async pause(ms: number, ctx: InvokeContext): Promise<void> {
    ctx.cancellation.throwIfCancelled();
    await new Promise<void>((resolve) => {
      const unlink = ctx.cancellation.onCancelled(() => {
        disarm();
        resolve();
      });
      const disarm = this.ctx.clock.schedule(ms, () => {
        unlink();
        resolve();
      });
    });
    ctx.cancellation.throwIfCancelled();
  }

  /** Admission under an idempotency key kept on the turn journal. */
  private async idempotent(request: TurnRequest, key: string, ctx: InvokeContext): Promise<TurnStarted> {
    const idemKey = idempotencyKeyOf(request.owner, key);
    const fingerprint = fingerprintOf(request);
    const reused = () =>
      idempotencyConflict(`The idempotency key was first sent with a different request; send this one under a new key.`);
    for (let read = 0; read < IDEMPOTENCY_READS; read++) {
      const snapshot = await this.ops.journalRead.invoke({ key: idemKey }, ctx);
      const intents = (snapshot.entries as Array<{ data: Intent }>).map((entry) => entry.data);
      const last = intents[intents.length - 1];
      switch (snapshot.state) {
        case "unknown": {
          const writer = mintId("wrt_");
          try {
            await this.ops.journalClaim.invoke({ key: idemKey, writer }, ctx);
          } catch (err) {
            if (codeOf(err) === "ERR_JOURNAL_KEY_BUSY") continue;
            throw err;
          }
          const ids = { conversation: request.conversation ?? mintId("cnv_"), turn: mintId("trn_") };
          return this.recorded(idemKey, writer, request, ids, fingerprint, ctx);
        }
        case "open": {
          // Another send is being admitted under this key: wait for its ending.
          try {
            const { output } = await this.ops.journalSource.invoke({ key: idemKey }, ctx);
            const entries = (output as AsyncIterable<unknown>)[Symbol.asyncIterator]();
            while (!(await entries.next()).done);
          } catch (err) {
            // Only the key's own ending is read again above: the other send's
            // failure, recorded on the key. Anything else is this call's.
            if (ctx.cancellation.isCancelled) throw err;
            const ended = await this.ops.journalRead.invoke({ key: idemKey, limit: 0 }, ctx);
            if (ended.state !== "failed" && ended.state !== "removed") throw err;
          }
          continue;
        }
        case "finished":
          if (!last || last.fingerprint !== fingerprint) throw reused();
          return { conversation: last.conversation, turn: last.turn };
        case "failed": {
          if (last && last.fingerprint !== fingerprint) throw reused();
          const writer = mintId("wrt_");
          try {
            await this.ops.journalClaim.invoke({ key: idemKey, writer, resume: true }, ctx);
          } catch (err) {
            if (codeOf(err) === "ERR_JOURNAL_KEY_BUSY") continue;
            throw err;
          }
          if (!last) {
            const ids = { conversation: request.conversation ?? mintId("cnv_"), turn: mintId("trn_") };
            return this.recorded(idemKey, writer, request, ids, fingerprint, ctx);
          }
          const turnKey = await this.ops.journalRead.invoke({ key: last.turn, limit: 0 }, ctx);
          if (turnKey.state === "removed") {
            const ids = { conversation: last.conversation, turn: mintId("trn_") };
            return this.recorded(idemKey, writer, request, ids, fingerprint, ctx);
          }
          if (turnKey.state === "unknown") {
            return this.recorded(idemKey, writer, request, last, fingerprint, ctx);
          }
          // A turn key claimed by an attempt that died before the header named
          // it was never admitted: the retry admits a new turn.
          const header = await this.ops.read.invoke({ conversation: last.conversation }, ctx);
          if (header.turn !== last.turn && turnKey.state !== "finished") {
            const ids = { conversation: last.conversation, turn: mintId("trn_") };
            return this.recorded(idemKey, writer, request, ids, fingerprint, ctx);
          }
          // The first attempt's turn exists: the retry answers it.
          await this.ops.journalSink.invoke({ key: idemKey, writer, input: new Stream(emptyRecords()) }, ctx);
          return { conversation: last.conversation, turn: last.turn };
        }
        default:
          throw idempotencyConflict(
            "The idempotency key is no longer remembered; send the request under a new key.",
          );
      }
    }
    throw idempotencyConflict(
      "Another request under this idempotency key did not settle; send the request again.",
    );
  }

  /** Admission drained into the idempotency key: each intent journaled before
   *  the effects it leads to, a refusal failing the key with its code. */
  private async recorded(
    idemKey: string,
    writer: string,
    request: TurnRequest,
    ids: { conversation: string; turn: string },
    fingerprint: string,
    ctx: InvokeContext,
  ): Promise<TurnStarted> {
    let started: TurnStarted | undefined;
    const rounds = this.admission(request, ids, fingerprint, ctx);
    async function* intents(): AsyncGenerator<Intent> {
      started = yield* rounds;
    }
    await this.ops.journalSink.invoke({ key: idemKey, writer, input: new Stream(intents()) }, ctx);
    if (!started) throw new InvokeError("ERR_CONTRACT_VIOLATION", `${this.label}: admission ended without a turn.`);
    return started;
  }

  /** Runs an admitted turn detached, draining its records into the turn's key
   *  under the writer that claimed it. */
  private start(
    identity: TurnIdentity,
    writer: string,
    plan: TurnPlan,
    text: string | undefined,
    admittedBy: InvokeContext,
  ): void {
    // The turn's own context, opened through the runtime: what the turn reads
    // (the agent's streamed output) is held for it until the turn ends.
    const stop = this.ctx.createCancellationSource();
    const unlink = this.shutdown.token.onCancelled((reason) => stop.cancel(reason));
    // The run continues the admitting call's trace, and inherits neither its
    // cancellation nor its zones: it outlives the call.
    const runCtx: InvokeContext = deriveContext(
      stop.context,
      admittedBy.traceId === undefined
        ? {}
        : {
            traceId: admittedBy.traceId,
            invocationId: admittedBy.invocationId,
            parentInvocationId: admittedBy.parentInvocationId,
          },
    );
    const titler = this.endpoint().titler?.();
    // A title is the turn's courtesy, not its work: a failure is logged and the turn ends as it would have.
    const beforeEnd = titler
      ? async (reply: string) => {
          try {
            await titleIfUntitled(this.ops, titler, identity.conversation, text ?? "", reply, runCtx);
          } catch (err) {
            if (runCtx.cancellation.isCancelled) throw err;
            this.ctx.log.warn("A conversation could not be titled", {
              conversation: identity.conversation,
              turn: identity.turn,
              code: codeOf(err) ?? null,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      : undefined;
    const tasks = new TurnTasks(
      this.ops.blobGet,
      {
        start: (task, entry, context, ctx) => this.tasks.start(identity, task, entry, context, ctx),
        cancel: async (id, ctx) => void (await this.ops.journalCancel.invoke({ key: id }, ctx)),
        pending: (ctx) => this.pendingTasks(identity.conversation, ctx),
      },
      this.ctx.clock,
      runCtx,
    );
    const endpoint = this.endpoint();
    const settings: TurnSettings = {
      showSubagentWork: endpoint.showsSubagentWork(),
      agentInputs: (messages) => endpoint.agentInputs({ conversation: { id: identity.conversation }, messages }),
    };
    const input = new TurnInput(
      (agentOutput) => turnRecords(this.ops, identity, plan, text, tasks, settings, runCtx, agentOutput, beforeEnd),
      stop,
      this.ctx.log,
      identity.turn,
    );
    this.ctx.runDetached(async () => {
      try {
        await this.ops.journalSink.invoke({ key: identity.turn, writer, input: new Stream(input) }, runCtx);
      } catch (err) {
        // The key holds the ending — readers see it as the turn's last events.
        this.ctx.log.warn("A turn ended without finishing", {
          conversation: identity.conversation,
          turn: identity.turn,
          code: codeOf(err) ?? null,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        unlink();
        stop.dispose();
      }
    });
  }

  snapshot(): Record<string, unknown> {
    return {};
  }
}

async function* emptyRecords(): AsyncGenerator<never> {}

export function register(): void {}

export async function create(resource: RunnerResource, ctx: ResourceContext): Promise<TurnRunner> {
  return new TurnRunner(resource, ctx);
}
