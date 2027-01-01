import { resolveConversationStore } from "@telorun/ai-conversation";
import {
  InvokeError,
  durationNanos,
  integerInput,
  isCelDuration,
  toPlainJson,
  type ResourceContext,
  type ResourceInstance,
} from "@telorun/sdk";
import { inputInvalid, refusedUnder } from "./chat-refusals.js";
import { conversationSpec, type ConversationSpec } from "./conversation-spec.js";
import { ConversationTitler } from "./conversation-titles.js";
import { messageContextSchema, refuseUnwritable } from "./message-context.js";
import { OperationCall } from "./operation-call.js";

/** The schema's `default:` values, which never reach a controller; the module's
 *  unit test holds these to the manifest. */
export const DEFAULT_ATTACHMENT_BOUNDS = { maxBytes: 10485760, maxPerMessage: 4 } as const;

/** How long an upload no message has sent is kept when `pendingRetention` is
 *  omitted; a duration has no schema `default:`, since the kernel would not decode it. */
export const DEFAULT_PENDING_RETENTION_MS = 24 * 60 * 60 * 1000;

/** The schema's `default:` of `tasks.maxUnattendedTurns`, and how long a background
 *  task may run when `tasks.timeout` is omitted. */
export const DEFAULT_TASK_LIMITS: TaskLimits = { maxUnattendedTurns: 10, timeoutMs: 60 * 60 * 1000 };

const NANOS_PER_MILLISECOND = 1_000_000n;

interface ConversationResource {
  kind: string;
  metadata: { name: string; module?: string };
  agent?: unknown;
  inputs?: unknown;
  showSubagentWork?: unknown;
  store?: unknown;
  messageContextType?: unknown;
  attachments?: { maxBytes?: unknown; maxPerMessage?: unknown; pendingRetention?: unknown };
  titles?: { model?: unknown };
  tasks?: { maxUnattendedTurns?: unknown; timeout?: unknown };
}

/** What bounds the background tasks of the endpoint's agent. */
export interface TaskLimits {
  /** How many turns the server may start in a row; `0` starts none. */
  maxUnattendedTurns: number;
  /** How long one task may run, in milliseconds. */
  timeoutMs: number;
}

/** What the endpoint's own operations read beside the spec it provides. */
export interface ChatEndpoint {
  provide(): Promise<ConversationSpec>;
  /** A context a client sent as plain JSON, held to the declared type and holding
   *  the values it names; refused when the conversation declares none. */
  readMessageContext(context: unknown): unknown;
  /** How long an upload no message has sent is kept, in milliseconds. */
  pendingRetentionMs(): number;
  taskLimits(): TaskLimits;
  /** Whether what subagents do reaches a client and the store. */
  showsSubagentWork(): boolean;
  /** `inputs` evaluated for one turn: what the agent is passed beside the messages. */
  agentInputs(scope: { conversation: { id: string }; messages: ReadonlyArray<Record<string, any>> }): Record<string, unknown>;
  /** What writes an untitled conversation's title; none when `titles` is omitted. */
  titler?(): ConversationTitler | undefined;
}

export const isChatEndpoint = (candidate: unknown): candidate is ChatEndpoint =>
  typeof (candidate as ChatEndpoint | null)?.provide === "function" &&
  typeof (candidate as ChatEndpoint | null)?.readMessageContext === "function" &&
  typeof (candidate as ChatEndpoint | null)?.pendingRetentionMs === "function" &&
  typeof (candidate as ChatEndpoint | null)?.taskLimits === "function" &&
  typeof (candidate as ChatEndpoint | null)?.showsSubagentWork === "function" &&
  typeof (candidate as ChatEndpoint | null)?.agentInputs === "function";

/** The controller twin of the `AI_CHAT_PENDING_RETENTION_NOT_POSITIVE` rule. */
function pendingRetentionOf(written: unknown, label: string): number {
  if (written === undefined || written === null) return DEFAULT_PENDING_RETENTION_MS;
  if (!isCelDuration(written)) {
    throw new InvokeError("ERR_INVALID_VALUE", `${label}: 'attachments.pendingRetention' must be a duration.`);
  }
  const nanos = durationNanos(written);
  if (nanos <= 0n) {
    throw new InvokeError(
      "ERR_AI_CHAT_PENDING_RETENTION_NOT_POSITIVE",
      `${label} sets 'attachments.pendingRetention' to zero or less, so every upload would expire before a message could send it.`,
    );
  }
  return Number(nanos / NANOS_PER_MILLISECOND);
}

/** The bounds are the schema's; only an omitted one is filled here. */
function taskLimitsOf(written: ConversationResource["tasks"], label: string): TaskLimits {
  const { maxUnattendedTurns, timeout } = written ?? {};
  const turns = maxUnattendedTurns === undefined ? DEFAULT_TASK_LIMITS.maxUnattendedTurns : integerInput(maxUnattendedTurns);
  if (turns === undefined) throw new InvokeError("ERR_INVALID_VALUE", `${label}: 'tasks.maxUnattendedTurns' must be an integer.`);
  if (timeout === undefined) return { maxUnattendedTurns: turns, timeoutMs: DEFAULT_TASK_LIMITS.timeoutMs };
  if (!isCelDuration(timeout)) throw new InvokeError("ERR_INVALID_VALUE", `${label}: 'tasks.timeout' must be a duration.`);
  return { maxUnattendedTurns: turns, timeoutMs: Number(durationNanos(timeout) / NANOS_PER_MILLISECOND) };
}

interface PublishingInstance {
  snapshot(): Record<string, unknown> | Promise<Record<string, unknown>>;
}

const isPublishing = (candidate: unknown): candidate is PublishingInstance =>
  typeof (candidate as PublishingInstance | null)?.snapshot === "function";

/**
 * AiChat.Conversation — publishes the `Conversation.Spec` of a chat endpoint over
 * an agent, and holds the retention of uploads no message has sent and the bounds
 * of background tasks. The slots (store, journal, blobs, detector) are read by
 * the operations through the template crossing rule; this controller dispatches
 * nothing.
 */
class ChatConversation implements ResourceInstance, ChatEndpoint {
  private spec?: ConversationSpec;
  private contextSchema?: Record<string, unknown>;
  private readonly retentionMs: number;
  private readonly limits: TaskLimits;
  private readonly titles?: ConversationTitler;

  constructor(
    private readonly resource: ConversationResource,
    private readonly label: string,
    private readonly ctx: ResourceContext,
  ) {
    this.retentionMs = pendingRetentionOf(resource.attachments?.pendingRetention, label);
    this.limits = taskLimitsOf(resource.tasks, label);
    if (resource.titles?.model !== undefined) {
      this.titles = new ConversationTitler(new OperationCall(ctx, resource.titles.model, `${label}: 'titles.model'`));
    }
  }

  pendingRetentionMs(): number {
    return this.retentionMs;
  }

  taskLimits(): TaskLimits {
    return this.limits;
  }

  showsSubagentWork(): boolean {
    return this.resource.showSubagentWork !== false;
  }

  agentInputs(scope: { conversation: { id: string }; messages: ReadonlyArray<Record<string, any>> }): Record<string, unknown> {
    return this.ctx.expandValue(this.resource.inputs ?? {}, scope) as Record<string, unknown>;
  }

  readMessageContext(context: unknown): unknown {
    if (!this.contextSchema) {
      throw inputInvalid("The conversation declares no 'messageContextType', so it takes no context from a client.", [
        { pointer: "/messageContext" },
      ]);
    }
    refuseUnwritable(context);
    try {
      // A copy in plain form: decoding writes in place, and the caller's value stays its own.
      const plain = structuredClone(toPlainJson(context));
      return this.ctx.readPlainEncoded(plain, this.contextSchema, { validated: false });
    } catch (err) {
      throw refusedUnder("/messageContext", err);
    }
  }

  titler(): ConversationTitler | undefined {
    return this.titles;
  }

  async init(ctx: ResourceContext): Promise<void> {
    // The operations reach the store through the template; a store lacking part
    // of the contract is refused here, naming the endpoint.
    resolveConversationStore(ctx, this.resource.store, () => `${this.resource.kind}/${this.resource.metadata.name}: 'store'`);
    const { messageContextType } = this.resource;
    if (messageContextType !== undefined && messageContextType !== null) {
      this.contextSchema = messageContextSchema(messageContextType, ctx, this.label);
    }
    const agent = ctx.resolveRef(this.resource.agent, isPublishing, () => `${this.label}: 'agent'`, "Ai.AgentStream");
    const accepts = (await agent.snapshot()).accepts;
    if (!Array.isArray(accepts)) {
      throw new InvokeError(
        "ERR_REF_UNRESOLVED",
        `${this.label}: 'agent' publishes no 'accepts' list. Point it at an Ai.AgentStream.`,
      );
    }
    const bound = (field: "maxBytes" | "maxPerMessage"): number => {
      const written = this.resource.attachments?.[field];
      if (written === undefined || written === null) return DEFAULT_ATTACHMENT_BOUNDS[field];
      const value = integerInput(written);
      if (value === undefined || value < 1) {
        throw new InvokeError("ERR_INVALID_VALUE", `${this.label}: 'attachments.${field}' must be a positive integer.`);
      }
      return value;
    };
    const maxBytes = bound("maxBytes");
    const maxPerMessage = bound("maxPerMessage");
    this.spec = conversationSpec(accepts, { maxBytes, maxPerMessage });
  }

  private offered(): ConversationSpec {
    if (!this.spec) throw new Error(`${this.label} was read before it was initialized.`);
    return this.spec;
  }

  async provide(): Promise<ConversationSpec> {
    return this.offered();
  }

  snapshot(): Record<string, unknown> {
    return { ...this.offered() };
  }
}

export function register(): void {}

export async function create(resource: ConversationResource, ctx: ResourceContext): Promise<ChatConversation> {
  return new ChatConversation(resource, `AiChat.Conversation "${resource.metadata.name}"`, ctx);
}
