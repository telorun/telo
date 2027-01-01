import { acceptedByModel } from "./accepted-content.js";
import type { InvokeContext, OpenSpan, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { logCompletion } from "./completion-log.js";
import { addUsage, RunUsage, tokenCounts, withTokenQuantity } from "./usage.js";
import {
  chatAttributes,
  modelNameOf,
  openAgentSpan,
  openChatSpan,
  settleFailure,
  usageAttributes,
  type AgentSpanIdentity,
} from "./agent-spans.js";
import {
  InvokeError,
  Stream,
  UNCANCELLABLE_CONTEXT,
  createCancellationSource,
  deriveContext,
  type CancellationSource,
} from "@telorun/sdk";
import {
  assembleTools,
  buildInitialMessages,
  callsOfReply,
  checkApprovalNames,
  dispatchToolCall,
  mergeAgentOptions,
  refuseBrokenCall,
  type AssembledTools,
  type ToolProviderEntry,
} from "./agent-tools.js";
import {
  backgroundTaskLimit,
  HeldTasks,
  OwnedTasks,
  runTask,
  withoutRunInBackground,
  type RunTasks,
  type TaskRunner,
} from "./background-tasks.js";
import { markedForCache } from "./cache-mark.js";
import { ContentResolution, type ContentResolverConfig } from "./content-resolution.js";
import { Conversation, pendingWork, type PendingWork } from "./conversation.js";
import { Delegation, newRunTree, withDelegation } from "./delegation.js";
import { ReplyParts, stepFinish } from "./model-parts.js";
import { interruptedCalls, recordInterrupted, type InterruptedCalls } from "./interrupted-calls.js";
import {
  conclusionRequest,
  MAX_STEPS_LIMIT,
  stepBudget,
  type StepBudget,
  type StepBudgetConfig,
} from "./step-budget.js";
import { subagentLimits, type SubagentLimits, type SubagentsConfig } from "./subagent-config.js";
import { SubagentContexts } from "./subagent-context.js";
import { checkSubagentTools } from "./subagent-tools.js";
import {
  Approver,
  settleToolCalls,
  type ApproverConfig,
  type ToolSettlement,
} from "./tool-approval.js";
import { settleTextCalls } from "./text-call-settlement.js";
import { checkTextTools, checkTextToolTags, textCallsOf, type TextToolEntry } from "./text-calls.js";
import { toldTasks } from "./task-notification.js";
import { parallelToolLimit } from "./tool-concurrency.js";
import { toolResultByteLimit } from "./tool-result-bound.js";
import {
  APPROVAL_INTERRUPT,
  type AgentStreamPart,
  type AiModelStreamInstance,
  type EndedTask,
  type FinishReason,
  type HeldTasksInput,
  type Message,
  type ModelInvokeInput,
  type RunningTask,
  type StreamPart,
  type SystemPrompt,
  type ToolApproval,
  type ToolCall,
  type Usage,
} from "./types.js";

/**
 * Ai.AgentStream — the streaming tool-use agent. Stands to Ai.Agent as Ai.TextStream
 * stands to Ai.Text: same tool-use loop, but it emits a `Stream<AgentStreamPart>` on
 * `result.output` instead of a buffered object, so the assistant's text and every tool
 * call surface as they happen.
 *
 * Tool assembly and dispatch are shared with Ai.Agent via `agent-tools.ts`, the
 * settling of a turn's calls via `tool-approval.ts`, the record of the run via
 * `conversation.ts` and its subagents via `delegation.ts`, so the two agents cannot
 * drift on tool semantics. The loop runs lazily inside the returned Stream — see
 * `runLoop()` for the part order and the cancellation contract.
 *
 * Its background tasks are the run's own, as `Ai.Agent`'s are, unless the caller
 * passes the `tasks` input and so holds them: the run then only asks for a start
 * or a stop, and `runTask` — which `Ai.RunTask` reaches — runs one for that caller.
 */
interface AiAgentStreamResource extends StepBudgetConfig {
  metadata: { name: string; module?: string };
  model: AiModelStreamInstance;
  system?: SystemPrompt;
  options?: Record<string, unknown>;
  onToolError?: "feedback" | "throw";
  maxToolResultBytes?: number | bigint;
  maxParallelTools?: number | bigint;
  maxBackgroundTasks?: number | bigint;
  toolProviders?: ToolProviderEntry[];
  approver?: ApproverConfig;
  resolver?: ContentResolverConfig;
  textTools?: TextToolEntry[];
  subagents?: SubagentsConfig;
}

interface AiAgentStreamInputs {
  prompt?: string;
  messages?: Message[];
  system?: SystemPrompt;
  options?: Record<string, unknown>;
  /** Opaque state a previous run's `provider-state` part carried, handed to the
   *  first model call so a conversation's reasoning continues across turns. */
  providerState?: unknown;
  context?: Record<string, unknown>;
  /** The caller's decisions on the calls `messages` leaves pending. */
  approvals?: ToolApproval[];
  /** Passed by a caller that holds the run's background tasks. */
  tasks?: HeldTasksInput;
}

interface AiAgentStreamOutput {
  output: Stream<AgentStreamPart>;
}

/** Why a span ends when the stream's consumer stops reading before the run does. */
const ABANDONED = "the stream's consumer stopped reading";

/** What a model call's spans are opened under. */
interface CallSpans {
  agentSpan: OpenSpan;
  agent: AgentSpanIdentity;
  modelName: string;
  label: string;
}

/** A model call that has been dispatched and not yet read. */
interface OpenedCall {
  chatSpan: OpenSpan;
  output: AsyncIterable<StreamPart>;
}

class AiAgentStream
  implements ResourceInstance<AiAgentStreamInputs, AiAgentStreamOutput>, TaskRunner
{
  private assembled?: AssembledTools;

  private readonly maxToolResultBytes: number | undefined;

  private readonly maxParallelTools: number;

  private readonly maxBackgroundTasks: number;

  private readonly budget: StepBudget;

  private readonly subagentLimits: SubagentLimits | undefined;

  private readonly subagentContexts: SubagentContexts | undefined;

  constructor(
    private readonly resource: AiAgentStreamResource,
    private readonly ctx: ResourceContext,
  ) {
    const label = `Ai.AgentStream "${resource.metadata.name}"`;
    this.maxToolResultBytes = toolResultByteLimit(resource.maxToolResultBytes, label);
    this.maxParallelTools = parallelToolLimit(resource.maxParallelTools, label);
    this.maxBackgroundTasks = backgroundTaskLimit(resource.maxBackgroundTasks, label);
    this.budget = stepBudget(resource, label);
    this.subagentLimits = resource.subagents && subagentLimits(resource.subagents, label);
    this.subagentContexts =
      this.subagentLimits && new SubagentContexts(resource.subagents, this.subagentLimits, ctx, label);
    checkApprovalNames(resource.toolProviders, label);
    checkTextToolTags(resource.textTools, label);
  }

  async invoke(
    inputs: AiAgentStreamInputs = {},
    callerCtx?: InvokeContext,
  ): Promise<AiAgentStreamOutput> {
    const name = this.resource.metadata.name;
    const label = `Ai.AgentStream "${name}"`;
    const model = this.resource.model;
    // A run of its own cancellation, linked to the caller's: a consumer that
    // stops reading cancels it, so the model call or the tools in flight are
    // aborted rather than left running until their next part.
    const stopping = createCancellationSource(this.ctx.clock);
    const unlink = callerCtx?.cancellation.onCancelled((reason) => stopping.cancel(reason));
    const ctx = deriveContext(callerCtx ?? UNCANCELLABLE_CONTEXT, { cancellation: stopping.token });
    const release = () => {
      unlink?.();
      stopping.dispose();
    };
    try {
      return await this.startRun(inputs, ctx, stopping, release, label, model, name);
    } catch (err) {
      release();
      throw err;
    }
  }

  private async startRun(
    inputs: AiAgentStreamInputs,
    ctx: InvokeContext,
    stopping: CancellationSource,
    release: () => void,
    label: string,
    model: AiModelStreamInstance,
    name: string,
  ): Promise<AiAgentStreamOutput> {
    if (!model || typeof model.invoke !== "function") {
      throw new InvokeError(
        "ERR_INVALID_REFERENCE",
        `${label}: 'model' is not a live Ai.ModelStream instance — check that Phase 5 injection ran.`,
      );
    }

    // Resolved for every run, gated call or not, and here rather than as the
    // stream is read, so an unusable approver fails the CALL.
    const approver =
      this.resource.approver && new Approver(this.resource.approver, this.ctx, label);

    const initial = buildInitialMessages(inputs, this.resource, label);
    this.subagentContexts?.check(inputs.context ?? {});
    // Refused here, from the input alone, so a bad `approvals` fails the CALL.
    const deriveTextCalls = (text: string) => this.textCallsOf(text);
    // A run whose caller holds its tasks, given no decision, runs no call an
    // earlier run left behind: it records each as interrupted.
    const interrupted =
      inputs.tasks && !inputs.approvals?.length ? interruptedCalls(initial, deriveTextCalls) : undefined;
    const pending: PendingWork = interrupted
      ? { calls: [], textCalls: [], approvals: new Map() }
      : pendingWork(initial, inputs, label, deriveTextCalls);
    const mergedOptions = mergeAgentOptions(this.resource, inputs);

    // Assemble tools eagerly so a collision / bad-reference error surfaces from
    // invoke() rather than mid-stream. Cached across invokes (list_changed deferred).
    const assembled = await this.tools();

    // Referenced content the run was given is resolved here, so a resolver
    // failure fails the CALL; a part a tool returns is resolved when its message
    // is appended, as the stream is read.
    const conversation = await Conversation.start(
      initial,
      new ContentResolution(this.resource.resolver, this.ctx, label, inputs.context ?? {}, ctx),
    );

    // The first model call is dispatched here, not when the stream is first
    // read: a request the model refuses outright fails this CALL, where a
    // `catch:` and a route's `catches:` can still answer it, and only a failure
    // during generation rejects the iteration. A run that has pending calls to
    // settle makes no model call until they are settled, which happens as the
    // stream is read; nor does one with an interrupted call to record or an ended
    // task to tell, whose messages the consumer is given before the model reads them.
    const agent: AgentSpanIdentity = { kind: "Ai.AgentStream", name };
    const spent = new RunUsage();
    const delegation =
      this.resource.subagents &&
      Delegation.ofRun(
        {
          settings: {
            ctx: this.ctx,
            label,
            agent,
            onToolError: this.resource.onToolError ?? "feedback",
            maxToolResultBytes: this.maxToolResultBytes,
            maxParallelTools: this.maxParallelTools,
            maxBackgroundTasks: this.maxBackgroundTasks,
            context: inputs.context ?? {},
          },
          config: this.resource.subagents,
          limits: this.subagentLimits!,
          tree: newRunTree(),
          model,
          options: mergedOptions,
          maxSteps: this.budget.maxSteps,
          initial,
          approver,
          resolver: this.resource.resolver,
          reported: true,
        },
        spent,
        assembled,
        {
          callsOf: deriveTextCalls,
          declared: this.resource.textTools !== undefined,
          applies: (this.resource.textTools ?? []).length > 0,
        },
      );
    const tools = withDelegation(assembled, delegation);
    const agentSpan = await openAgentSpan(this.ctx, ctx, agent);
    const spans: CallSpans = { agentSpan, agent, modelName: modelNameOf(model), label };
    const told = toldTasks(initial);
    const held =
      inputs.tasks &&
      new HeldTasks(this.maxBackgroundTasks, told, inputs.tasks, this.ctx.log, label);
    const tasks: RunTasks =
      held ??
      new OwnedTasks(
        this.maxBackgroundTasks,
        told,
        agentSpan.context,
        this.ctx.clock,
        this.maxToolResultBytes,
      );
    const releaseRun = () => {
      held?.close();
      release();
    };
    let first: OpenedCall | undefined;
    const settlesFirst = [pending, interrupted].some((left) => left && left.calls.length + left.textCalls.length > 0);
    if (!settlesFirst && !held?.hasReady) {
      try {
        first = await this.openModelCall(
          this.stepRequest(conversation, mergedOptions, tools, inputs.providerState),
          spans,
        );
      } catch (err) {
        held?.close();
        await settleFailure(agentSpan, err, { "ai.agent.steps": 1 });
        throw err;
      }
    }

    held?.listen();
    return {
      output: new Stream(
        this.closingUnread(
          this.runLoop(
            conversation,
            interrupted,
            pending,
            mergedOptions,
            tools,
            inputs.providerState,
            inputs.context ?? {},
            approver,
            tasks,
            spent,
            delegation,
            spans,
            first,
            ctx,
            releaseRun,
          ),
          first,
          agentSpan,
          stopping,
          releaseRun,
        ),
      ),
    };
  }

  /**
   * The run, as a stream that can be cancelled before it is read. A generator
   * that was never started runs none of its body when it is ended, so the call
   * and the spans this invocation already opened are closed here instead —
   * to the same end as a consumer that stops reading mid-run.
   */
  private closingUnread(
    run: AsyncGenerator<AgentStreamPart>,
    first: OpenedCall | undefined,
    agentSpan: OpenSpan,
    stopping: CancellationSource,
    release: () => void,
  ): AsyncIterable<AgentStreamPart> {
    let started = false;
    const closeUnread = async (): Promise<void> => {
      // A pull may be pending inside the run, where `return()` would wait for
      // it: cancelling first ends the model call or the tools it is awaiting.
      stopping.cancel(ABANDONED);
      if (started) return;
      started = true;
      release();
      const abandoned = { "telo.cancellation.reason": ABANDONED };
      try {
        await first?.output[Symbol.asyncIterator]().return?.();
      } finally {
        await first?.chatSpan.settle("cancelled", { attributes: abandoned });
        await agentSpan.settle("cancelled", {
          attributes: { "ai.agent.steps": first ? 1 : 0, ...abandoned },
        });
      }
    };
    const iterator: AsyncIterableIterator<AgentStreamPart> = {
      [Symbol.asyncIterator]: () => iterator,
      next: () => {
        started = true;
        return run.next();
      },
      return: async (value) => {
        await closeUnread();
        return run.return(value);
      },
      throw: async (err) => {
        await closeUnread();
        return run.throw(err);
      },
    };
    return { [Symbol.asyncIterator]: () => iterator };
  }

  /** The request of one step of the loop. */
  private stepRequest(
    conversation: Conversation,
    options: Record<string, unknown>,
    tools: AssembledTools,
    providerState: unknown,
  ): ModelInvokeInput {
    return {
      messages:
        tools.toolDefs.length > 0 ? markedForCache(conversation.forModel()) : conversation.forModel(),
      options,
      ...(tools.toolDefs.length > 0 ? { tools: tools.toolDefs } : {}),
      ...(providerState === undefined ? {} : { providerState }),
    };
  }

  /**
   * The multi-turn loop, run as the Stream is consumed. Its first model call
   * arrives already dispatched; every later one is dispatched here. A run given a
   * conversation with pending calls settles those first, and has no first call —
   * or, holding no decision while its caller holds its tasks, records them as
   * `interrupted` and runs none.
   *
   * Each model call's own `finish` becomes a `step-finish` carrying that call's
   * usage and finish reason, emitted when the call's stream ends and before its
   * tools run; the one terminal `finish` carries the usage of every call summed,
   * those of the run's subagents included.
   * `text-delta`, `reasoning-delta`, `content-part`, `tool-call-delta` and
   * `provider-state` parts forward verbatim, a `tool-call` forwards with the id it
   * keeps for the rest of the run, and each executed tool emits a `tool-result`.
   * A response's tools run side by side up to `maxParallelTools`: their
   * `tool-result` parts arrive as each completes, and the tool messages the next
   * call is given are in call order. Every message the run appends to the
   * conversation is emitted as a `message` part where it is appended: an assistant
   * turn after its `step-finish`, a tool message right after its `tool-result`.
   * A call that needs a decision is put to the approver (a
   * `tool-approval-decision` part) or left waiting; once the turn's other calls
   * have settled, each waiting call is named by a `tool-approval-request` and the
   * run ends with `finish` marked `interrupt: approval`. Provider state is also
   * kept and replayed to the next call. When `maxSteps` calls pass without the
   * model finishing, `onMaxSteps` decides: reject, finish, or make one concluding
   * call first — the last two marking the terminal `finish` `limit: max-steps`.
   *
   * A call asked to run in the background is answered at once and becomes a task.
   * One the run owns is reported by a `task-finish` part when it is told, in the
   * `message` before the next model call; after a final reply the run waits for
   * the next to end and goes on, and every other normal ending waits for all of
   * them before `finish`. With the caller holding them, the run instead asks for
   * each start and stop by a `task-start` or `task-cancel` part, tells those the
   * caller reports as ended, and never waits.
   *
   * The parts of a subagent's run arrive between its call and that call's
   * `tool-result`, at any depth side by side; the subagent waits for the reader. A
   * run that fails or is cancelled first hands on what they still report until its
   * tools have returned.
   *
   * Cancellation is re-checked after every part, between calls and before each
   * tool, and the invocation's cancellation reaches every model call and every
   * running tool — so a cancelled turn ends with `ERR_INVOKE_CANCELLED`. A call interrupted
   * before its `finish` reports no `step-finish`; one whose `finish` arrived still
   * reports it, even when the cancellation lands before that part is handled.
   *
   * The run is one `invoke_agent` span; each model call a `chat` span, open until
   * its stream ends; each tool call an `execute_tool` span. A consumer that stops
   * reading ends every open span as cancelled.
   */
  private async *runLoop(
    conversation: Conversation,
    interrupted: InterruptedCalls | undefined,
    pending: PendingWork,
    options: Record<string, unknown>,
    tools: AssembledTools,
    initialProviderState: unknown,
    context: Record<string, unknown>,
    approver: Approver | undefined,
    tasks: RunTasks,
    spent: RunUsage,
    delegation: Delegation | undefined,
    spans: CallSpans,
    first: OpenedCall | undefined,
    ctx: InvokeContext,
    release: () => void,
  ): AsyncGenerator<AgentStreamPart> {
    const { agentSpan, agent, label } = spans;
    const { maxSteps, onMaxSteps, conclusionPrompt } = this.budget;
    const settlement: ToolSettlement = {
      tools,
      onToolError: this.resource.onToolError ?? "feedback",
      maxToolResultBytes: this.maxToolResultBytes,
      maxParallelTools: this.maxParallelTools,
      label,
      clock: this.ctx.clock,
      spans: this.ctx,
      agent,
      ctx: agentSpan.context,
      context,
      approver,
      tasks,
      delegation,
    };

    // The run's own calls, which its span reports; `spent` adds its subagents'.
    const usage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    let finishReason: FinishReason = "stop";
    // Carried across calls, opaque throughout.
    let providerState: unknown = initialProviderState;
    let calls = 0;
    const runAttributes = () => ({ "ai.agent.steps": calls, ...usageAttributes(usage) });

    // The first call is open from before this body runs, so its span is closed
    // here if the run ends without reading it.
    let unread: OpenedCall | undefined = first;
    const self = this;
    /** The run ends asking: each waiting call is named, the run's tasks are waited
     *  for, then the one `finish`. */
    async function* interrupt(waiting: ToolCall[]): AsyncGenerator<AgentStreamPart> {
      for (const toolCall of waiting) yield { type: "tool-approval-request", toolCall };
      yield* tasks.tellAll(conversation);
      const total = withTokenQuantity({ ...spent.total });
      logCompletion(self.ctx.log, "Agent stream interrupted for tool approval", total, "tool-calls", {
        "ai.agent.steps": calls,
      });
      await agentSpan.settle("ok", { attributes: runAttributes() });
      yield { type: "finish", usage: total, finishReason: "tool-calls", interrupt: APPROVAL_INTERRUPT };
    }
    try {
      if (interrupted) yield* recordInterrupted(interrupted, conversation);
      // Calls the conversation left pending are settled before any model call.
      if (pending.calls.length > 0) {
        const waiting = yield* settleToolCalls(
          settlement,
          pending.calls,
          pending.approvals,
          conversation,
        );
        if (waiting.length > 0) {
          yield* interrupt(waiting);
          return;
        }
      }
      // No text call runs while a call of its reply is pending.
      if (pending.textCalls.length > 0) {
        const waiting = yield* settleTextCalls(
          settlement,
          pending.textCalls,
          pending.approvals,
          conversation,
        );
        if (waiting) {
          yield* interrupt([waiting]);
          return;
        }
      }

      for (let step = 0; step < maxSteps; step++) {
        // The first call, when it is already made, was made with nothing to tell.
        if (!unread) yield* tasks.tellReady(conversation);
        ctx?.cancellation.throwIfCancelled();

        calls += 1;
        const opened: OpenedCall =
          unread ??
          (await this.openModelCall(
            this.stepRequest(conversation, options, tools, providerState),
            spans,
          ));
        unread = undefined;
        const turn = yield* this.modelCall(opened, spans, ctx);
        if (turn.providerState !== undefined) providerState = turn.providerState;

        finishReason = turn.finish.finishReason;
        addUsage(usage, turn.finish.usage);
        spent.add(turn.finish.usage);
        yield stepFinish(this.resource.model, turn.finish.usage, finishReason);
        ctx?.cancellation.throwIfCancelled();

        // Derived once the reply has finished: the blocks are decided from the
        // whole text, whatever the finish reason.
        const textCalls = this.textCallsOf(turn.text);

        // No tools requested this call — the model has answered.
        if (turn.toolCalls.length === 0 && textCalls.length === 0) {
          yield await conversation.append({ role: "assistant", content: turn.text });
          if (yield* tasks.tellAfterReply(conversation)) continue;
          const total = withTokenQuantity({ ...spent.total });
          // Reported on the same terms as the buffered agent: the aggregate across
          // every call, since a per-call figure understates a run that looped.
          logCompletion(this.ctx.log, "Agent stream finished", total, finishReason, {
            "ai.agent.steps": calls,
          });
          await agentSpan.settle("ok", { attributes: runAttributes() });
          yield { type: "finish", usage: total, finishReason };
          return;
        }

        // Announced before any call of the reply runs.
        for (const { toolCall } of textCalls) yield { type: "tool-call", toolCall, origin: "text" };
        const toolCalls = callsOfReply(turn.toolCalls, finishReason);
        yield await conversation.append({
          role: "assistant",
          content: turn.text,
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(textCalls.length > 0 ? { textCalls: textCalls.map((call) => call.toolCall) } : {}),
        });

        // With onToolError: "throw", dispatch throws — and the throw PROPAGATES,
        // rejecting the iteration, so `catches:`, a throws union and a `try:`
        // step all see it; none of them could see a data part. Results are
        // reported as each completes; the next call is given them in the order
        // they were asked for.
        if (toolCalls.length > 0) {
          const waiting = yield* settleToolCalls(settlement, toolCalls, new Map(), conversation);
          if (waiting.length > 0) {
            yield* interrupt(waiting);
            return;
          }
        }
        const textWaiting = yield* settleTextCalls(settlement, textCalls, new Map(), conversation);
        if (textWaiting) {
          yield* interrupt([textWaiting]);
          return;
        }
      }

      // maxSteps exhausted without the model converging. Thrown rather than
      // yielded, for the same reason a tool error is.
      if (onMaxSteps === "throw") {
        throw new InvokeError(
          "ERR_AGENT_MAX_STEPS",
          `${label}: did not converge within maxSteps=${maxSteps}.`,
        );
      }
      yield* tasks.tellAll(conversation);
      if (onMaxSteps === "conclude") {
        yield* tasks.tellReady(conversation);
        // One call beyond the budget, which may not use a tool: the model is asked
        // to answer from what it has. A tool call it returns anyway is neither
        // emitted nor run, and neither are the argument deltas leading to it.
        ctx?.cancellation.throwIfCancelled();
        calls += 1;
        const turn = yield* this.modelCall(
          await this.openModelCall(
            conclusionRequest(
              conversation.forModel(),
              conclusionPrompt,
              options,
              tools.toolDefs,
              providerState,
            ),
            spans,
          ),
          spans,
          ctx,
          { withholdToolCalls: true },
        );
        finishReason = turn.finish.finishReason;
        addUsage(usage, turn.finish.usage);
        spent.add(turn.finish.usage);
        yield stepFinish(this.resource.model, turn.finish.usage, finishReason);
        const total = withTokenQuantity({ ...spent.total });
        logCompletion(this.ctx.log, "Agent stream concluded at maxSteps", total, finishReason, {
          "ai.agent.steps": calls,
          "ai.agent.max_steps": maxSteps,
        });
        await agentSpan.settle("ok", { attributes: runAttributes() });
        yield await conversation.append({ role: "assistant", content: turn.text });
        yield { type: "finish", usage: total, finishReason, limit: MAX_STEPS_LIMIT };
        return;
      }
      // `onMaxSteps: "return"` — the terminal finish is marked by `limit`. The
      // buffered agent warns here for the same reason.
      const total = withTokenQuantity({ ...spent.total });
      this.ctx.log.warn("Agent stream stopped at maxSteps without converging", {
        "ai.agent.max_steps": maxSteps,
        "gen_ai.usage.input_tokens": total.promptTokens,
        "gen_ai.usage.output_tokens": total.completionTokens,
      });
      await agentSpan.settle("ok", { attributes: runAttributes() });
      yield { type: "finish", usage: total, finishReason, limit: MAX_STEPS_LIMIT };
    } catch (err) {
      await tasks.abandon(err);
      await settleFailure(agentSpan, err, runAttributes());
      throw err;
    } finally {
      try {
        // Tasks are left here only when the consumer stopped reading mid-run.
        await tasks.abandon();
        // A first call the run ended without reading is still open.
        await unread?.output[Symbol.asyncIterator]().return?.();
      } finally {
        await unread?.chatSpan.settle("cancelled");
        // Reached unsettled only when the consumer stopped reading mid-run.
        await agentSpan.settle("cancelled", {
          attributes: { ...runAttributes(), "telo.cancellation.reason": ABANDONED },
        });
        release();
      }
    }
  }

  /** Run a task this agent's run handed to the caller holding its tasks, through
   *  the tool set the run was given. The call was approved in the run and is not
   *  judged again. A cancelled `ctx` ends it with the cancellation, once the tool
   *  has returned, unless the tool completed all the same. */
  async runTask(
    task: RunningTask,
    context: Record<string, unknown>,
    ctx: InvokeContext = UNCANCELLABLE_CONTEXT,
  ): Promise<EndedTask> {
    const { name } = this.resource.metadata;
    const { dispatch } = await this.tools();
    const call = task.toolCall;
    const label = `Ai.AgentStream "${name}"`;
    const agent: AgentSpanIdentity = { kind: "Ai.AgentStream", name };
    const ended = await runTask(
      task,
      (taskCtx) =>
        call.argumentsError === undefined
          ? dispatchToolCall(
              withoutRunInBackground(call),
              dispatch,
              "feedback",
              this.maxToolResultBytes,
              label,
              this.ctx,
              agent,
              taskCtx,
              context,
              true,
            )
          : refuseBrokenCall(
              call,
              "feedback",
              this.maxToolResultBytes,
              label,
              this.ctx,
              agent,
              taskCtx,
              true,
            ),
      ctx,
      this.maxToolResultBytes,
    );
    if (ended.state === "cancelled") ctx.cancellation.throwIfCancelled();
    return ended;
  }

  /** The tool set, assembled on first use and cached (list_changed refresh deferred). */
  private async tools(): Promise<AssembledTools> {
    if (!this.assembled) {
      const label = `Ai.AgentStream "${this.resource.metadata.name}"`;
      const { toolProviders, textTools, subagents } = this.resource;
      const assembled = await assembleTools(toolProviders, label, this.ctx.log, subagents !== undefined);
      checkTextTools(textTools, assembled, label);
      checkSubagentTools(subagents, assembled, label);
      this.assembled = assembled;
    }
    return this.assembled;
  }

  /** The text calls a reply yields. */
  private textCallsOf(text: string) {
    return textCallsOf(text, this.resource.textTools, this.ctx);
  }

  /** Dispatch one model call under its `chat` span, which stays open until the
   *  call's stream ends. A model that refuses the request fails here. */
  private async openModelCall(request: ModelInvokeInput, spans: CallSpans): Promise<OpenedCall> {
    const chatSpan = await openChatSpan(this.ctx, spans.agentSpan, spans.agent, spans.modelName);
    try {
      const turn = await this.resource.model.invoke(request, chatSpan.context);
      return { chatSpan, output: turn.output };
    } catch (err) {
      await settleFailure(chatSpan, err);
      throw err;
    }
  }

  /**
   * Reads one dispatched model call: forwards its parts and returns what the loop
   * needs of it, then closes the call's `chat` span.
   */
  private async *modelCall(
    { chatSpan, output }: OpenedCall,
    spans: CallSpans,
    ctx?: InvokeContext,
    /** The concluding call may not use a tool: one it returns is dropped here,
     *  with its argument deltas. */
    { withholdToolCalls = false }: { withholdToolCalls?: boolean } = {},
  ): AsyncGenerator<
    AgentStreamPart,
    {
      toolCalls: ToolCall[];
      text: string;
      finish: { usage: Usage; finishReason: FinishReason };
      providerState: unknown;
    }
  > {
    const reply = new ReplyParts(spans.label, withholdToolCalls);
    let text = "";
    let finish: { usage: Usage; finishReason: FinishReason } | undefined;
    let providerState: unknown;
    try {
      for await (const sent of output) {
        // A `finish` is recorded whatever the cancellation state: the call it
        // closes completed and was billed, so its usage must still be reported.
        if (sent.type === "finish") {
          finish = { usage: tokenCounts(sent.usage), finishReason: sent.finishReason };
          continue;
        }
        ctx?.cancellation.throwIfCancelled();
        const part = reply.read(sent);
        if (!part) continue;
        if (part.type === "text-delta") text += part.delta;
        // Forwarded so a caller can keep it for its next run, and kept for the next
        // call, which is what lets reasoning survive the loop.
        if (part.type === "provider-state") providerState = part.providerState;
        yield part;
      }
      if (!finish) {
        // Interrupted before its finish: the call reports no step-finish.
        ctx?.cancellation.throwIfCancelled();
        throw new InvokeError(
          "ERR_CONTRACT_VIOLATION",
          `${spans.label}: the model's stream ended without a 'finish' part, which every Ai.ModelStream call must end with.`,
        );
      }
      await chatSpan.settle("ok", {
        attributes: chatAttributes(finish.usage, finish.finishReason),
      });
      return { toolCalls: reply.toolCalls, text, finish, providerState };
    } catch (err) {
      await settleFailure(chatSpan, err);
      throw err;
    } finally {
      // Reached unsettled only when the consumer stopped reading mid-call.
      await chatSpan.settle("cancelled", { attributes: { "telo.cancellation.reason": ABANDONED } });
    }
  }

  snapshot(): Record<string, unknown> {
    return { accepts: acceptedByModel(this.resource.model) };
  }
}

export function register(): void {}

export async function create(
  resource: AiAgentStreamResource,
  ctx: ResourceContext,
): Promise<AiAgentStream> {
  return new AiAgentStream(resource, ctx);
}

