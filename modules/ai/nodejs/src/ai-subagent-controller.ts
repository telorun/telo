import type { InvokeContext, ResourceContext, ResourceInstance } from "@telorun/sdk";
import { InvokeError, resolveInvocableDispatcher, writePlainJson } from "@telorun/sdk";
import {
  assembleListed,
  checkApprovalNames,
  declaredToolNames,
  listedToolNames,
  listProviders,
  toToolContent,
  type AssembledTools,
  type ListedProvider,
} from "./agent-tools.js";
import { CANCEL_TASK } from "./background-tasks.js";
import type { MessageContent } from "./content.js";
import {
  RUN_SUBAGENT,
  type AiSubagentInstance,
  type StartScope,
  type SubagentSettings,
} from "./subagent-config.js";
import { AnswerCheck, answerShape, type AnswerShape } from "./structured-answer.js";
import { checkChildrenReachable } from "./subagent-tools.js";
import { checkTextTools, checkTextToolTags, textCallsOf, type TextCall } from "./text-calls.js";
import { argumentIssues } from "./tool-arguments.js";

/**
 * Ai.Subagent — a named subagent, held by the agents and subagents that list it.
 * It runs nothing itself: the agent whose model starts it reads its settings and
 * supplies the rest. What its author wrote as CEL, its guard and its own tools are
 * reached through it, so each is read in the module that declares it.
 */
interface AiSubagentResource extends SubagentSettings {
  metadata: { name: string; module?: string };
  /** The first message, as CEL over a {@link StartScope}. */
  prompt?: unknown;
  /** The resource asked before each start, and its input as CEL over the same. */
  guard?: { invoke: unknown; inputs?: unknown };
  /** What the calling model reads, as CEL over the answer, `result`. */
  result?: unknown;
}

class AiSubagent implements ResourceInstance, AiSubagentInstance {
  private readonly label: string;

  /** Its providers' tools, listed when it first starts and kept from then on. */
  private listed?: ListedProvider[];

  private readonly shape?: AnswerShape;

  constructor(
    private readonly resource: AiSubagentResource,
    private readonly ctx: ResourceContext,
  ) {
    this.label = `Ai.Subagent "${resource.metadata.name}"`;
    checkChildrenReachable(resource, this.label);
    checkApprovalNames(resource.toolProviders, this.label);
    checkTextToolTags(resource.textTools, this.label);
    const { structuredOutput } = resource;
    this.shape =
      structuredOutput && answerShape(structuredOutput.schema, ctx, this.label, "structuredOutput.schema");
  }

  subagentSettings(): SubagentSettings {
    return this.resource;
  }

  readArguments(given: Record<string, unknown>): { arguments: Record<string, unknown> } | { issues: string } {
    const { parameters } = this.resource;
    if (!parameters) return { arguments: given };
    try {
      // Read into a copy: the call is recorded as the model made it.
      const read = this.ctx.readPlainEncoded(structuredClone(given), parameters, { validated: false });
      return { arguments: read as Record<string, unknown> };
    } catch (error) {
      if (!(error instanceof InvokeError)) throw error;
      return { issues: argumentIssues(error) };
    }
  }

  async guard(scope: StartScope, invokeCtx: InvokeContext): Promise<void> {
    const { guard } = this.resource;
    if (!guard) return;
    const ask = resolveInvocableDispatcher(guard.invoke, this.ctx, () => `${this.label}: 'guard'`);
    await ask(this.ctx.expandValue(guard.inputs ?? {}, scope) as Record<string, unknown>, invokeCtx);
  }

  knownToolNames(): ReadonlySet<string> | undefined {
    return this.listed ? listedToolNames(this.listed) : declaredToolNames(this.resource.toolProviders);
  }

  async listTools(): Promise<ListedProvider[]> {
    this.listed ??= await listProviders(this.resource.toolProviders, this.label);
    return this.listed;
  }

  assembleTools(listed: readonly ListedProvider[]): AssembledTools {
    // Which of the agent's added tools it holds depends on who starts it, so a
    // tool of its own takes neither name.
    const tools = assembleListed(listed, this.label, this.ctx.log, [CANCEL_TASK, RUN_SUBAGENT]);
    checkTextTools(this.resource.textTools, tools, this.label);
    return tools;
  }

  firstMessage(scope: StartScope): string {
    const { prompt, parameters } = this.resource;
    if (prompt === undefined) return parameters ? writePlainJson(scope.arguments) : String(scope.arguments.prompt);
    const written: unknown = this.ctx.expandValue(prompt, scope);
    if (typeof written !== "string") throw new Error(`${this.label}: 'prompt' did not give a text.`);
    return written;
  }

  answerCheck(): AnswerCheck | undefined {
    return this.shape && new AnswerCheck(this.shape, this.resource.structuredOutput?.repairs, "");
  }

  mappedAnswer(answer: unknown): MessageContent | undefined {
    const { result } = this.resource;
    return result === undefined ? undefined : toToolContent(this.ctx.expandValue(result, { result: answer }));
  }

  textCallsOf(reply: string): TextCall[] {
    return textCallsOf(reply, this.resource.textTools, this.ctx);
  }

  snapshot(): Record<string, unknown> {
    const { description, maxSteps } = this.resource;
    return { description, ...(maxSteps === undefined ? {} : { maxSteps }) };
  }
}

export function register(): void {}

export async function create(resource: AiSubagentResource, ctx: ResourceContext): Promise<AiSubagent> {
  return new AiSubagent(resource, ctx);
}
