import type { InvokeContext } from "@telorun/sdk";
import { isCancellationError, isSuspension, toPlainJson, writePlainJson } from "@telorun/sdk";
import { runAgentLoop, type AgentRunSettings } from "./agent-loop.js";
import { openToolSpan, settleFailure } from "./agent-spans.js";
import { failureCode, toolFailureRecord, type AssembledTools, type ListedProvider } from "./agent-tools.js";
import type { Report } from "./background-tasks.js";
import { ContentResolution, type ContentResolverConfig } from "./content-resolution.js";
import type { MessageContent } from "./content.js";
import { Conversation } from "./conversation.js";
import {
  answerShapeAsk,
  pastMaxPerRun,
  readRequest,
  runSubagentDefinition,
  subagentAnswer,
  subagentFailure,
  SUBAGENT_NOTE,
  typedSubagentDefinition,
  type Offer,
  type SubagentAnswer,
} from "./run-subagent-tool.js";
import { DEFAULT_CONCLUSION_PROMPT } from "./step-budget.js";
import {
  ownsTools,
  RUN_SUBAGENT,
  SUBAGENT_TYPES,
  subagentOf,
  type AiSubagentInstance,
  type AnyModel,
  type StartScope,
  type SubagentEntry,
  type SubagentLimits,
  type SubagentsConfig,
  type SubagentSettings,
  type SubagentTypes,
} from "./subagent-config.js";
import {
  checkSelections,
  checkTypedNames,
  grantOf,
  inheritedCollision,
  joinTools,
  narrowTools,
  ownGrant,
  type AgentEntry,
  type Grant,
  type KnownNames,
} from "./subagent-tools.js";
import type { RunTextTools } from "./text-calls.js";
import { SubagentReport } from "./subagent-report.js";
import type { ApprovalAsk } from "./tool-approval.js";
import { boundToolContent } from "./tool-result-bound.js";
import type { Message, RunnableToolCall, SystemPrompt, ToolDefinition, ToolResultRecord } from "./types.js";
import { RunUsage } from "./usage.js";

/** What a caller's run and every subagent beneath it count together. */
export interface RunTree {
  /** How many subagents were started, at every depth. */
  started: number;
  /** Failures beneath the run that end it whatever `onToolError` says: those of the
   *  approver and of the content resolver, and a subagent's wrong wiring. */
  terminal: Set<unknown>;
}

export function newRunTree(): RunTree {
  return { started: 0, terminal: new Set() };
}

/** What every subagent of one caller's run takes of the agent and of that run. */
export interface DelegationSource {
  settings: AgentRunSettings;
  config: SubagentsConfig;
  limits: SubagentLimits;
  tree: RunTree;
  model: AnyModel;
  /** The caller's run's own options, which only the agent's model takes. */
  options: Record<string, unknown>;
  maxSteps: number;
  /** The messages the run was given; the system messages opening them are its prompt. */
  initial: readonly Message[];
  approver: ApprovalAsk | undefined;
  resolver: ContentResolverConfig | undefined;
  /** Whether the runs are reported part by part, as in an agent's stream. */
  reported: boolean;
}

/** The run a delegation belongs to. */
interface Starter {
  /** The caller's run is at 0. */
  depth: number;
  spent: RunUsage;
  /** The id a reported subagent's run goes by; absent on the caller's. */
  id?: string;
}

/** What a run hands down to the subagents it starts. */
interface Held {
  /** The run's own tools, by the names its model sees. */
  tools: AssembledTools;
  /** The names a selection beneath the run may use. */
  known: KnownNames;
  textTools: RunTextTools;
  /** The agent's entry the run stands beneath; absent on the caller's own run and on
   *  a general subagent's, which starts what the agent lists. */
  beneath?: AgentEntry;
  /** The named subagents the run may start, and where they are listed. */
  listing: SubagentTypes;
  path: string;
}

/** One named subagent the run may start. */
interface Listed {
  name: string;
  path: string;
  entry: SubagentEntry;
  subagent: AiSubagentInstance;
  settings: SubagentSettings;
}

/** A start a call asks for. */
interface Start {
  /** Absent for a general subagent. */
  listed: Listed | undefined;
  /** Which of the caller's tools it is given, where the call says. */
  names: ReadonlySet<string> | undefined;
  /** What the listed subagent's `prompt` and `guard` read; a general one is sent
   *  its `prompt` as it is. */
  scope: StartScope;
}

/** What a started subagent is made of. */
interface Prepared {
  prompt: string;
  held: Held;
  delegates: boolean;
}

const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * The subagents one run may start: what its model is offered, and the settling of
 * the calls that start one. Starting one runs the agent's own loop again with
 * another conversation, tool set, model and depth.
 */
export class Delegation {
  /** `run_subagent`, then a tool per named subagent with `parameters`. */
  readonly definitions: ToolDefinition[];

  private readonly offer: Offer;

  private readonly listed: Map<string, Listed>;

  private constructor(
    private readonly source: DelegationSource,
    private readonly starter: Starter,
    private readonly held: Held,
  ) {
    const { limits, settings, config } = source;
    this.listed = new Map(
      Object.entries(held.listing).map(([name, entry]) => {
        const path = `${held.path}.${name}`;
        const subagent = subagentOf(entry, path, settings.label);
        return [name, { name, path, entry, subagent, settings: subagent.subagentSettings() }];
      }),
    );
    const startable = (listed: Listed) => ({
      description: listed.settings.description,
      grant: this.grant(listed, ownsTools(listed.settings) ? listed.subagent.knownToolNames() : NO_NAMES),
    });
    const named = [...this.listed.values()];
    this.offer = {
      caller: [...held.tools.dispatch.keys(), RUN_SUBAGENT],
      types: new Map(
        named.filter(({ settings: own }) => !own.parameters).map((listed) => [listed.name, startable(listed)]),
      ),
      general: { grant: this.grant(undefined, NO_NAMES) },
      nests: starter.depth + 1 < limits.maxDepth,
      cancelsTasks: held.tools.cancelsTasks,
    };
    this.definitions = [
      runSubagentDefinition(this.offer),
      ...named.flatMap((listed) => {
        const { parameters } = listed.settings;
        return parameters
          ? [typedSubagentDefinition(listed.name, startable(listed), parameters, this.offer.caller)]
          : [];
      }),
    ];
  }

  /** The subagents of a run its caller started, with the agent's whole tool set. */
  static ofRun(
    source: DelegationSource,
    spent: RunUsage,
    tools: AssembledTools,
    textTools: RunTextTools,
  ): Delegation {
    return new Delegation(source, { depth: 0, spent }, {
      tools,
      known: [...tools.dispatch.keys()],
      textTools,
      listing: source.config.types ?? {},
      path: SUBAGENT_TYPES,
    });
  }

  /** Whether the runs it starts are reported. */
  get reported(): boolean {
    return this.source.reported;
  }

  /** Whether a call to `name` starts a subagent. */
  starts(name: string): boolean {
    return name === RUN_SUBAGENT || this.listed.get(name)?.settings.parameters !== undefined;
  }

  /** What a subagent of this run is given; `owned` names its own tools, once listed. */
  private grant(listed: Listed | undefined, owned: ReadonlySet<string> | undefined): Grant {
    const { config, limits } = this.source;
    const names = [...this.held.tools.dispatch.keys()];
    return grantOf(
      this.starter.depth + 1 < limits.maxDepth ? [...names, RUN_SUBAGENT] : names,
      {
        // The application's default is for the subagents the agent itself starts.
        defaults: this.starter.depth === 0 ? config.tools : undefined,
        own: listed?.settings.tools,
        entry: listed?.entry.tools,
      },
      owned,
    );
  }

  /** Answer one call that starts a subagent. A call that asks for no possible start
   *  is answered, never raised; a guard that refuses, and a subagent that fails,
   *  follow `onToolError`. `report` takes the parts of the subagent's run. */
  async settle(call: RunnableToolCall, ctx: InvokeContext | undefined, report: Report): Promise<ToolResultRecord> {
    const { settings, limits, tree } = this.source;
    const span = await openToolSpan(settings.ctx, ctx, settings.agent, { name: call.name, callId: call.id });
    const record = { toolCallId: call.id, name: call.name };
    const limit = settings.maxToolResultBytes;
    const refused = async (refusal: string): Promise<ToolResultRecord> => {
      await span.settle("rejected");
      return { ...record, content: `Error: ${refusal}`, error: true };
    };
    /** `failure`'s record, unless it ends the run. */
    const failed = async (failure: unknown, tell: () => ToolResultRecord): Promise<ToolResultRecord> => {
      await settleFailure(span, failure);
      if (
        settings.onToolError === "throw" ||
        isCancellationError(failure) ||
        isSuspension(failure) ||
        tree.terminal.has(failure)
      ) {
        throw failure;
      }
      return tell();
    };

    const start = this.read(call);
    if ("refusal" in start) return refused(start.refusal);
    const { listed } = start;
    if (tree.started >= limits.maxPerRun) return refused(pastMaxPerRun(limits.maxPerRun));
    try {
      await listed?.subagent.guard(start.scope, span.context);
    } catch (err) {
      return failed(err, () => toolFailureRecord(call, err, limit));
    }
    // Guards of one reply's calls run side by side, so the limit is read again as
    // the start is counted.
    if (tree.started >= limits.maxPerRun) return refused(pastMaxPerRun(limits.maxPerRun));
    tree.started += 1;

    let prepared: Prepared;
    try {
      prepared = await this.prepare(start);
    } catch (err) {
      return failed(err, () => toolFailureRecord(call, err, limit));
    }
    let answer: SubagentAnswer | undefined;
    let mapped: MessageContent | undefined;
    try {
      answer = await this.reporting(call, listed, report, (tell) => this.run(listed, prepared, span.context, tell));
      mapped =
        answer.text === ""
          ? undefined
          : listed?.subagent.mappedAnswer(answer.typed ? answer.typed.value : answer.text);
    } catch (err) {
      const content = subagentFailure(err, answer !== undefined);
      return failed(err, () => ({ ...record, content, error: true, ...failureCode(err) }));
    }
    await span.settle("ok");
    const { opening, text, typed } = answer;
    return {
      ...record,
      // The opening is the agent's own and never cut.
      content: boundToolContent(
        opened(opening, mapped ?? text),
        limit === undefined ? undefined : Math.max(limit, Buffer.byteLength(opening, "utf8")),
      ),
      // A typed answer is read as a value, which no opening belongs to.
      output: typed ? toPlainJson(typed.value) : opening + text,
    };
  }

  /** What a call asks for, or why it starts nothing. */
  private read(call: RunnableToolCall): Start | { refusal: string } {
    const { context } = this.source.settings;
    if (call.name !== RUN_SUBAGENT) {
      const listed = this.listed.get(call.name)!;
      const read = listed.subagent.readArguments(call.arguments);
      return "issues" in read
        ? { refusal: `the arguments of '${call.name}' are not valid: ${read.issues}.` }
        : { listed, names: undefined, scope: { arguments: read.arguments, context } };
    }
    const request = readRequest(call.arguments, this.offer);
    if ("refusal" in request) return request;
    return {
      listed: request.type === undefined ? undefined : this.listed.get(request.type)!,
      names: request.names,
      scope: { arguments: { prompt: request.prompt }, context },
    };
  }

  /** List a counted subagent's own tools, settle what it holds and write its first
   *  message. A wrong name or a collision is the manifest's fault and ends the run. */
  private async prepare({ listed, names, scope }: Start): Promise<Prepared> {
    const { held } = this;
    const brings = listed && ownsTools(listed.settings) ? await listed.subagent.listTools() : [];
    const { tools, ownNames, delegates, beneath } = this.wiring(() => this.holding(listed, brings, names));
    return {
      prompt: listed ? listed.subagent.firstMessage(scope) : String(scope.arguments.prompt),
      delegates,
      held: {
        tools,
        // A tool its entry takes away stays a name its children may write.
        known: [...new Set([...held.known, ...ownNames])],
        textTools: textToolsOf(listed) ?? held.textTools,
        beneath,
        // A general subagent starts what its starter does.
        ...(listed
          ? { listing: listed.settings.types ?? {}, path: `${listed.path}.subagent.types` }
          : { listing: held.listing, path: held.path }),
      },
    };
  }

  /** The tools a subagent runs with, the names of its own before its entry selects
   *  among them, the agent's entry it stands beneath, and whether it may start
   *  subagents. */
  private holding(
    listed: Listed | undefined,
    brings: readonly ListedProvider[],
    names: ReadonlySet<string> | undefined,
  ): { tools: AssembledTools; ownNames: string[]; delegates: boolean; beneath: AgentEntry | undefined } {
    const { source, held } = this;
    const { depth } = this.starter;
    const { label } = source.settings;
    const own = listed && listed.subagent.assembleTools(brings);
    const ownNames = own ? [...own.dispatch.keys()] : [];
    if (listed) {
      const defaults = depth === 0 ? source.config.tools : undefined;
      checkSelections(listed.entry, listed.settings, listed.path, held.known, ownNames, defaults, label);
    }
    const grant = this.grant(listed, new Set(ownNames));
    const given = names === undefined ? grant.names : grant.names.filter((name) => names.has(name));
    const inherited = narrowTools(held.tools, new Set(given));
    const kept = own && ownGrant(own, grant, listed!.entry.tools, (twice) => inheritedCollision(listed!.name, twice, held.beneath, label));
    const tools = own && kept ? joinTools(inherited, narrowTools(own, kept)) : inherited;
    const delegates = given.includes(RUN_SUBAGENT);
    const beneath = held.beneath
      ? { path: held.beneath.path, takes: new Set(given.filter((name) => held.beneath!.takes.has(name))) }
      : listed && { path: listed.path, takes: new Set(tools.dispatch.keys()) };
    if (delegates && listed) {
      checkTypedNames(listed.settings.types, `${listed.path}.subagent.types`, tools, beneath, label);
    }
    return { tools, ownNames, delegates, beneath };
  }

  /** `run` between the report of its start and that of its end, where runs are
   *  reported. */
  private async reporting<T>(
    call: RunnableToolCall,
    listed: Listed | undefined,
    report: Report,
    run: (tell: SubagentReport | undefined) => Promise<T>,
  ): Promise<T> {
    const { source, starter } = this;
    if (!source.reported) return run(undefined);
    const tell = new SubagentReport(report, {
      name: listed?.name ?? source.settings.agent.name,
      toolCallId: call.id,
      parentId: starter.id,
    });
    await tell.start();
    let ended: T;
    try {
      ended = await run(tell);
    } catch (err) {
      await tell.failed(err);
      throw err;
    }
    await tell.completed();
    return ended;
  }

  /** Run a subagent to its end, under `ctx`, the context of the call's span. */
  private async run(
    listed: Listed | undefined,
    { prompt, held, delegates }: Prepared,
    ctx: InvokeContext,
    tell: SubagentReport | undefined,
  ): Promise<SubagentAnswer> {
    const { source } = this;
    const { settings, config, limits, approver } = source;
    const depth = this.starter.depth + 1;
    const own = listed?.settings;
    const model = own?.model ?? config.model;
    const system = own?.system ?? config.system;
    const maxSteps = own?.maxSteps === undefined ? (limits.maxSteps ?? source.maxSteps) : Number(own.maxSteps);

    const spent = new RunUsage(this.starter.spent);
    const delegation = delegates ? new Delegation(source, { depth, spent, id: tell?.id }, held) : undefined;
    const check = listed?.subagent.answerCheck();
    // Beside text tools the working calls carry no shape, so the prompt asks for it.
    const asked =
      check && held.textTools.applies ? answerShapeAsk(check.responseFormat.schema) : undefined;
    const resolution = new ContentResolution(
      source.resolver,
      settings.ctx,
      settings.label,
      settings.context,
      ctx,
    );
    const conversation = await Conversation.start(
      [...systemMessages(system, source.initial, asked), { role: "user", content: prompt }],
      {
        messages: (messages) => this.terminal(resolution.messages(messages)),
        message: (message) => this.terminal(resolution.message(message)),
      },
    );
    const { output, answer } = await runAgentLoop({
      settings,
      model: model ?? source.model,
      options: model ? {} : source.options,
      tools: withDelegation(held.tools, delegation),
      textTools: held.textTools,
      approver: approver && {
        ask: (call, tool, askCtx) => this.terminal(approver.ask(call, tool, askCtx)),
      },
      conversation,
      pending: { calls: [], textCalls: [], approvals: new Map() },
      told: new Set(),
      budget: { maxSteps, onMaxSteps: "conclude", conclusionPrompt: DEFAULT_CONCLUSION_PROMPT },
      spent,
      delegation,
      answer: check,
      subagent: { name: listed?.name ?? settings.agent.name, depth },
      report: tell && ((part) => tell.part(part)),
      invokeCtx: ctx,
    });
    const reached = output.limit === undefined ? undefined : maxSteps;
    if (!answer) return subagentAnswer(output, reached);
    const text = writePlainJson(answer.value);
    return { ...subagentAnswer({ text, finishReason: output.finishReason }, reached), typed: answer };
  }

  /** `work` over the manifest's own wiring, whose failure ends the caller's run. */
  private wiring<T>(work: () => T): T {
    try {
      return work();
    } catch (err) {
      this.source.tree.terminal.add(err);
      throw err;
    }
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
  return delegation ? { ...tools, toolDefs: [...tools.toolDefs, ...delegation.definitions] } : tools;
}

/** The text tools a subagent brings: its own, none for one with tools of its own
 *  and no `textTools`, since a mapping is written for the tools it drives. Absent
 *  for one that uses its starter's. */
function textToolsOf(listed: Listed | undefined): RunTextTools | undefined {
  if (!listed) return undefined;
  const { toolProviders, textTools } = listed.settings;
  if (toolProviders === undefined && textTools === undefined) return undefined;
  return {
    callsOf: (reply) => listed.subagent.textCallsOf(reply),
    declared: textTools !== undefined,
    applies: (textTools ?? []).length > 0,
  };
}

/** `content` after the sentences that open an incomplete answer. */
function opened(opening: string, content: MessageContent): MessageContent {
  if (opening === "") return content;
  return typeof content === "string" ? opening + content : [{ type: "text", text: opening }, ...content];
}

/** The system messages a subagent's conversation opens with: `system`, else those
 *  opening the caller's, closed by the fixed note and by `asked`, when the answer's
 *  shape is asked for in words. */
function systemMessages(
  system: SystemPrompt | undefined,
  initial: readonly Message[],
  asked: string | undefined,
): Message[] {
  const end = initial.findIndex((message) => message.role !== "system");
  const inherited = end === -1 ? initial : initial.slice(0, end);
  const messages: readonly Message[] = system === undefined ? inherited : [{ role: "system", content: system }];
  const note = asked === undefined ? SUBAGENT_NOTE : `${SUBAGENT_NOTE}\n${asked}`;
  const last = messages.at(-1);
  if (!last) return [{ role: "system", content: note }];
  // The parts of a prompt are read one after the other, so the line break is the
  // note's own there.
  const content =
    typeof last.content === "string"
      ? `${last.content}\n${note}`
      : [...last.content, { type: "text" as const, text: `\n${note}` }];
  return [...messages.slice(0, -1), { ...last, content }];
}
