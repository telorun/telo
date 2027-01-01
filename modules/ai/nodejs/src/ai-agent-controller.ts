import { acceptedByModel } from "./accepted-content.js";
import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { runAgentLoop, type AgentRunSettings, type AiAgentOutput, type FinishedRun } from "./agent-loop.js";
import { logCompletion } from "./completion-log.js";
import {
  assembleTools,
  buildInitialMessages,
  checkApprovalNames,
  mergeAgentOptions,
  type AssembledTools,
  type ToolProviderEntry,
} from "./agent-tools.js";
import { backgroundTaskLimit } from "./background-tasks.js";
import { ContentResolution, type ContentResolverConfig } from "./content-resolution.js";
import { Conversation, pendingWork } from "./conversation.js";
import { Delegation, newRunTree, withDelegation } from "./delegation.js";
import { stepBudget, type StepBudget, type StepBudgetConfig } from "./step-budget.js";
import { subagentLimits, type SubagentLimits, type SubagentsConfig } from "./subagent-config.js";
import { SubagentContexts } from "./subagent-context.js";
import { checkSubagentTools } from "./subagent-tools.js";
import { Approver, type ApproverConfig } from "./tool-approval.js";
import { checkTextTools, checkTextToolTags, textCallsOf, type RunTextTools, type TextToolEntry } from "./text-calls.js";
import { toldTasks } from "./task-notification.js";
import { parallelToolLimit } from "./tool-concurrency.js";
import { RunUsage } from "./usage.js";
import { toolResultByteLimit } from "./tool-result-bound.js";
import type { AiModelInstance, Message, SystemPrompt, ToolApproval } from "./types.js";

/**
 * Ai.Agent — the tool-use loop. Calls the model with the merged tool set; while the
 * model requests tools, dispatches each to its provider, replays the results, and loops
 * until the model finishes (no tool calls) or `maxSteps` is reached — where
 * `onMaxSteps` decides between failing, returning the last turn and one concluding
 * call. Buffered only.
 *
 * A call that needs a decision is settled before it runs: by the caller's
 * `approvals`, by the agent's `approver`, or by ending the run with
 * `interrupt: approval` — to be continued from the returned `messages`.
 *
 * A call the model asks to run in the background is a task the run owns: its end
 * is told to the model before the next call, a run that ends normally waits for
 * its tasks, and one that ends any other way cancels them.
 *
 * With `subagents` the model may hand a part of its task to a run of this same
 * agent, which answers it as a tool does.
 *
 * The loop is `agent-loop.ts` (not the provider's) so it is provider-agnostic and observable —
 * every model call lands in `steps` and every settled tool call in `toolResults`. Tool assembly and dispatch
 * are shared with Ai.AgentStream via `agent-tools.ts`, the settling of a turn's
 * calls via `tool-approval.ts`, the record of the run via `conversation.ts` and its
 * subagents via `delegation.ts`.
 */
interface AiAgentResource extends StepBudgetConfig {
  metadata: { name: string; module?: string };
  model: AiModelInstance;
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

interface AiAgentInputs {
  prompt?: string;
  messages?: Message[];
  system?: SystemPrompt;
  options?: Record<string, unknown>;
  context?: Record<string, unknown>;
  /** The caller's decisions on the calls `messages` leaves pending. */
  approvals?: ToolApproval[];
  /** Opaque state a previous run returned, handed to the first model call. */
  providerState?: unknown;
}

class AiAgent implements ResourceInstance<AiAgentInputs, AiAgentOutput> {
  /** Tool set assembled lazily on first invoke and cached (list_changed refresh deferred). */
  private assembled?: AssembledTools;

  private readonly maxToolResultBytes: number | undefined;

  private readonly maxParallelTools: number;

  private readonly maxBackgroundTasks: number;

  private readonly budget: StepBudget;

  private readonly subagentLimits: SubagentLimits | undefined;

  private readonly subagentContexts: SubagentContexts | undefined;

  constructor(
    private readonly resource: AiAgentResource,
    private readonly ctx: ResourceContext,
  ) {
    const label = `Ai.Agent "${resource.metadata.name}"`;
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

  async invoke(inputs: AiAgentInputs = {}, ctx?: InvokeContext): Promise<AiAgentOutput> {
    const { resource } = this;
    const { name } = resource.metadata;
    const label = `Ai.Agent "${name}"`;

    // Resolved for every run, gated call or not, before anything is settled or called.
    const approver = resource.approver && new Approver(resource.approver, this.ctx, label);

    const initial = buildInitialMessages(inputs, resource, label);
    const context = inputs.context ?? {};
    this.subagentContexts?.check(context);
    const settings: AgentRunSettings = {
      ctx: this.ctx,
      label,
      agent: { kind: "Ai.Agent", name },
      onToolError: resource.onToolError ?? "feedback",
      maxToolResultBytes: this.maxToolResultBytes,
      maxParallelTools: this.maxParallelTools,
      maxBackgroundTasks: this.maxBackgroundTasks,
      context,
    };
    const textTools: RunTextTools = {
      callsOf: (reply) => textCallsOf(reply, resource.textTools, this.ctx),
      declared: resource.textTools !== undefined,
      applies: (resource.textTools ?? []).length > 0,
    };
    const pending = pendingWork(initial, inputs, label, textTools.callsOf);
    const options = mergeAgentOptions(resource, inputs);

    const tools = await this.tools();
    // Referenced content is resolved before the first model call; a part a tool
    // returns is resolved when its message is appended.
    const conversation = await Conversation.start(
      initial,
      new ContentResolution(resource.resolver, this.ctx, label, context, ctx),
    );
    const { model } = resource;
    const spent = new RunUsage();
    const delegation =
      resource.subagents &&
      Delegation.ofRun(
        {
          settings,
          config: resource.subagents,
          limits: this.subagentLimits!,
          tree: newRunTree(),
          model,
          options,
          maxSteps: this.budget.maxSteps,
          initial,
          approver,
          resolver: resource.resolver,
          reported: false,
        },
        spent,
        tools,
        textTools,
      );
    const finished = await runAgentLoop({
      settings,
      model,
      options,
      tools: withDelegation(tools, delegation),
      textTools,
      approver,
      conversation,
      pending,
      told: toldTasks(initial),
      budget: this.budget,
      providerState: inputs.providerState,
      spent,
      delegation,
      invokeCtx: ctx,
    });
    this.report(finished);
    return finished.output;
  }

  /** The run's record. Its usage is the aggregate across every turn and every
   *  subagent, which is what the run actually cost — a per-turn figure would
   *  understate an agent that looped eight times. */
  private report({ output, calls }: FinishedRun): void {
    const { usage, finishReason, limit, interrupt } = output;
    const { maxSteps, onMaxSteps } = this.budget;
    if (interrupt) {
      logCompletion(this.ctx.log, "Agent run interrupted for tool approval", usage, finishReason, {
        "ai.agent.steps": calls,
      });
    } else if (!limit) {
      logCompletion(this.ctx.log, "Agent run finished", usage, finishReason, { "ai.agent.steps": calls });
    } else if (onMaxSteps === "conclude") {
      logCompletion(this.ctx.log, "Agent run concluded at maxSteps", usage, finishReason, {
        "ai.agent.steps": calls,
        "ai.agent.max_steps": maxSteps,
      });
    } else {
      // `warn`, because the answer is a truncation.
      this.ctx.log.warn("Agent stopped at maxSteps without converging; returning the last turn", {
        "ai.agent.max_steps": maxSteps,
        "gen_ai.usage.input_tokens": usage.promptTokens,
        "gen_ai.usage.output_tokens": usage.completionTokens,
      });
    }
  }

  /** Assemble the tool set lazily on first invoke and cache it (list_changed refresh
   *  deferred). Delegates to the shared unit so both agents assemble identically. */
  private async tools(): Promise<AssembledTools> {
    if (!this.assembled) {
      const label = `Ai.Agent "${this.resource.metadata.name}"`;
      const { toolProviders, textTools, subagents } = this.resource;
      const assembled = await assembleTools(toolProviders, label, this.ctx.log, subagents !== undefined);
      checkTextTools(textTools, assembled, label);
      checkSubagentTools(subagents, assembled, label);
      this.assembled = assembled;
    }
    return this.assembled;
  }

  snapshot(): Record<string, unknown> {
    return { accepts: acceptedByModel(this.resource.model) };
  }
}

export function register(): void {}

export async function create(
  resource: AiAgentResource,
  ctx: ResourceContext,
): Promise<AiAgent> {
  return new AiAgent(resource, ctx);
}

