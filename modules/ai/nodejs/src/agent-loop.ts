import type { InvokeContext, ResourceContext } from "@telorun/sdk";
import { InvokeError } from "@telorun/sdk";
import {
  chatAttributes,
  modelNameOf,
  openAgentSpan,
  openChatSpan,
  settleFailure,
  usageAttributes,
  type AgentSpanIdentity,
} from "./agent-spans.js";
import { assertUniqueCallId, callsOfReply, normalizeToolCall, type AssembledTools } from "./agent-tools.js";
import { OwnedTasks, type Report } from "./background-tasks.js";
import { markedForCache } from "./cache-mark.js";
import type { MessageContent } from "./content.js";
import type { Conversation, PendingWork } from "./conversation.js";
import type { Delegation } from "./delegation.js";
import { ReplyParts, replyParts, stepFinish } from "./model-parts.js";
import { conclusionRequest, MAX_STEPS_LIMIT, type StepBudget } from "./step-budget.js";
import { foldStream, type ReplyPart } from "./stream-fold.js";
import type { AnswerCheck } from "./structured-answer.js";
import type { AnyModel } from "./subagent-config.js";
import { settleTextCalls } from "./text-call-settlement.js";
import { textCallTrace, type RunTextTools, type TextCall, type TextCallTrace } from "./text-calls.js";
import { settleToolCalls, type ApprovalAsk, type ToolSettlement } from "./tool-approval.js";
import {
  APPROVAL_INTERRUPT,
  type AgentStreamPart,
  type ApprovalDecision,
  type CompletionResult,
  type FinishReason,
  type Message,
  type ModelInvokeInput,
  type ToolApproval,
  type ToolCall,
  type ToolResultRecord,
  type Usage,
} from "./types.js";
import { addUsage, tokenCounts, withTokenQuantity, type RunUsage } from "./usage.js";

/** One model call of the run. */
export interface StepTrace {
  text: string;
  toolCalls: ToolCall[];
  /** The text calls the reply yielded; present when the run has `textTools`. */
  textCalls?: TextCallTrace[];
}

/** A settled tool call as the model saw it; the tool's own result travels on
 *  the streaming agent's part only. */
interface SettledToolCall {
  toolCallId: string;
  name: string;
  content: MessageContent;
  error?: boolean;
  code?: string;
  denied?: boolean;
  origin?: "text";
}

export interface AiAgentOutput {
  text: string;
  usage: Usage;
  finishReason: FinishReason;
  /** Set when the step budget, not the model, ended the run. */
  limit?: typeof MAX_STEPS_LIMIT;
  steps: StepTrace[];
  /** Every tool call the run settled, in the order its result was recorded. */
  toolResults: SettledToolCall[];
  /** Every message the run appended to the conversation, in order. */
  messages: Message[];
  /** Set when the run ended with calls waiting for a decision. */
  interrupt?: typeof APPROVAL_INTERRUPT;
  /** The calls waiting for a decision, in call order. */
  approvalRequests?: ToolCall[];
  /** What the approver answered, in the order it answered. */
  approvalDecisions?: ApprovalDecision[];
  /** Opaque model state to hand to the next run. */
  providerState?: unknown;
}

/** What an agent's runs share, whatever their depth. */
export interface AgentRunSettings {
  ctx: ResourceContext;
  /** The agent's identity in messages (`Ai.Agent "x"`). */
  label: string;
  agent: AgentSpanIdentity;
  onToolError: "feedback" | "throw";
  maxToolResultBytes: number | undefined;
  maxParallelTools: number;
  maxBackgroundTasks: number;
  /** The caller's data for the tools. */
  context: Record<string, unknown>;
}

/** One buffered run of an agent: its caller's, or a subagent's. */
export interface AgentRun {
  settings: AgentRunSettings;
  /** The model called, buffered or streaming; a stream is drained. */
  model: AnyModel;
  options: Record<string, unknown>;
  tools: AssembledTools;
  textTools: RunTextTools;
  approver: ApprovalAsk | undefined;
  conversation: Conversation;
  pending: PendingWork;
  /** Ids of the background tasks the conversation already tells of. */
  told: ReadonlySet<string>;
  budget: StepBudget;
  /** Opaque state of a previous run, handed to the first model call. */
  providerState?: unknown;
  /** What the run and every subagent beneath it spend. */
  spent: RunUsage;
  /** Starts subagents; absent where the run is not offered to. */
  delegation: Delegation | undefined;
  /** What the reply ending the run is held to; a subagent's `structuredOutput`. */
  answer?: AnswerCheck;
  /** The name a subagent runs under, and its depth; absent on the caller's run. */
  subagent?: { name: string; depth: number };
  /** Takes each part of the run as it happens, the ones `Ai.AgentStream` emits for
   *  its own; absent where nobody reads them. */
  report?: Report;
  invokeCtx: InvokeContext | undefined;
}

/** What a run ended with. */
export interface FinishedRun {
  output: AiAgentOutput;
  /** The model calls it made itself. */
  calls: number;
  /** The typed answer, when the run is held to a shape and completed. */
  answer?: { value: unknown };
}

/** Call a model of either kind for a complete answer, whose calls have their ids.
 *  `forward` takes its parts as they arrive; a buffered model's come all at once.
 *  `withholdToolCalls` drops the calls of a reply that may make none. */
async function callModel(
  model: AnyModel,
  request: ModelInvokeInput,
  ctx: InvokeContext,
  label: string,
  forward: ((part: ReplyPart) => Promise<void>) | undefined,
  withholdToolCalls: boolean,
): Promise<CompletionResult> {
  const answered = await model.invoke(request, ctx);
  if (!("output" in answered)) {
    const toolCalls = withholdToolCalls ? [] : (answered.toolCalls ?? []).map(normalizeToolCall);
    const reply = { ...answered, toolCalls };
    if (forward) for (const part of replyParts(reply)) await forward(part);
    return reply;
  }
  const reply = new ReplyParts(label, withholdToolCalls);
  const { finish, ...folded } = await foldStream(answered.output, async (sent) => {
    ctx.cancellation.throwIfCancelled();
    const part = reply.read(sent);
    if (part) await forward?.(part);
    return part;
  });
  if (finish) return { ...folded, ...finish };
  ctx.cancellation.throwIfCancelled();
  throw new InvokeError(
    "ERR_CONTRACT_VIOLATION",
    `${label}: the model's stream did not end with one 'finish' part, which every Ai.ModelStream call must end with.`,
  );
}

/**
 * The tool-use loop of a buffered run, `Ai.Agent`'s own and every subagent's:
 * calls the model with the run's tools, settles the calls it asks for, replays the
 * results, and repeats until the model answers or the step budget decides. The run
 * is one `invoke_agent` span; a failure closes it and is rethrown.
 */
export async function runAgentLoop(run: AgentRun): Promise<FinishedRun> {
  const { settings, model, options, tools, conversation, pending, spent, report, invokeCtx } = run;
  const { ctx, label, agent } = settings;
  if (!model || typeof model.invoke !== "function") {
    throw new InvokeError(
      "ERR_INVALID_REFERENCE",
      `${label}: 'model' is not a live Ai.Model instance — check that Phase 5 injection ran.`,
    );
  }
  const { toolDefs } = tools;
  const { maxSteps, onMaxSteps, conclusionPrompt } = run.budget;

  // The run's own calls, which its span reports; `spent` adds its subagents'.
  const usage: Usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const steps: StepTrace[] = [];
  const toolResults: SettledToolCall[] = [];
  const decisions: ApprovalDecision[] = [];
  let last: CompletionResult | undefined;
  // Carried across turns, opaque throughout.
  let providerState: unknown = run.providerState;

  const modelName = modelNameOf(model);
  let calls = 0;
  const runAttributes = () => ({ "ai.agent.steps": calls, ...usageAttributes(usage) });
  const textCallsField = (traces: TextCallTrace[]) => (run.textTools.declared ? { textCalls: traces } : {});
  const agentSpan = await openAgentSpan(ctx, invokeCtx, agent, run.subagent);
  const tasks = new OwnedTasks(
    settings.maxBackgroundTasks,
    run.told,
    agentSpan.context,
    ctx.clock,
    settings.maxToolResultBytes,
  );
  const settlement: ToolSettlement = {
    tools,
    onToolError: settings.onToolError,
    maxToolResultBytes: settings.maxToolResultBytes,
    maxParallelTools: settings.maxParallelTools,
    label,
    clock: ctx.clock,
    spans: ctx,
    agent,
    ctx: agentSpan.context,
    context: settings.context,
    approver: run.approver,
    tasks,
    delegation: run.delegation,
    unattended: run.subagent !== undefined,
  };

  /** Take in what telling the model of ended tasks reports: a background
   *  call's entry in `toolResults` holds its task's outcome. */
  const tell = async <R>(telling: AsyncGenerator<AgentStreamPart, R>): Promise<R> => {
    let step = await telling.next();
    while (!step.done) {
      await report?.(step.value);
      if (step.value.type === "task-finish") {
        const { state, toolCall, content } = step.value.task;
        toolResults.push({
          toolCallId: toolCall.id,
          name: toolCall.name,
          content,
          ...(state === "completed" ? {} : { error: true }),
        });
      }
      step = await telling.next();
    }
    return step.value;
  };

  /** Settle a set of calls, recording each result as it lands; returns the
   *  calls left waiting. */
  const settle = async (
    toolCalls: readonly ToolCall[],
    approvals: ReadonlyMap<string, ToolApproval>,
  ): Promise<ToolCall[]> => {
    const round = settleToolCalls(settlement, toolCalls, approvals, conversation);
    let step = await round.next();
    while (!step.done) {
      const part = step.value;
      await report?.(part);
      if (part.type === "tool-approval-decision") decisions.push(part.approvalDecision);
      if (part.type === "tool-result" && !tasks.isStart(part.toolResult)) {
        toolResults.push(settledRecord(part.toolResult));
      }
      step = await round.next();
    }
    return step.value;
  };

  /** Settle a reply's text calls in order; returns the call left waiting.
   *  `traces` is the step's record of them, marked as each one succeeds. */
  const settleText = async (
    textCalls: readonly TextCall[],
    approvals: ReadonlyMap<string, ToolApproval>,
    traces?: readonly TextCallTrace[],
  ): Promise<ToolCall | undefined> => {
    const round = settleTextCalls(settlement, textCalls, approvals, conversation);
    let step = await round.next();
    while (!step.done) {
      const part = step.value;
      await report?.(part);
      if (part.type === "tool-approval-decision") decisions.push(part.approvalDecision);
      if (part.type === "tool-result") {
        const record = part.toolResult;
        toolResults.push(settledRecord(record));
        const trace = traces?.find((entry) => entry.id === record.toolCallId);
        if (trace) trace.ok = !record.error && !record.denied;
      }
      step = await round.next();
    }
    return step.value;
  };

  const finished = async (
    text: string,
    finishReason: FinishReason,
    ending: Pick<AiAgentOutput, "limit" | "interrupt" | "approvalRequests"> = {},
    answer?: FinishedRun["answer"],
  ): Promise<FinishedRun> => {
    await agentSpan.settle("ok", { attributes: runAttributes() });
    const total = withTokenQuantity({ ...spent.total });
    // A run that reports is a subagent's, which never ends asking.
    await report?.({ type: "finish", usage: total, finishReason, ...(ending.limit ? { limit: ending.limit } : {}) });
    const output: AiAgentOutput = {
      text,
      usage: total,
      finishReason,
      ...ending,
      steps,
      toolResults,
      messages: conversation.appended,
      ...(decisions.length > 0 ? { approvalDecisions: decisions } : {}),
      ...(providerState === undefined ? {} : { providerState }),
    };
    return { output, calls, ...(answer ? { answer } : {}) };
  };

  /** Append a message to the conversation, and report it. */
  const append = async (message: Message): Promise<void> => {
    const part = await conversation.append(message);
    await report?.(part);
  };

  /** One model call, under its `chat` span and counted. */
  const ask = async (request: ModelInvokeInput, withholdToolCalls = false): Promise<CompletionResult> => {
    calls += 1;
    const chatSpan = await openChatSpan(ctx, agentSpan, agent, modelName);
    let result: CompletionResult;
    let turnUsage: Usage;
    try {
      result = await callModel(model, request, chatSpan.context, label, report, withholdToolCalls);
      // Converted before adding: a declared integer arrives as an int64, and
      // `0 + 1n` is a TypeError rather than a sum.
      turnUsage = tokenCounts(result.usage);
    } catch (err) {
      await settleFailure(chatSpan, err);
      throw err;
    }
    await chatSpan.settle("ok", { attributes: chatAttributes(turnUsage, result.finishReason) });
    if (result.providerState !== undefined) providerState = result.providerState;
    addUsage(usage, turnUsage);
    spent.add(turnUsage);
    await report?.(stepFinish(model, turnUsage, result.finishReason));
    return result;
  };

  /**
   * Finish on the reply to `request`, a call that may use no tool. One the run's
   * shape refuses goes back with its issues in another such call, which is not
   * counted against `maxSteps`.
   */
  const finishedWithoutTools = async (
    request: ModelInvokeInput,
    reply: CompletionResult,
    ending: Pick<AiAgentOutput, "limit">,
  ): Promise<FinishedRun> => {
    for (;;) {
      const verdict = run.answer?.judge(reply);
      if (!verdict || verdict.valid) {
        return finished(reply.text, reply.finishReason, ending, verdict && { value: verdict.value });
      }
      const correction: Message = { role: "user", content: verdict.correction };
      await append(correction);
      request = {
        ...request,
        messages: [...request.messages, { role: "assistant", content: reply.text ?? "" }, correction],
        ...(providerState === undefined ? {} : { providerState }),
      };
      reply = await askWithoutTools(request);
    }
  };

  /** One call that may use no tool, recorded as its reply's text alone. */
  const askWithoutTools = async (request: ModelInvokeInput): Promise<CompletionResult> => {
    invokeCtx?.cancellation.throwIfCancelled();
    const reply = await ask(request, true);
    steps.push({ text: reply.text ?? "", toolCalls: [], ...textCallsField([]) });
    await append({ role: "assistant", content: reply.text ?? "" });
    return reply;
  };

  const shaped = run.answer && { responseFormat: run.answer.responseFormat };

  /** The run ends asking: nothing more is called until its caller decides. */
  const interrupted = async (text: string, waiting: ToolCall[]): Promise<FinishedRun> => {
    await tell(tasks.tellAll(conversation));
    return finished(text, "tool-calls", { interrupt: APPROVAL_INTERRUPT, approvalRequests: waiting });
  };

  try {
    // Calls the conversation left pending are settled before any model call.
    if (pending.calls.length > 0) {
      const waiting = await settle(pending.calls, pending.approvals);
      if (waiting.length > 0) return await interrupted("", waiting);
    }
    // No text call runs while a call of its reply is pending.
    if (pending.textCalls.length > 0) {
      const waiting = await settleText(pending.textCalls, pending.approvals);
      if (waiting) return await interrupted("", [waiting]);
    }

    for (let step = 0; step < maxSteps; step++) {
      await tell(tasks.tellReady(conversation));
      invokeCtx?.cancellation.throwIfCancelled();
      const sent = conversation.forModel();
      const result = await ask({
        messages: toolDefs.length > 0 ? markedForCache(sent) : sent,
        options,
        // The enforced shape would keep a model from writing blocks.
        ...(run.textTools.applies ? {} : shaped),
        ...(toolDefs.length > 0 ? { tools: toolDefs } : {}),
        // Replayed verbatim so a provider that keeps its reasoning
        // server-side can pick the chain back up. This is what makes
        // reasoning survive a tool loop rather than restarting at every
        // turn; `ai` never looks inside it.
        ...(providerState === undefined ? {} : { providerState }),
      });
      last = result;

      const toolCalls = result.toolCalls ?? [];
      const text = result.text ?? "";
      const textCalls = run.textTools.callsOf(text);
      if (toolCalls.length === 0 && textCalls.length === 0) {
        // A step is one model call, the answering one included.
        steps.push({ text, toolCalls: [], ...textCallsField([]) });
        await append({ role: "assistant", content: text });
        if (await tell(tasks.tellAfterReply(conversation))) continue;
        const verdict = run.answer?.judge(result);
        if (!verdict || verdict.valid) {
          return await finished(result.text, result.finishReason, {}, verdict && { value: verdict.value });
        }
        const correction: Message = { role: "user", content: verdict.correction };
        await append(correction);
        // Without text tools the correction is an ordinary step: tools and all.
        if (!run.textTools.applies) continue;
        // Beside them only the report is wrong, so no work is reopened.
        const request: ModelInvokeInput = {
          messages: conversation.forModel(),
          options,
          ...(toolDefs.length > 0 ? { tools: toolDefs, toolChoice: "none" as const } : {}),
          ...shaped,
          ...(providerState === undefined ? {} : { providerState }),
        };
        return await finishedWithoutTools(request, await askWithoutTools(request), {});
      }

      const read: ToolCall[] = [];
      for (const call of toolCalls) {
        assertUniqueCallId(call, read, label);
        read.push(call);
      }
      const normalized = callsOfReply(read, result.finishReason);
      // Announced before any call of the reply runs.
      for (const { toolCall } of textCalls) await report?.({ type: "tool-call", toolCall, origin: "text" });
      await append({
        role: "assistant",
        content: text,
        ...(normalized.length > 0 ? { toolCalls: normalized } : {}),
        ...(textCalls.length > 0 ? { textCalls: textCalls.map((call) => call.toolCall) } : {}),
      });
      const traces = textCalls.map(textCallTrace);
      steps.push({ text, toolCalls: normalized, ...textCallsField(traces) });
      if (normalized.length > 0) {
        const waiting = await settle(normalized, new Map());
        if (waiting.length > 0) return await interrupted(text, waiting);
      }
      const waiting = await settleText(textCalls, new Map(), traces);
      if (waiting) return await interrupted(text, [waiting]);
    }

    if (onMaxSteps === "throw") {
      throw new InvokeError(
        "ERR_AGENT_MAX_STEPS",
        `${label}: did not converge within maxSteps=${maxSteps}.`,
      );
    }
    await tell(tasks.tellAll(conversation));
    if (onMaxSteps === "conclude") {
      // One call beyond the budget, which may not use a tool: the model is asked
      // to answer from what it has. A tool call it returns anyway is not run.
      const request = {
        ...conclusionRequest(conversation.forModel(), conclusionPrompt, options, toolDefs, providerState),
        ...shaped,
      };
      return await finishedWithoutTools(request, await askWithoutTools(request), { limit: MAX_STEPS_LIMIT });
    }
    // `onMaxSteps: "return"` — the last turn is handed back, marked by `limit`.
    return await finished(last?.text ?? "", last?.finishReason ?? "tool-calls", { limit: MAX_STEPS_LIMIT });
  } catch (err) {
    await tasks.abandon(err);
    await settleFailure(agentSpan, err, runAttributes());
    throw err;
  }
}

/** A settled call as the run's `toolResults` lists it. */
function settledRecord(record: ToolResultRecord): SettledToolCall {
  return {
    toolCallId: record.toolCallId,
    name: record.name,
    content: record.content,
    ...(record.error ? { error: true } : {}),
    ...(record.code === undefined ? {} : { code: record.code }),
    ...(record.denied ? { denied: true } : {}),
    ...(record.origin ? { origin: record.origin } : {}),
  };
}
