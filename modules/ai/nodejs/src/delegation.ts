import type { InvokeContext } from "@telorun/sdk";
import { isCancellationError, isSuspension } from "@telorun/sdk";
import { runAgentLoop, type AgentRunSettings } from "./agent-loop.js";
import { openToolSpan, settleFailure } from "./agent-spans.js";
import type { AssembledTools } from "./agent-tools.js";
import { ContentResolution, type ContentResolverConfig } from "./content-resolution.js";
import { Conversation } from "./conversation.js";
import {
  pastMaxPerRun,
  readRequest,
  runSubagentDefinition,
  subagentAnswer,
  subagentFailure,
  SUBAGENT_NOTE,
  type Offer,
  type SubagentRequest,
} from "./run-subagent-tool.js";
import { DEFAULT_CONCLUSION_PROMPT } from "./step-budget.js";
import {
  RUN_SUBAGENT,
  settingsOf,
  type AnyModel,
  type SubagentLimits,
  type SubagentsConfig,
  type SubagentTypes,
} from "./subagent-config.js";
import { grantOf, narrowTools, type Grant } from "./subagent-tools.js";
import type { ApprovalAsk } from "./tool-approval.js";
import { boundToolContent } from "./tool-result-bound.js";
import type { Message, SystemPrompt, ToolCall, ToolDefinition, ToolResultRecord, Usage } from "./types.js";

/** What a caller's run and every subagent beneath it count together. */
export interface RunTree {
  /** Every model call of the tree that answered. */
  usage: Usage;
  /** How many subagents were started, at every depth. */
  started: number;
  /** Failures inside a subagent that end the caller's run whatever `onToolError`
   *  says: those of the approver and of the content resolver. */
  terminal: Set<unknown>;
}

export function newRunTree(): RunTree {
  return {
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    started: 0,
    terminal: new Set(),
  };
}

/** What every subagent of one caller's run takes of the agent and of that run. */
export interface DelegationSource {
  settings: AgentRunSettings;
  config: SubagentsConfig;
  limits: SubagentLimits;
  tree: RunTree;
  /** The agent's whole tool set. */
  tools: AssembledTools;
  model: AnyModel;
  /** The caller's run's own options, which only the agent's model takes. */
  options: Record<string, unknown>;
  maxSteps: number;
  /** The messages the run was given; the system messages opening them are its prompt. */
  initial: readonly Message[];
  approver: ApprovalAsk | undefined;
  resolver: ContentResolverConfig | undefined;
  recordsTextCalls: boolean;
}

/**
 * The subagents one run may start: what its model is offered, and the settling of
 * its `run_subagent` calls. Starting one runs the agent's own loop again with
 * another conversation, tool set, model and depth.
 */
export class Delegation {
  readonly definition: ToolDefinition;

  private readonly offer: Offer;

  private constructor(
    private readonly source: DelegationSource,
    /** The depth of the run this belongs to; the caller's is at 0. */
    private readonly depth: number,
    /** The run's own tools, by the names its model sees. */
    held: readonly string[],
    /** The named subagents the run may start. */
    private readonly listing: SubagentTypes,
  ) {
    const { config, limits, settings, tools } = source;
    const caller = [...held, RUN_SUBAGENT];
    const nests = depth + 1 < limits.maxDepth;
    // The application's default is for the subagents the agent itself starts.
    const defaults = depth === 0 ? config.tools : undefined;
    const grant = (selections: Parameters<typeof grantOf>[1]): Grant =>
      grantOf(nests ? caller : held, { defaults, ...selections });
    this.offer = {
      caller,
      types: new Map(
        Object.entries(listing).map(([name, entry]) => {
          const { description, tools: own } = settingsOf(entry, `subagents.types.${name}`, settings.label);
          return [name, { description, grant: grant({ own, entry: entry.tools }) }];
        }),
      ),
      general: { grant: grant({}) },
      nests,
      cancelsTasks: tools.cancelsTasks,
    };
    this.definition = runSubagentDefinition(this.offer);
  }

  /** The subagents of a run its caller started. */
  static ofRun(source: DelegationSource): Delegation {
    return new Delegation(source, 0, [...source.tools.dispatch.keys()], source.config.types ?? {});
  }

  /** Answer one `run_subagent` call. A call that starts nothing is answered,
   *  never raised; a subagent that fails follows `onToolError`. */
  async settle(call: ToolCall, ctx: InvokeContext | undefined): Promise<ToolResultRecord> {
    const { settings, limits, tree } = this.source;
    const span = await openToolSpan(settings.ctx, ctx, settings.agent, { name: call.name, callId: call.id });
    const record = { toolCallId: call.id, name: call.name };
    const request = readRequest(call.arguments, this.offer);
    const refusal =
      "refusal" in request
        ? request.refusal
        : tree.started >= limits.maxPerRun
          ? pastMaxPerRun(tree.started)
          : undefined;
    if ("refusal" in request || refusal !== undefined) {
      await span.settle("rejected");
      return { ...record, content: `Error: ${refusal}`, error: true };
    }
    tree.started += 1;
    let answer: { opening: string; text: string };
    try {
      answer = await this.run(request, span.context);
    } catch (err) {
      await settleFailure(span, err);
      if (
        settings.onToolError === "throw" ||
        isCancellationError(err) ||
        isSuspension(err) ||
        tree.terminal.has(err)
      ) {
        throw err;
      }
      return { ...record, content: subagentFailure(err), error: true };
    }
    await span.settle("ok");
    const { opening, text } = answer;
    const limit = settings.maxToolResultBytes;
    return {
      ...record,
      // The opening is the agent's own and never cut.
      content: boundToolContent(
        opening + text,
        limit === undefined ? undefined : Math.max(limit, Buffer.byteLength(opening, "utf8")),
      ),
      output: opening + text,
    };
  }

  /** Run a subagent to its end, under `ctx`, the context of the call's span. */
  private async run(
    { prompt, type, names }: Extract<SubagentRequest, { prompt: string }>,
    ctx: InvokeContext,
  ): Promise<{ opening: string; text: string }> {
    const { source, listing } = this;
    const { settings, config, limits, tree, approver } = source;
    const depth = this.depth + 1;
    const own =
      type === undefined
        ? undefined
        : settingsOf(listing[type]!, `subagents.types.${type}`, settings.label);
    const model = own?.model ?? config.model;
    const system = own?.system ?? config.system;
    const maxSteps = own?.maxSteps === undefined ? (limits.maxSteps ?? source.maxSteps) : Number(own.maxSteps);

    const tools = narrowTools(source.tools, names);
    const delegation = names.has(RUN_SUBAGENT)
      ? new Delegation(source, depth, [...tools.dispatch.keys()], own ? (own.types ?? {}) : listing)
      : undefined;

    const resolution = new ContentResolution(
      source.resolver,
      settings.ctx,
      settings.label,
      settings.context,
      ctx,
    );
    const conversation = await Conversation.start(
      [...systemMessages(system, source.initial), { role: "user", content: prompt }],
      {
        messages: (messages) => this.terminal(resolution.messages(messages)),
        message: (message) => this.terminal(resolution.message(message)),
      },
    );
    const { output } = await runAgentLoop({
      settings,
      model: model ?? source.model,
      options: model ? {} : source.options,
      tools: withDelegation(tools, delegation),
      approver: approver && {
        ask: (call, tool, askCtx) => this.terminal(approver.ask(call, tool, askCtx)),
      },
      conversation,
      pending: { calls: [], textCalls: [], approvals: new Map() },
      told: new Set(),
      budget: { maxSteps, onMaxSteps: "conclude", conclusionPrompt: DEFAULT_CONCLUSION_PROMPT },
      recordsTextCalls: source.recordsTextCalls,
      tree,
      delegation,
      subagent: { name: type ?? settings.agent.name, depth },
      invokeCtx: ctx,
    });
    return subagentAnswer(output, output.limit === undefined ? undefined : maxSteps);
  }

  /** `work`, whose failure ends the caller's run. */
  private async terminal<T>(work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch (err) {
      this.source.tree.terminal.add(err);
      throw err;
    }
  }
}

/** A run's tools with the one that starts subagents, when it is offered it. */
export function withDelegation(tools: AssembledTools, delegation: Delegation | undefined): AssembledTools {
  return delegation ? { ...tools, toolDefs: [...tools.toolDefs, delegation.definition] } : tools;
}

/** The system messages a subagent's conversation opens with: `system`, else those
 *  opening the caller's, closed by the fixed note. */
function systemMessages(system: SystemPrompt | undefined, initial: readonly Message[]): Message[] {
  const end = initial.findIndex((message) => message.role !== "system");
  const inherited = end === -1 ? initial : initial.slice(0, end);
  const messages: readonly Message[] = system === undefined ? inherited : [{ role: "system", content: system }];
  const last = messages.at(-1);
  if (!last) return [{ role: "system", content: SUBAGENT_NOTE }];
  // The parts of a prompt are read one after the other, so the line break is the
  // note's own there.
  const content =
    typeof last.content === "string"
      ? `${last.content}\n${SUBAGENT_NOTE}`
      : [...last.content, { type: "text" as const, text: `\n${SUBAGENT_NOTE}` }];
  return [...messages.slice(0, -1), { ...last, content }];
}
